using System.Data.Common;
using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using SqlDesk.Core.Providers;
using SqlDesk.SqlAnalysis;

namespace SqlDesk.Core.Plans;

/// <summary>Um passo do plano. <see cref="Cost"/> é a fatia do custo estimado que é deste passo, de 0 a 100.</summary>
public sealed record PlanNode(string Operation, string? Target, double Cost, double? Rows, string? Warning, IReadOnlyList<PlanNode> Children);

public sealed class PlanException(string message) : Exception(message);

/// <summary>
/// Plano ESTIMADO: o banco diz como faria, sem executar a consulta. Só aceita um SELECT de leitura, porque o texto vai
/// para o servidor junto do pedido de plano e um segundo comando rodaria de verdade.
/// </summary>
public static class PlanService
{
    public static async Task<PlanNode> ExplainAsync(DbConnection connection, IDatabaseProvider provider, string sql, int timeout, CancellationToken ct)
    {
        if (!AiSqlGuard.Check(provider.Analyzer, sql, out var reason))
            throw new PlanException($"O plano só é mostrado para uma consulta de leitura: este texto {reason}.");
        try
        {
            return provider.Id == ProviderIds.MySql
                ? ParseMySql(await ScalarAsync(connection, "EXPLAIN FORMAT=JSON " + sql, timeout, ct))
                : await SqlServerAsync(connection, sql, timeout, ct);
        }
        catch (DbException ex) { throw new PlanException(ex.Message); }
    }

    private static async Task<string> ScalarAsync(DbConnection connection, string sql, int timeout, CancellationToken ct)
    {
        await using var cmd = connection.CreateCommand();
        cmd.CommandText = sql;
        cmd.CommandTimeout = timeout;
        return await cmd.ExecuteScalarAsync(ct) as string ?? throw new PlanException("O servidor não devolveu um plano.");
    }

    private static async Task RunAsync(DbConnection connection, string sql, CancellationToken ct)
    {
        await using var cmd = connection.CreateCommand();
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task<PlanNode> SqlServerAsync(DbConnection connection, string sql, int timeout, CancellationToken ct)
    {
        // Com SHOWPLAN ligado nada é executado; o SET precisa ir sozinho no lote.
        await RunAsync(connection, "SET SHOWPLAN_XML ON", ct);
        try { return ParseSqlServer(await ScalarAsync(connection, sql, timeout, ct)); }
        finally { await RunAsync(connection, "SET SHOWPLAN_XML OFF", CancellationToken.None); }
    }

    // ---------- SQL Server ----------

    private static readonly XNamespace Ns = "http://schemas.microsoft.com/sqlserver/2004/07/showplan";

    private static PlanNode ParseSqlServer(string xml)
    {
        var doc = XDocument.Parse(xml);
        var root = doc.Descendants(Ns + "RelOp").FirstOrDefault()
            ?? throw new PlanException("O plano veio sem passos (a consulta não lê nenhuma tabela).");
        var total = Math.Max(Number(root, "EstimatedTotalSubtreeCost") ?? 0, double.Epsilon);
        var node = Relational(root, total);

        var missing = doc.Descendants(Ns + "MissingIndex").Select(i =>
            $"{Bare(i.Attribute("Table")?.Value)} ({string.Join(", ", i.Descendants(Ns + "Column").Select(c => Bare(c.Attribute("Name")?.Value)))})").ToList();
        return missing.Count == 0 ? node : node with { Warning = $"O SQL Server sugere um índice em {string.Join("; ", missing)}" };
    }

    private static double? Number(XElement e, string attribute) =>
        double.TryParse(e.Attribute(attribute)?.Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : null;

    private static string? Bare(string? name) => name?.Replace("[", "").Replace("]", "");

    private static PlanNode Relational(XElement op, double total)
    {
        var children = op.Descendants(Ns + "RelOp").Where(d => d.Ancestors(Ns + "RelOp").First() == op).ToList();
        var own = (Number(op, "EstimatedTotalSubtreeCost") ?? 0) - children.Sum(c => Number(c, "EstimatedTotalSubtreeCost") ?? 0);
        var source = op.Descendants(Ns + "Object").FirstOrDefault(o => o.Ancestors(Ns + "RelOp").First() == op);
        var table = Bare(source?.Attribute("Table")?.Value);
        var alias = Bare(source?.Attribute("Alias")?.Value);
        var target = table is null ? null : alias is null || alias == table ? table : $"{table} ({alias})";

        var physical = op.Attribute("PhysicalOp")?.Value ?? "?";
        var logical = op.Attribute("LogicalOp")?.Value ?? "";
        var lookup = op.Elements().Any(e => e.Attribute("Lookup")?.Value is "1" or "true");
        var name = lookup ? "Volta à tabela a cada linha" : physical switch
        {
            "Table Scan" or "Clustered Index Scan" => "Lê a tabela inteira",
            "Index Scan" => "Lê o índice inteiro",
            "Clustered Index Seek" => "Busca pela chave",
            "Index Seek" => "Busca por índice",
            "Nested Loops" => "Junção em laço",
            "Merge Join" => "Junção por intercalação",
            "Hash Match" => logical.Contains("Aggregate") ? "Agrupamento por hash" : "Junção por hash",
            "Stream Aggregate" => "Agrupamento",
            "Sort" => "Ordenação",
            "Top" => "Limite de linhas",
            "Filter" => "Filtro",
            "Compute Scalar" => "Cálculo",
            _ => physical,
        };
        var warnings = op.Elements(Ns + "Warnings").SelectMany(w => w.Elements().Select(e => e.Name.LocalName).Concat(w.Attributes().Select(a => a.Name.LocalName))).ToList();
        var warning = warnings.Count > 0 ? $"Aviso do servidor: {string.Join(", ", warnings)}" : null;
        return new PlanNode(name, target, Math.Clamp(own / total * 100, 0, 100), Number(op, "EstimateRows"), warning,
            children.Select(c => Relational(c, total)).ToList());
    }

    // ---------- MySQL e MariaDB ----------

    private static readonly Dictionary<string, string> Operations = new()
    {
        ["nested_loop"] = "Junção em laço",
        ["ordering_operation"] = "Ordenação",
        ["filesort"] = "Ordenação",
        ["grouping_operation"] = "Agrupamento",
        ["duplicates_removal"] = "Remoção de repetidas",
        ["temporary_table"] = "Tabela temporária",
        ["union_result"] = "União",
        ["materialized"] = "Subconsulta materializada",
        ["materialized_from_subquery"] = "Subconsulta materializada",
        ["block-nl-join"] = "Junção em bloco",
    };

    private sealed class Draft(string operation, string? target)
    {
        public string Operation = operation;
        public string? Target = target;
        public double Weight;
        public double? Rows;
        public string? Warning;
        public List<Draft> Children = [];
    }

    private static PlanNode ParseMySql(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = new Draft("Consulta", null) { Children = Walk(doc.RootElement) };
        var total = Math.Max(Sum(root), double.Epsilon);
        var top = root.Children.Count == 1 ? root.Children[0] : root;
        return Build(top);

        static double Sum(Draft d) => d.Weight + d.Children.Sum(Sum);
        PlanNode Build(Draft d) => new(d.Operation, d.Target, Math.Clamp(d.Weight / total * 100, 0, 100), d.Rows, d.Warning, d.Children.Select(Build).ToList());
    }

    private static List<Draft> Walk(JsonElement e)
    {
        var found = new List<Draft>();
        if (e.ValueKind == JsonValueKind.Array)
            foreach (var item in e.EnumerateArray()) found.AddRange(Walk(item));
        if (e.ValueKind != JsonValueKind.Object) return found;

        foreach (var p in e.EnumerateObject())
        {
            if (p.Name == "table" && p.Value.ValueKind == JsonValueKind.Object && p.Value.TryGetProperty("table_name", out var name))
                found.Add(TableStep(p.Value, name.GetString()));
            else if (p.Name != "cost_info" && p.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array)
            {
                if (Operations.TryGetValue(p.Name, out var operation)) found.Add(new Draft(operation, null) { Children = Walk(p.Value) });
                else found.AddRange(Walk(p.Value));
            }
        }
        return found;
    }

    private static Draft TableStep(JsonElement t, string? name)
    {
        var access = t.TryGetProperty("access_type", out var a) ? a.GetString() : null;
        var key = t.TryGetProperty("key", out var k) ? k.GetString() : null;
        var operation = access switch
        {
            "ALL" => "Lê a tabela inteira",
            "index" => "Lê o índice inteiro",
            "const" or "eq_ref" or "system" => "Busca de uma linha",
            "ref" or "range" or "ref_or_null" or "index_merge" or "fulltext" => "Busca por índice",
            _ => access ?? "Tabela",
        };
        var rows = Value(t, "rows_examined_per_scan") ?? Value(t, "rows");
        double? cost = Value(t, "cost");
        if (t.TryGetProperty("cost_info", out var info)) cost = (Value(info, "read_cost") ?? 0) + (Value(info, "eval_cost") ?? 0);
        return new Draft(operation, key is null ? name : $"{name} (índice {key})")
        {
            // Versões antigas do MariaDB não informam custo: as linhas lidas servem de peso.
            Weight = cost ?? rows ?? 0,
            Rows = rows,
            Warning = access == "ALL" ? "Nenhum índice usado" : null,
            Children = Walk(t),
        };

        static double? Value(JsonElement e, string property)
        {
            if (!e.TryGetProperty(property, out var v)) return null;
            if (v.ValueKind == JsonValueKind.Number) return v.GetDouble();
            return double.TryParse(v.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : null;
        }
    }
}
