using System.Collections.Concurrent;
using System.Data;
using System.Data.Common;
using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;
using SqlDesk.Core.Providers;
using SqlDesk.Core.Sessions;
using SqlDesk.SqlAnalysis;

namespace SqlDesk.Core.Execution;

/// <summary>Edição de uma célula: a consulta que gerou o resultado, a coluna, a linha como a grade a mostra e o valor novo.</summary>
public sealed record CellEditRequest(string TabId, string SourceText, int Column, IReadOnlyList<string?> Row, string? NewValue);

/// <summary>O que vai ser feito, para o usuário confirmar.</summary>
public sealed record CellEditPlan(string Table, string Column, string? OldValue, string? NewValue, string Preview, bool InTransaction);

/// <summary><paramref name="Value"/> é o que o banco guardou; <paramref name="Pending"/> = falta o Commit da transação da aba.</summary>
public sealed record CellEditResult(object? Value, bool Pending);

/// <summary>A célula não pode ser editada, ou a gravação foi desfeita. A mensagem vai para o usuário.</summary>
public sealed class CellEditException(string message) : Exception(message);

/// <summary>
/// Grava uma célula do resultado com um UPDATE parametrizado. Só quando dá para ter certeza da linha: tabela de verdade,
/// chave primária inteira no resultado e valor antigo conferido. Tem de alterar exatamente uma linha, ou é desfeito.
/// </summary>
public sealed partial class CellEditService(TabSessionManager sessions, ISessionDb db)
{
    private const string Savepoint = "sqldesk_celula";

    private static readonly HashSet<string> IntegerTypes = new(StringComparer.OrdinalIgnoreCase) { "tinyint", "smallint", "mediumint", "int", "bigint", "year" };
    private static readonly HashSet<string> DecimalTypes = new(StringComparer.OrdinalIgnoreCase) { "decimal", "numeric", "money", "smallmoney" };
    private static readonly HashSet<string> DateTimeTypes = new(StringComparer.OrdinalIgnoreCase) { "datetime", "datetime2", "smalldatetime", "timestamp" };
    private static readonly HashSet<string> TextTypes = new(StringComparer.OrdinalIgnoreCase) { "char", "varchar", "nchar", "nvarchar", "tinytext", "text", "mediumtext", "longtext" };

    private readonly ConcurrentDictionary<string, byte> _busy = new();

    private sealed record ResultColumn(string? Schema, string? Table, string? Column);
    private sealed record TableColumn(string Name, string Type, bool Nullable, bool Computed, bool Identity, bool Key);
    private sealed record Table(string Schema, string Name, IReadOnlyList<TableColumn> Columns);
    private sealed record Value(TableColumn Column, object? Parsed, string? Text);

    private sealed record Change(Table Table, Value Old, Value New, IReadOnlyList<Value> Key)
    {
        public TableColumn Column => New.Column;
    }

    private sealed record Session(DbConnection Connection, IDatabaseProvider Provider, int Timeout)
    {
        public bool MySql => Provider.Id == ProviderIds.MySql;
        public string Quote(string name) => MySql ? $"`{name.Replace("`", "``")}`" : $"[{name.Replace("]", "]]")}]";
        public string Full(Table t) => $"{Quote(t.Schema)}.{Quote(t.Name)}";

        public DbCommand Command(string sql)
        {
            var cmd = Connection.CreateCommand();
            cmd.CommandText = sql;
            cmd.CommandTimeout = Timeout;
            return cmd;
        }
    }

    public Task<CellEditPlan> PrepareAsync(CellEditRequest r, CancellationToken ct) => WithSessionAsync(r.TabId, async s =>
    {
        var change = await BuildAsync(s, r, ct);
        var inTransaction = await db.TranCountAsync(r.TabId, ct) > 0;
        var where = string.Join(" AND ", change.Key.Append(change.Old).Select(v => v.Parsed is null ? $"{s.Quote(v.Column.Name)} IS NULL" : $"{s.Quote(v.Column.Name)} = {Literal(s, v)}"));
        var preview = $"UPDATE {s.Full(change.Table)}\nSET {s.Quote(change.Column.Name)} = {Literal(s, change.New)}\nWHERE {where};";
        return new CellEditPlan($"{change.Table.Schema}.{change.Table.Name}", change.Column.Name, change.Old.Text, change.New.Text, preview, inTransaction);
    });

    /// <summary>Refaz toda a conferência (o frontend nunca decide o que é seguro) e grava.</summary>
    public Task<CellEditResult> ApplyAsync(CellEditRequest r, CancellationToken ct) => WithSessionAsync(r.TabId, async s =>
    {
        var change = await BuildAsync(s, r, ct);
        var tx = s.Provider.Transactions;
        var own = await db.TranCountAsync(r.TabId, ct) == 0;
        await db.ExecAsync(r.TabId, own ? tx.BeginSql : tx.SavepointSql(Savepoint), ct);
        try
        {
            var affected = await UpdateAsync(s, change, ct);
            if (affected != 1)
                throw new CellEditException(affected == 0
                    ? "Nada foi gravado: a linha mudou no banco desde a consulta. Execute a consulta de novo."
                    : $"Nada foi gravado: o UPDATE atingiria {affected} linhas.");
            var stored = await ReadBackAsync(s, change, ct);
            if (own) await db.ExecAsync(r.TabId, tx.CommitAllSql, ct);
            return new CellEditResult(stored, !own);
        }
        catch
        {
            // Sem o token: cancelar não pode deixar a alteração pela metade.
            try { await db.ExecAsync(r.TabId, own ? tx.RollbackAllSql : tx.RollbackToSavepointSql(Savepoint), CancellationToken.None); }
            catch (DbException) { /* o servidor já desfez (erro que encerra a transação) */ }
            throw;
        }
    });

    private async Task<T> WithSessionAsync<T>(string tabId, Func<Session, Task<T>> work)
    {
        if (sessions.GetConnection(tabId) is not { } connection || sessions.GetProvider(tabId) is not { } provider)
            throw new CellEditException("A aba não está conectada.");
        if (!_busy.TryAdd(tabId, 0)) throw new CellEditException("Já há uma edição em andamento nesta aba.");
        try { return await work(new Session(connection, provider, sessions.GetCommandTimeout(tabId) ?? 30)); }
        catch (DbException ex) { throw new CellEditException(ex.Message); }
        finally { _busy.TryRemove(tabId, out _); }
    }

    private static async Task<Change> BuildAsync(Session s, CellEditRequest r, CancellationToken ct)
    {
        if (!EditableQuery.TryAnalyze(r.SourceText, s.MySql, out var cited, out var reason))
            throw new CellEditException($"Este resultado não pode ser editado: {reason}.");

        var columns = await DescribeAsync(s, r.SourceText, ct);
        if (columns.Count != r.Row.Count || r.Column < 0 || r.Column >= columns.Count)
            throw new CellEditException("A consulta não corresponde mais ao resultado mostrado. Execute de novo.");

        // Todas precisam ser tabelas de verdade: uma view no JOIN poderia reler a tabela e trocar a linha de origem.
        var tables = new List<Table>();
        foreach (var t in cited) tables.Add(await LoadTableAsync(s, t, ct));

        var source = columns[r.Column];
        if (source.Table is null || source.Column is null)
            throw new CellEditException("Esta coluna é calculada: não há um campo do banco para gravar.");
        var table = tables.FirstOrDefault(t => Same(t.Name, source.Table) && (source.Schema is null || Same(t.Schema, source.Schema)))
            ?? throw new CellEditException($"Não dá para saber de qual tabela vem a coluna ({source.Table}).");
        var column = table.Columns.FirstOrDefault(c => Same(c.Name, source.Column))
            ?? throw new CellEditException("Esta coluna é calculada: não há um campo do banco para gravar.");

        if (column.Computed) throw new CellEditException($"{column.Name} é uma coluna calculada.");
        if (column.Identity) throw new CellEditException($"{column.Name} é gerada pelo banco e não pode ser editada.");
        var keys = table.Columns.Where(c => c.Key).ToList();
        if (keys.Count == 0) throw new CellEditException($"A tabela {table.Name} não tem chave primária: não dá para identificar a linha.");
        if (column.Key) throw new CellEditException($"{column.Name} faz parte da chave primária e não pode ser editada aqui.");

        var key = new List<Value>();
        var missing = new List<string>();
        foreach (var k in keys)
        {
            var i = columns.FindIndex(c => c.Table is not null && Same(c.Table, table.Name) && c.Column is not null && Same(c.Column, k.Name));
            if (i < 0) missing.Add(k.Name);
            else if (r.Row[i] is null) throw new CellEditException($"Esta linha não tem registro em {table.Name} para alterar.");
            else key.Add(Parse(k, r.Row[i]));
        }
        if (missing.Count > 0)
            throw new CellEditException($"Para editar, inclua no SELECT a chave primária de {table.Name}: {string.Join(", ", missing)}.");

        if (r.NewValue is null && !column.Nullable) throw new CellEditException($"{column.Name} não aceita NULL.");
        return new Change(table, Parse(column, r.Row[r.Column]), Parse(column, r.NewValue), key);
    }

    private static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    /// <summary>De onde vem cada coluna do resultado, sem executar a consulta.</summary>
    private static async Task<List<ResultColumn>> DescribeAsync(Session s, string sql, CancellationToken ct)
    {
        var result = new List<ResultColumn>();
        if (s.MySql)
        {
            await using var cmd = s.Command(sql);
            await using var reader = await cmd.ExecuteReaderAsync(CommandBehavior.SchemaOnly, ct);
            foreach (var c in await reader.GetColumnSchemaAsync(ct))
                result.Add(new ResultColumn(Text(c.BaseSchemaName), Text(c.BaseTableName), Text(c.BaseColumnName)));
        }
        else
        {
            await using var cmd = s.Command("EXEC sys.sp_describe_first_result_set @tsql = @q, @params = NULL, @browse_information_mode = 1");
            Add(cmd, "@q", sql);
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                if (reader.GetBoolean(reader.GetOrdinal("is_hidden"))) continue;
                string? Read(string name) => reader.IsDBNull(reader.GetOrdinal(name)) ? null : reader.GetString(reader.GetOrdinal(name));
                result.Add(new ResultColumn(Read("source_schema"), Read("source_table"), Read("source_column")));
            }
        }
        return result;

        static string? Text(string? v) => string.IsNullOrEmpty(v) ? null : v;
    }

    private const string SqlServerColumns = """
        SELECT s.name, t.name, c.name, TYPE_NAME(c.system_type_id), c.is_nullable,
               CAST(CASE WHEN c.is_computed = 1 OR c.generated_always_type <> 0 OR TYPE_NAME(c.system_type_id) = 'timestamp' THEN 1 ELSE 0 END AS bit),
               c.is_identity,
               CAST(CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                                      WHERE i.object_id = t.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id) THEN 1 ELSE 0 END AS bit)
        FROM sys.tables t
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        JOIN sys.columns c ON c.object_id = t.object_id
        WHERE t.object_id = OBJECT_ID(@name, N'U')
        ORDER BY c.column_id
        """;

    private const string MySqlColumns = """
        SELECT c.TABLE_SCHEMA, c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, c.EXTRA,
               (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k
                 WHERE k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME AND k.CONSTRAINT_NAME = 'PRIMARY')
        FROM information_schema.COLUMNS c
        JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
        WHERE t.TABLE_TYPE = 'BASE TABLE' AND c.TABLE_SCHEMA = COALESCE(@schema, DATABASE()) AND c.TABLE_NAME = @name
        ORDER BY c.ORDINAL_POSITION
        """;

    private static async Task<Table> LoadTableAsync(Session s, QueryTable cited, CancellationToken ct)
    {
        await using var cmd = s.Command(s.MySql ? MySqlColumns : SqlServerColumns);
        if (s.MySql)
        {
            Add(cmd, "@schema", cited.Schema);
            Add(cmd, "@name", cited.Name);
        }
        else Add(cmd, "@name", cited.Schema is null ? s.Quote(cited.Name) : $"{s.Quote(cited.Schema)}.{s.Quote(cited.Name)}");

        var columns = new List<TableColumn>();
        string schema = "", name = "";
        await using (var reader = await cmd.ExecuteReaderAsync(ct))
        {
            while (await reader.ReadAsync(ct))
            {
                schema = reader.GetString(0);
                name = reader.GetString(1);
                columns.Add(s.MySql
                    ? new TableColumn(reader.GetString(2), reader.GetString(3), Same(reader.GetString(4), "YES"),
                        GeneratedColumn().IsMatch(reader.GetString(5)), false, Convert.ToInt64(reader.GetValue(6)) > 0)
                    : new TableColumn(reader.GetString(2), reader.GetString(3), reader.GetBoolean(4), reader.GetBoolean(5), reader.GetBoolean(6), reader.GetBoolean(7)));
            }
        }
        if (columns.Count == 0) throw new CellEditException($"{cited.Name} não é uma tabela (view, sinônimo ou temporária): o resultado não pode ser editado.");
        return new Table(schema, name, columns);
    }

    private static Value Parse(TableColumn column, string? text)
    {
        if (text is null) return new Value(column, null, null);
        var inv = CultureInfo.InvariantCulture;
        var type = column.Type.ToLowerInvariant();
        CellEditException Invalid(string hint) => new($"Valor inválido para {column.Name} ({type}): {hint}.");

        if (TextTypes.Contains(type))
        {
            if (text.Length > CellValues.MaxTextLength) throw Invalid("o texto é grande demais para editar pela grade");
            return new Value(column, text, text);
        }
        if (IntegerTypes.Contains(type))
        {
            // tinyint(1) do MySQL aparece na grade como true/false.
            if (bool.TryParse(text, out var flag)) return new Value(column, flag ? 1L : 0L, text);
            if (long.TryParse(text, NumberStyles.Integer, inv, out var n)) return new Value(column, n, text);
            if (ulong.TryParse(text, NumberStyles.Integer, inv, out var u)) return new Value(column, u, text);
            throw Invalid("informe um número inteiro");
        }
        if (DecimalTypes.Contains(type))
        {
            // Sem separador de milhar: "1,5" viraria 15.
            if (decimal.TryParse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingWhite | NumberStyles.AllowTrailingWhite, inv, out var d))
                return new Value(column, d, text);
            throw Invalid("informe um número usando ponto como separador decimal");
        }
        if (type == "bit")
            return text.ToLowerInvariant() switch
            {
                "1" or "true" => new Value(column, true, text),
                "0" or "false" => new Value(column, false, text),
                _ => throw Invalid("informe true ou false"),
            };
        if (type == "date")
        {
            if (DateTime.TryParseExact(text, "yyyy-MM-dd", inv, DateTimeStyles.None, out var day)) return new Value(column, day, text);
            throw Invalid("use o formato AAAA-MM-DD");
        }
        if (DateTimeTypes.Contains(type))
        {
            string[] formats = ["yyyy-MM-dd HH:mm:ss.FFFFFFF", "yyyy-MM-dd HH:mm", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF", "yyyy-MM-dd"];
            if (DateTime.TryParseExact(text, formats, inv, DateTimeStyles.None, out var when)) return new Value(column, when, text);
            throw Invalid("use o formato AAAA-MM-DD HH:MM:SS");
        }
        if (type == "uniqueidentifier")
        {
            if (Guid.TryParse(text, out var g)) return new Value(column, g, text);
            throw Invalid("informe um GUID");
        }
        throw new CellEditException($"Colunas do tipo {type} não podem ser editadas pela grade.");
    }

    private static void Add(DbCommand cmd, string name, object? value, string? columnType = null)
    {
        var p = cmd.CreateParameter();
        p.ParameterName = name;
        p.Value = value ?? DBNull.Value;
        // Sem o tipo da coluna, o SqlClient mandaria datetime2 para uma coluna datetime e a comparação falharia.
        if (p is SqlParameter sp && columnType is not null)
        {
            SqlDbType? type = columnType.ToLowerInvariant() switch
            {
                "datetime" => SqlDbType.DateTime,
                "smalldatetime" => SqlDbType.SmallDateTime,
                "datetime2" => SqlDbType.DateTime2,
                "date" => SqlDbType.Date,
                "varchar" or "char" when value is string v && v.All(char.IsAscii) => SqlDbType.VarChar,
                _ => null,
            };
            if (type is { } t) sp.SqlDbType = t;
        }
        cmd.Parameters.Add(p);
    }

    private static string KeyFilter(Session s, DbCommand cmd, IReadOnlyList<Value> key)
    {
        for (var i = 0; i < key.Count; i++) Add(cmd, $"@k{i}", key[i].Parsed, key[i].Column.Type);
        return string.Join(" AND ", key.Select((k, i) => $"{s.Quote(k.Column.Name)} = @k{i}"));
    }

    private static async Task<long> UpdateAsync(Session s, Change c, CancellationToken ct)
    {
        await using var cmd = s.Command("");
        var column = s.Quote(c.Column.Name);
        var where = KeyFilter(s, cmd, c.Key);
        if (c.Old.Parsed is null) where += $" AND {column} IS NULL";
        else
        {
            where += $" AND {column} = @old";
            Add(cmd, "@old", c.Old.Parsed, c.Column.Type);
        }
        Add(cmd, "@new", c.New.Parsed, c.Column.Type);
        cmd.CommandText = $"UPDATE {s.Full(c.Table)} SET {column} = @new WHERE {where}; SELECT {(s.MySql ? "ROW_COUNT()" : "@@ROWCOUNT")};";
        return Convert.ToInt64(await cmd.ExecuteScalarAsync(ct));
    }

    private static async Task<object?> ReadBackAsync(Session s, Change c, CancellationToken ct)
    {
        await using var cmd = s.Command("");
        var where = KeyFilter(s, cmd, c.Key);
        cmd.CommandText = $"SELECT {s.Quote(c.Column.Name)} FROM {s.Full(c.Table)} WHERE {where}";
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) throw new CellEditException("Nada foi gravado: a linha não foi encontrada depois do UPDATE.");
        return CellValues.Convert(reader.IsDBNull(0) ? null : reader.GetValue(0), c.Column.Type);
    }

    private static string Literal(Session s, Value v) => v.Parsed switch
    {
        null => "NULL",
        bool b => b ? "1" : "0",
        long or ulong or decimal => Convert.ToString(v.Parsed, CultureInfo.InvariantCulture)!,
        _ => (s.MySql ? "'" : "N'") + (s.MySql ? v.Text!.Replace("\\", "\\\\") : v.Text!).Replace("'", "''") + "'",
    };

    [GeneratedRegex(@"\b(VIRTUAL|STORED|PERSISTENT) GENERATED\b|^(VIRTUAL|STORED|PERSISTENT)$", RegexOptions.IgnoreCase)]
    private static partial Regex GeneratedColumn();
}
