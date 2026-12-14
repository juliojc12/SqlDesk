using Microsoft.Data.SqlClient;
using SqlDesk.Core.Ai;
using SqlDesk.Core.Metadata;
using SqlDesk.Core.Plans;
using SqlDesk.Core.Providers;

namespace SqlDesk.Integration.Tests;

public class ForeignKeyAndPlanTests
{
    private const string Setup = """
        CREATE TABLE Clientes (Id int PRIMARY KEY, Nome nvarchar(50) NOT NULL)
        GO
        CREATE TABLE Pedidos (Id int PRIMARY KEY, Comprador int NOT NULL CONSTRAINT FK_Pedido_Cliente REFERENCES Clientes(Id), Total decimal(10,2) NOT NULL)
        GO
        INSERT INTO Clientes VALUES (1, N'Ana'), (2, N'Bia');
        INSERT INTO Pedidos VALUES (7, 1, 99.90), (8, 2, 10);
        """;

    private const string Join = "SELECT c.Nome, p.Total FROM Clientes c JOIN Pedidos p ON p.Comprador = c.Id WHERE p.Total > 5";

    private static async Task<MetadataSnapshot> LoadAsync(MetadataService service)
    {
        var id = Guid.NewGuid();
        var done = new TaskCompletionSource<string?>();
        service.StartLoad(id, false, (phase, message) => { if (phase != MetaPhase.Objects) done.TrySetResult(message); });
        Assert.Null(await done.Task.WaitAsync(TimeSpan.FromSeconds(60)));
        return service.Get(id)!;
    }

    private static IEnumerable<PlanNode> Flatten(PlanNode n) => n.Children.SelectMany(Flatten).Prepend(n);

    private static void AssertJoinPlan(PlanNode plan)
    {
        var nodes = Flatten(plan).ToList();
        Assert.Contains(nodes, n => n.Target?.Contains("Clientes", StringComparison.OrdinalIgnoreCase) == true || n.Target?.Split(' ')[0] == "c");
        Assert.Contains(nodes, n => n.Target?.Contains("Pedidos", StringComparison.OrdinalIgnoreCase) == true || n.Target?.Split(' ')[0] == "p");
        Assert.All(nodes, n => Assert.InRange(n.Cost, 0, 100));
        Assert.Contains(nodes, n => n.Cost > 0);
    }

    [LocalDbFact]
    public async Task SqlServer_le_chaves_estrangeiras_e_as_manda_para_a_ia()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        var service = new MetadataService((_, ct) => db.OpenSideAsync(ct));

        var snapshot = await LoadAsync(service);

        var fk = Assert.Single(snapshot.ForeignKeys);
        Assert.Equal(("Pedidos", "Comprador", "Clientes", "Id"), (fk.Table, fk.Column, fk.RefTable, fk.RefColumn));
        Assert.Contains("dbo.Pedidos.Comprador -> dbo.Clientes.Id", PromptBuilder.User(ProviderIds.SqlServer, snapshot, "pedidos por cliente"));
    }

    [LocalDbFact]
    public async Task SqlServer_mostra_o_plano_estimado_sem_executar()
    {
        await using var db = await LocalDb.CreateAsync(Setup);

        var plan = await PlanService.ExplainAsync(db.Connection, ProviderRegistry.Get(ProviderIds.SqlServer), Join, 30, default);

        AssertJoinPlan(plan);
        // SHOWPLAN não pode ficar ligado na conexão: a próxima consulta tem de devolver linhas.
        Assert.Equal(2, await db.ScalarAsync("SELECT COUNT(*) FROM Pedidos"));
    }

    [LocalDbFact]
    public async Task Plano_recusa_o_que_nao_e_consulta_e_nada_roda()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        var provider = ProviderRegistry.Get(ProviderIds.SqlServer);

        foreach (var sql in new[] { "DELETE FROM Pedidos", "SELECT 1; DELETE FROM Pedidos", "SELECT * INTO Copia FROM Pedidos" })
            await Assert.ThrowsAsync<PlanException>(() => PlanService.ExplainAsync(db.Connection, provider, sql, 30, default));

        Assert.Equal(2, await db.ScalarAsync("SELECT COUNT(*) FROM Pedidos"));
    }

    [IntegrationTheory]
    [MemberData(nameof(TestServers.All), MemberType = typeof(TestServers))]
    public async Task MySql_le_chaves_estrangeiras_e_o_plano(string server)
    {
        await using var h = await Harness.OpenAsync(server);
        await h.RunAsync("DROP TABLE IF EXISTS fk_pedidos; DROP TABLE IF EXISTS fk_clientes; CREATE TABLE fk_clientes (id int PRIMARY KEY, nome varchar(40)) ENGINE=InnoDB; CREATE TABLE fk_pedidos (id int PRIMARY KEY, comprador int, total decimal(10,2), FOREIGN KEY (comprador) REFERENCES fk_clientes(id)) ENGINE=InnoDB; INSERT INTO fk_clientes VALUES (1,'Ana'),(2,'Bia'); INSERT INTO fk_pedidos VALUES (7,1,99.9),(8,2,10)");
        var provider = h.Sessions.GetProvider(h.TabId)!;
        var connection = h.Sessions.GetConnection(h.TabId)!;

        var keys = new List<MetaForeignKey>();
        await using (var cmd = connection.CreateCommand())
        {
            cmd.CommandText = provider.Metadata.ForeignKeysSql;
            await using var reader = await cmd.ExecuteReaderAsync();
            keys = await MetadataReader.ReadForeignKeysAsync(reader, default);
        }
        var fk = Assert.Single(keys, k => k.Table == "fk_pedidos");
        Assert.Equal(("comprador", "fk_clientes", "id"), (fk.Column, fk.RefTable, fk.RefColumn));

        var plan = await PlanService.ExplainAsync(connection, provider, "SELECT c.nome, p.total FROM fk_clientes c JOIN fk_pedidos p ON p.comprador = c.id WHERE p.total > 5", 30, default);
        AssertJoinPlan(plan);
        await h.RunAsync("DROP TABLE fk_pedidos; DROP TABLE fk_clientes");
    }
}
