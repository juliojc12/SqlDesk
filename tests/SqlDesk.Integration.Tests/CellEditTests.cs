using System.Data.Common;
using Microsoft.Data.SqlClient;
using SqlDesk.Core.Connections;
using SqlDesk.Core.Execution;
using SqlDesk.Core.Providers;
using SqlDesk.Core.Sessions;

namespace SqlDesk.Integration.Tests;

/// <summary>SQL Server LocalDB: um banco descartável por teste, apagado no fim. Sem LocalDB, os testes são pulados.</summary>
public sealed class LocalDbFactAttribute : FactAttribute
{
    private static readonly Lazy<bool> Available = new(() =>
    {
        try
        {
            using var c = new SqlConnection(LocalDb.ConnectionString("master"));
            c.Open();
            return true;
        }
        catch { return false; }
    });

    public LocalDbFactAttribute()
    {
        if (!Available.Value) Skip = "SQL Server LocalDB indisponível.";
    }
}

internal sealed class LocalDb : IAsyncDisposable
{
    private readonly string _name = "sqldesk_edit_" + Guid.NewGuid().ToString("N");
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "sqldesk-it-" + Guid.NewGuid().ToString("N"));

    public static string ConnectionString(string database) =>
        $@"Server=(localdb)\MSSQLLocalDB;Database={database};Integrated Security=true;Connect Timeout=30;Pooling=false";

    public TabSessionManager Sessions { get; private set; } = null!;
    public SessionDb Db { get; private set; } = null!;
    public CellEditService Edit { get; private set; } = null!;

    public DbConnection Connection => Sessions.GetConnection("t1")!;

    /// <summary>Outra conexão ao mesmo banco, como a que o app abre para ler metadados.</summary>
    public async Task<(DbConnection, IDatabaseProvider)> OpenSideAsync(CancellationToken ct)
    {
        var c = new SqlConnection(ConnectionString(_name));
        await c.OpenAsync(ct);
        return (c, ProviderRegistry.Get(ProviderIds.SqlServer));
    }

    private sealed class NoProtector : IPasswordProtector
    {
        public string Protect(string plain) => plain;
        public string Unprotect(string protectedValue) => protectedValue;
    }

    public static async Task<LocalDb> CreateAsync(string setup)
    {
        var db = new LocalDb();
        await RunOn("master", $"CREATE DATABASE [{db._name}]");
        var conn = new SqlConnection(ConnectionString(db._name));
        await conn.OpenAsync();
        db.Sessions = new TabSessionManager(new ConnectionStore(Path.Combine(db._dir, "c.json"), new NoProtector()));
        db.Sessions.AttachForTests("t1", conn, ProviderRegistry.For(new ConnectionSettings("x", "x", "x")));
        db.Db = new SessionDb(db.Sessions);
        db.Edit = new CellEditService(db.Sessions, db.Db);
        foreach (var batch in System.Text.RegularExpressions.Regex.Split(setup, @"^\s*GO\s*$", System.Text.RegularExpressions.RegexOptions.Multiline)) await db.ExecAsync(batch);
        return db;
    }

    private static async Task RunOn(string database, string sql)
    {
        await using var c = new SqlConnection(ConnectionString(database));
        await c.OpenAsync();
        await using var cmd = new SqlCommand(sql, c);
        await cmd.ExecuteNonQueryAsync();
    }

    public async Task ExecAsync(string sql) => await Db.ExecAsync("t1", sql, default);

    public async Task<object?> ScalarAsync(string sql)
    {
        await using var cmd = Sessions.GetConnection("t1")!.CreateCommand();
        cmd.CommandText = sql;
        var v = await cmd.ExecuteScalarAsync();
        return v is DBNull ? null : v;
    }

    public async ValueTask DisposeAsync()
    {
        await Sessions.DisposeAsync();
        await RunOn("master", $"ALTER DATABASE [{_name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{_name}]");
        try { Directory.Delete(_dir, true); } catch { /* pasta temporária */ }
    }
}

public class CellEditTests
{
    private const string Setup = """
        CREATE TABLE Clientes (Id int PRIMARY KEY, Nome nvarchar(50) NOT NULL, Cidade varchar(40) NULL, Saldo decimal(10,2) NULL, Criado datetime NULL, Ativo bit NULL, Dobro AS Id * 2)
        GO
        CREATE TABLE Pedidos (Id int PRIMARY KEY, ClienteId int NOT NULL, Total decimal(10,2) NOT NULL)
        GO
        CREATE TABLE SemChave (Nome nvarchar(20))
        GO
        CREATE VIEW vClientes AS SELECT Id, Nome FROM Clientes
        GO
        INSERT INTO Clientes (Id, Nome, Cidade, Saldo, Criado, Ativo) VALUES (1, N'Ana', 'Recife', 10.50, '2026-01-02T03:04:05.123', 1), (2, N'Bia', NULL, NULL, NULL, NULL);
        INSERT INTO Pedidos VALUES (7, 1, 99.90);
        INSERT INTO SemChave VALUES (N'x');
        """;

    private const string Select = "SELECT Id, Nome, Cidade, Saldo, Criado, Ativo, Dobro FROM Clientes";

    private static readonly string?[] Ana = ["1", "Ana", "Recife", "10.50", "2026-01-02 03:04:05.123", "true", "2"];

    private static CellEditRequest Req(int column, string? value, string sql = Select, string?[]? row = null) =>
        new("t1", sql, column, row ?? Ana, value);

    [LocalDbFact]
    public async Task Grava_uma_linha_e_devolve_o_valor_do_banco()
    {
        await using var db = await LocalDb.CreateAsync(Setup);

        var plan = await db.Edit.PrepareAsync(Req(2, "Olinda"), default);
        Assert.Equal("Recife", await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));
        Assert.Contains("WHERE [Id] = 1", plan.Preview);
        Assert.False(plan.InTransaction);

        var done = await db.Edit.ApplyAsync(Req(2, "Olinda"), default);

        Assert.Equal("Olinda", done.Value);
        Assert.False(done.Pending);
        Assert.Equal("Olinda", await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));
        Assert.Null(await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 2"));
        Assert.Equal(0, await db.Db.TranCountAsync("t1", default));
    }

    [LocalDbFact]
    public async Task Grava_decimal_data_bool_e_null()
    {
        await using var db = await LocalDb.CreateAsync(Setup);

        Assert.Equal("12.35", (await db.Edit.ApplyAsync(Req(3, "12.345"), default)).Value);
        Assert.Equal("2026-05-06 07:08:00", (await db.Edit.ApplyAsync(Req(4, "2026-05-06 07:08"), default)).Value);
        Assert.Equal(false, (await db.Edit.ApplyAsync(Req(5, "false"), default)).Value);
        Assert.Null((await db.Edit.ApplyAsync(Req(2, null), default)).Value);
        Assert.Null(await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));
    }

    [LocalDbFact]
    public async Task Num_join_altera_so_a_tabela_da_coluna()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        const string sql = "SELECT c.Id, c.Nome, p.Id, p.Total FROM Clientes c JOIN Pedidos p ON p.ClienteId = c.Id";

        await db.Edit.ApplyAsync(Req(3, "1.00", sql, ["1", "Ana", "7", "99.90"]), default);

        Assert.Equal(1.00m, await db.ScalarAsync("SELECT Total FROM Pedidos WHERE Id = 7"));
    }

    [LocalDbFact]
    public async Task Nao_grava_se_o_valor_mudou_no_banco()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        await db.ExecAsync("UPDATE Clientes SET Cidade = 'Natal' WHERE Id = 1");

        var ex = await Assert.ThrowsAsync<CellEditException>(() => db.Edit.ApplyAsync(Req(2, "Olinda"), default));

        Assert.Contains("mudou", ex.Message);
        Assert.Equal("Natal", await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));
        Assert.Equal(0, await db.Db.TranCountAsync("t1", default));
    }

    [LocalDbFact]
    public async Task Com_transacao_aberta_fica_pendente_ate_o_commit_ou_rollback()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        await db.ExecAsync("BEGIN TRANSACTION");

        var done = await db.Edit.ApplyAsync(Req(2, "Olinda"), default);
        Assert.True(done.Pending);
        await Assert.ThrowsAsync<CellEditException>(() => db.Edit.ApplyAsync(Req(2, "Outra"), default));
        Assert.Equal(1, await db.Db.TranCountAsync("t1", default));
        Assert.Equal("Olinda", await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));

        await db.ExecAsync("ROLLBACK TRANSACTION");
        Assert.Equal("Recife", await db.ScalarAsync("SELECT Cidade FROM Clientes WHERE Id = 1"));
    }

    [LocalDbFact]
    public async Task Recusa_o_que_nao_e_seguro_editar()
    {
        await using var db = await LocalDb.CreateAsync(Setup);

        async Task Refused(CellEditRequest r, string expected)
        {
            var ex = await Assert.ThrowsAsync<CellEditException>(() => db.Edit.PrepareAsync(r, default));
            Assert.Contains(expected, ex.Message);
        }

        await Refused(Req(0, "Zeca", "SELECT Nome FROM Clientes", ["Ana"]), "Id");
        await Refused(Req(0, "9"), "chave primária");
        await Refused(Req(6, "9"), "calculada");
        await Refused(Req(1, null), "NULL");
        await Refused(Req(3, "1,5"), "ponto");
        await Refused(Req(1, "Zeca", "SELECT Id, Nome FROM vClientes", ["1", "Ana"]), "vClientes");
        await Refused(Req(0, "y", "SELECT Nome FROM SemChave", ["x"]), "chave primária");
        await Refused(Req(0, "y", "SELECT UPPER(Nome) FROM Clientes", ["ANA"]), "calculada");
        Assert.Equal("Ana", await db.ScalarAsync("SELECT Nome FROM Clientes WHERE Id = 1"));
    }

    [IntegrationTheory]
    [MemberData(nameof(TestServers.All), MemberType = typeof(TestServers))]
    public async Task MySql_grava_uma_linha_e_recusa_o_que_mudou(string server)
    {
        await using var h = await Harness.OpenAsync(server);
        await h.RunAsync("DROP TABLE IF EXISTS edit_t; CREATE TABLE edit_t (id int PRIMARY KEY, nome varchar(40), ativo tinyint(1), quando datetime) ENGINE=InnoDB; INSERT INTO edit_t VALUES (1, 'Ana', 1, '2026-01-02 03:04:05'), (2, 'Bia', 0, NULL)");
        var edit = new CellEditService(h.Sessions, h.Db);
        const string sql = "SELECT id, nome AS apelido, ativo, quando FROM edit_t";
        string?[] row = ["1", "Ana", "true", "2026-01-02 03:04:05"];

        var done = await edit.ApplyAsync(new CellEditRequest(h.TabId, sql, 1, row, "Olga"), default);

        Assert.Equal("Olga", done.Value);
        Assert.Equal(1, await h.ScalarAsync("SELECT COUNT(*) FROM edit_t WHERE nome = 'Olga'"));
        await Assert.ThrowsAsync<CellEditException>(() => edit.ApplyAsync(new CellEditRequest(h.TabId, sql, 1, row, "Zeca"), default));
        await Assert.ThrowsAsync<CellEditException>(() => edit.PrepareAsync(new CellEditRequest(h.TabId, "SELECT nome FROM edit_t", 0, ["Olga"], "x"), default));
        await h.RunAsync("DROP TABLE edit_t");
    }
}
