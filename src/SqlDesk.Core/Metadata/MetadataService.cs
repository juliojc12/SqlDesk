using System.Collections.Concurrent;
using System.Data.Common;
using SqlDesk.Core.Providers;

namespace SqlDesk.Core.Metadata;

/// <summary>Tipo de objeto: table, view, procedure ou function.</summary>
public sealed record MetaObject(string Schema, string Name, string Type);

public sealed record MetaColumn(string Name, string Type, bool Nullable);

/// <summary>Uma coluna de uma chave estrangeira (chave composta vira uma linha por coluna).</summary>
public sealed record MetaForeignKey(string Schema, string Table, string Column, string RefSchema, string RefTable, string RefColumn);

/// <summary>Bytes ocupados e percentual usado do Id automático; null = não se aplica ou não deu para ler.</summary>
public sealed record MetaTableStat(string Schema, string Name, long? Bytes, double? IdPercent);

public sealed record MetaStats(IReadOnlyList<MetaTableStat> Tables, long? DbUsedBytes, long? DbMaxBytes);

/// <summary>Cache de uma conexão. <see cref="Columns"/> é indexado por <c>schema.objeto</c> e só vale com <see cref="ColumnsLoaded"/>.</summary>
public sealed record MetadataSnapshot(
    IReadOnlyList<string> Schemas,
    IReadOnlyList<MetaObject> Objects,
    IReadOnlyDictionary<string, IReadOnlyList<MetaColumn>> Columns,
    bool ColumnsLoaded,
    DateTimeOffset LoadedAt,
    bool HasSchemaLevel = true,
    IReadOnlyList<MetaForeignKey>? Keys = null)
{
    public IReadOnlyList<MetaForeignKey> ForeignKeys => Keys ?? [];
    public MetaStats? Stats { get; init; }
}

public static class MetaPhase
{
    public const string Objects = "objects";
    public const string Columns = "columns";
    public const string Error = "error";
}

public static class MetadataQueries
{
    public const string Objects =
        "SELECT s.name, o.name, o.type FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id " +
        "WHERE o.is_ms_shipped = 0 AND o.type IN ('U','V','P','FN','IF','TF') ORDER BY s.name, o.name";

    public const string ForeignKeys =
        "SELECT s.name, t.name, c.name, rs.name, rt.name, rc.name FROM sys.foreign_key_columns k " +
        "JOIN sys.tables t ON t.object_id = k.parent_object_id JOIN sys.schemas s ON s.schema_id = t.schema_id " +
        "JOIN sys.columns c ON c.object_id = k.parent_object_id AND c.column_id = k.parent_column_id " +
        "JOIN sys.tables rt ON rt.object_id = k.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id " +
        "JOIN sys.columns rc ON rc.object_id = k.referenced_object_id AND rc.column_id = k.referenced_column_id " +
        "ORDER BY s.name, t.name, k.constraint_object_id, k.constraint_column_id";

    public const string TableSizes =
        "SELECT s.name, t.name, SUM(a.total_pages) * 8192 FROM sys.tables t " +
        "JOIN sys.schemas s ON s.schema_id = t.schema_id JOIN sys.partitions p ON p.object_id = t.object_id " +
        "JOIN sys.allocation_units a ON a.container_id = p.partition_id " +
        "WHERE t.is_ms_shipped = 0 GROUP BY s.name, t.name";

    // Incremento negativo fica de fora: o Id anda em direção ao mínimo e o percentual não faria sentido.
    public const string IdUsage =
        "SELECT s.name, t.name, 100.0 * CONVERT(float, ic.last_value) / CASE ty.name " +
        "WHEN 'tinyint' THEN 255.0 WHEN 'smallint' THEN 32767.0 WHEN 'int' THEN 2147483647.0 " +
        "WHEN 'bigint' THEN 9223372036854775807.0 ELSE POWER(CONVERT(float, 10), ic.precision) - 1 END " +
        "FROM sys.identity_columns ic JOIN sys.tables t ON t.object_id = ic.object_id " +
        "JOIN sys.schemas s ON s.schema_id = t.schema_id JOIN sys.types ty ON ty.user_type_id = ic.system_type_id " +
        "WHERE t.is_ms_shipped = 0 AND ic.last_value IS NOT NULL AND CONVERT(float, ic.increment_value) > 0";

    // Express (edição 4): limite por banco da edição, 10 GB até o 2022 e 50 GB a partir do 2025 (versão 17).
    // Azure SQL (5): o limite configurado. Demais: só há limite se todos os arquivos de dados tiverem um.
    public const string DatabaseSize =
        "SELECT SUM(CONVERT(bigint, FILEPROPERTY(name, 'SpaceUsed'))) * 8192, " +
        "CASE CONVERT(int, SERVERPROPERTY('EngineEdition')) " +
        "WHEN 4 THEN CASE WHEN CONVERT(int, PARSENAME(CONVERT(nvarchar(128), SERVERPROPERTY('ProductVersion')), 4)) >= 17 THEN 50 ELSE 10 END * CONVERT(bigint, 1073741824) " +
        "WHEN 5 THEN CONVERT(bigint, DATABASEPROPERTYEX(DB_NAME(), 'MaxSizeInBytes')) " +
        "ELSE CASE WHEN MIN(CASE WHEN growth = 0 OR max_size > 0 THEN 1 ELSE 0 END) = 1 " +
        "THEN SUM(CONVERT(bigint, CASE WHEN growth = 0 THEN size ELSE max_size END)) * 8192 END END " +
        "FROM sys.database_files WHERE type = 0";

    public const string Columns =
        "SELECT s.name, o.name, c.name, t.name, c.max_length, c.precision, c.scale, c.is_nullable " +
        "FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id " +
        "JOIN sys.schemas s ON s.schema_id = o.schema_id JOIN sys.types t ON t.user_type_id = c.user_type_id " +
        "WHERE o.is_ms_shipped = 0 AND o.type IN ('U','V','IF','TF') ORDER BY s.name, o.name, c.column_id";
}

/// <summary>Leitura dos result sets de metadados, separada da conexão para ser testável.</summary>
public static class MetadataReader
{
    public static string ObjectKind(string sysType) => sysType.Trim() switch
    {
        "U" => "table",
        "V" => "view",
        "P" => "procedure",
        _ => "function", // FN, IF, TF
    };

    public static string Key(string schema, string name) => $"{schema}.{name}";

    /// <summary>Lê a consulta de objetos do SQL Server.</summary>
    public static Task<List<MetaObject>> ReadObjectsAsync(DbDataReader r, CancellationToken ct) =>
        ReadObjectsAsync(r, ProviderRegistry.Get(ProviderIds.SqlServer).Metadata, ct);

    /// <summary>Lê a consulta de objetos (schema, nome, tipo bruto) de qualquer provedor.</summary>
    public static async Task<List<MetaObject>> ReadObjectsAsync(DbDataReader r, IMetadataSql meta, CancellationToken ct)
    {
        var list = new List<MetaObject>();
        while (await r.ReadAsync(ct))
            list.Add(new MetaObject(r.GetString(0), r.GetString(1), meta.ObjectKind(r.GetString(2))));
        return list;
    }

    /// <summary>Lê schema, tabela, coluna e o trio apontado, de qualquer provedor.</summary>
    public static async Task<List<MetaForeignKey>> ReadForeignKeysAsync(DbDataReader r, CancellationToken ct)
    {
        var list = new List<MetaForeignKey>();
        while (await r.ReadAsync(ct))
            list.Add(new MetaForeignKey(r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3), r.GetString(4), r.GetString(5)));
        return list;
    }

    /// <summary>Lê a consulta de colunas do SQL Server.</summary>
    public static Task<Dictionary<string, IReadOnlyList<MetaColumn>>> ReadColumnsAsync(DbDataReader r, CancellationToken ct) =>
        ReadColumnsAsync(r, ProviderRegistry.Get(ProviderIds.SqlServer).Metadata, ct);

    /// <summary>Lê a consulta de colunas (schema, objeto, coluna, ..., nullable na coluna 7) de qualquer provedor.</summary>
    public static async Task<Dictionary<string, IReadOnlyList<MetaColumn>>> ReadColumnsAsync(DbDataReader r, IMetadataSql meta, CancellationToken ct)
    {
        var map = new Dictionary<string, List<MetaColumn>>(StringComparer.OrdinalIgnoreCase);
        while (await r.ReadAsync(ct))
        {
            var key = Key(r.GetString(0), r.GetString(1));
            if (!map.TryGetValue(key, out var cols)) map[key] = cols = [];
            cols.Add(new MetaColumn(r.GetString(2), meta.FormatType(r), Convert.ToBoolean(r.GetValue(7))));
        }
        return map.ToDictionary(kv => kv.Key, kv => (IReadOnlyList<MetaColumn>)kv.Value, StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>Tipo como se escreve no T-SQL: <c>varchar(50)</c>, <c>nvarchar(max)</c>, <c>decimal(10,2)</c>.</summary>
    public static string FormatType(string name, int maxLength, int precision, int scale)
    {
        switch (name.ToLowerInvariant())
        {
            case "varchar" or "char" or "varbinary" or "binary":
                return maxLength == -1 ? $"{name}(max)" : $"{name}({maxLength})";
            case "nvarchar" or "nchar": // max_length é em bytes
                return maxLength == -1 ? $"{name}(max)" : $"{name}({maxLength / 2})";
            case "decimal" or "numeric":
                return $"{name}({precision},{scale})";
            case "datetime2" or "datetimeoffset" or "time":
                return $"{name}({scale})";
            default:
                return name;
        }
    }

    /// <summary>Schemas que contêm objetos, em ordem alfabética, com <c>dbo</c> primeiro.</summary>
    public static List<string> SchemasOf(IEnumerable<MetaObject> objects) =>
        objects.Select(o => o.Schema).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(s => string.Equals(s, "dbo", StringComparison.OrdinalIgnoreCase) ? 0 : 1)
            .ThenBy(s => s, StringComparer.OrdinalIgnoreCase).ToList();
}

/// <summary>
/// Cache de metadados por conexão, em memória. Carrega primeiro schemas e objetos, e em seguida as colunas, numa
/// conexão própria (não a de uma aba), avisando o frontend a cada fase.
/// </summary>
public sealed class MetadataService
{
    private readonly Func<Guid, Action<string, string?>, Task> _loader;

    public MetadataService(Func<Guid, CancellationToken, Task<(DbConnection Connection, IDatabaseProvider Provider)>> openConnection)
    {
        _loader = (id, onPhase) => LoadAsync(openConnection, id, onPhase);
    }

    /// <summary>Com um carregador próprio (usado nos testes, que não têm servidor). Ele só avisa a fase "objects"; a fase final é do serviço.</summary>
    public MetadataService(Func<Guid, Action<string, string?>, Task> loader) => _loader = loader;

    private readonly ConcurrentDictionary<Guid, MetadataSnapshot> _cache = new();
    private readonly ConcurrentDictionary<Guid, byte> _loading = new();

    public MetadataSnapshot? Get(Guid connectionId) => _cache.TryGetValue(connectionId, out var s) ? s : null;

    public bool IsLoading(Guid connectionId) => _loading.ContainsKey(connectionId);

    public void Invalidate(Guid connectionId) => _cache.TryRemove(connectionId, out _);

    /// <summary>
    /// Inicia o carregamento em segundo plano. Devolve false se já há um em andamento ou, sem <paramref name="force"/>,
    /// se o cache já está completo. <paramref name="onPhase"/> recebe "objects", "columns" ou "error" (com a mensagem).
    /// </summary>
    public bool StartLoad(Guid connectionId, bool force, Action<string, string?> onPhase)
    {
        if (!force && Get(connectionId) is { ColumnsLoaded: true }) return false;
        if (!_loading.TryAdd(connectionId, 0)) return false;

        _ = Task.Run(async () =>
        {
            string? error = null;
            try { await _loader(connectionId, onPhase); }
            catch (Exception ex) { error = ex.Message; }

            // O carregamento precisa constar como terminado ANTES do aviso final: o frontend reage ao aviso consultando o estado,
            // e se ainda visse "carregando" ficaria esperando para sempre um aviso que não vem mais.
            _loading.TryRemove(connectionId, out _);
            if (error is null) onPhase(MetaPhase.Columns, null);
            else onPhase(MetaPhase.Error, error);
        });
        return true;
    }

    /// <summary>Sem permissão (ou outro erro) nas chaves, o resto dos metadados continua valendo.</summary>
    private static async Task<List<MetaForeignKey>> LoadForeignKeysAsync(DbConnection conn, IMetadataSql meta)
    {
        try
        {
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = meta.ForeignKeysSql;
            cmd.CommandTimeout = 60;
            await using var reader = await cmd.ExecuteReaderAsync();
            return await MetadataReader.ReadForeignKeysAsync(reader, default);
        }
        catch (DbException) { return []; }
    }

    /// <summary>Tamanhos, uso do Id e tamanho do banco. Cada consulta falha sozinha: o que não deu para ler fica null.</summary>
    public static async Task<MetaStats> LoadStatsAsync(DbConnection conn, IMetadataSql meta)
    {
        var sizes = await TryReadAsync(conn, meta.TableSizesSql, r => (r.GetString(0), r.GetString(1), Bytes: Long(r, 2)));
        var ids = await TryReadAsync(conn, meta.IdUsageSql, r => (r.GetString(0), r.GetString(1), Percent: r.IsDBNull(2) ? (double?)null : Convert.ToDouble(r.GetValue(2))));
        var db = await TryReadAsync(conn, meta.DatabaseSizeSql, r => (Used: Long(r, 0), Max: Long(r, 1)));

        var tables = new Dictionary<(string, string), MetaTableStat>();
        foreach (var (schema, name, bytes) in sizes) tables[(schema, name)] = new MetaTableStat(schema, name, bytes, null);
        foreach (var (schema, name, percent) in ids)
            tables[(schema, name)] = (tables.GetValueOrDefault((schema, name)) ?? new MetaTableStat(schema, name, null, null)) with { IdPercent = percent };

        var (used, max) = db.FirstOrDefault();
        return new MetaStats([.. tables.Values], used, max is > 0 ? max : null);

        static long? Long(DbDataReader r, int i) => r.IsDBNull(i) ? null : Convert.ToInt64(r.GetValue(i));
    }

    private static async Task<List<T>> TryReadAsync<T>(DbConnection conn, string sql, Func<DbDataReader, T> map)
    {
        try
        {
            await using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            cmd.CommandTimeout = 30;
            await using var reader = await cmd.ExecuteReaderAsync();
            var list = new List<T>();
            while (await reader.ReadAsync()) list.Add(map(reader));
            return list;
        }
        catch (Exception ex) when (ex is DbException or InvalidCastException or OverflowException or FormatException) { return []; }
    }

    private async Task LoadAsync(
        Func<Guid, CancellationToken, Task<(DbConnection Connection, IDatabaseProvider Provider)>> openConnection,
        Guid connectionId, Action<string, string?> onPhase)
    {
        var (connection, provider) = await openConnection(connectionId, CancellationToken.None);
        await using var conn = connection;
        var meta = provider.Metadata;

        List<MetaObject> objects;
        await using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = meta.ObjectsSql;
            cmd.CommandTimeout = 60;
            await using var reader = await cmd.ExecuteReaderAsync();
            objects = await MetadataReader.ReadObjectsAsync(reader, meta, default);
        }

        var empty = new Dictionary<string, IReadOnlyList<MetaColumn>>();
        _cache[connectionId] = new MetadataSnapshot(MetadataReader.SchemasOf(objects), objects, empty, false, DateTimeOffset.UtcNow, meta.HasSchemaLevel);
        onPhase(MetaPhase.Objects, null);

        await using (var cmd = conn.CreateCommand())
        {
            cmd.CommandText = meta.ColumnsSql;
            cmd.CommandTimeout = 120;
            await using var reader = await cmd.ExecuteReaderAsync();
            var columns = await MetadataReader.ReadColumnsAsync(reader, meta, default);
            await reader.DisposeAsync();
            var keys = await LoadForeignKeysAsync(conn, meta);
            _cache[connectionId] = new MetadataSnapshot(MetadataReader.SchemasOf(objects), objects, columns, true, DateTimeOffset.UtcNow, meta.HasSchemaLevel, keys);
        }

        // Avisa já, para o autocomplete não esperar pelos tamanhos; o aviso final do serviço traz os tamanhos.
        onPhase(MetaPhase.Objects, null);
        var stats = await LoadStatsAsync(conn, meta);
        if (_cache.TryGetValue(connectionId, out var current)) _cache[connectionId] = current with { Stats = stats };
    }
}
