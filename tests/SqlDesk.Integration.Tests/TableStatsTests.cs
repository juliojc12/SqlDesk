using System.Data.Common;
using SqlDesk.Core.Metadata;
using SqlDesk.Core.Providers;

namespace SqlDesk.Integration.Tests;

public class TableStatsTests
{
    private const string Setup = """
        CREATE TABLE QuaseCheia (Id int IDENTITY(2000000000,1) PRIMARY KEY, Nome nvarchar(50))
        CREATE TABLE Folgada (Id bigint IDENTITY PRIMARY KEY, Nome nvarchar(50))
        CREATE TABLE Negativa (Id int IDENTITY(-1,-1) PRIMARY KEY, Nome nvarchar(50))
        CREATE TABLE SemId (Nome nvarchar(50))
        GO
        INSERT INTO QuaseCheia (Nome) VALUES (N'a');
        INSERT INTO Folgada (Nome) VALUES (N'a');
        INSERT INTO Negativa (Nome) VALUES (N'a');
        """;

    [LocalDbFact]
    public async Task SqlServer_le_tamanho_uso_do_id_e_tamanho_do_banco()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        var service = new MetadataService((_, ct) => db.OpenSideAsync(ct));
        var id = Guid.NewGuid();
        var done = new TaskCompletionSource<string?>();
        service.StartLoad(id, false, (phase, message) => { if (phase != MetaPhase.Objects) done.TrySetResult(message); });
        Assert.Null(await done.Task.WaitAsync(TimeSpan.FromSeconds(60)));

        var stats = service.Get(id)!.Stats;
        Assert.NotNull(stats);
        MetaTableStat Of(string name) => Assert.Single(stats.Tables, t => t.Name == name);
        Assert.True(Of("QuaseCheia").Bytes > 0);
        Assert.InRange(Of("QuaseCheia").IdPercent!.Value, 93, 94);
        Assert.InRange(Of("Folgada").IdPercent!.Value, 0, 1);
        Assert.Null(Of("Negativa").IdPercent);
        Assert.Null(Of("SemId").IdPercent);
        Assert.True(stats.DbUsedBytes > 0);
    }

    [LocalDbFact]
    public async Task Uma_consulta_que_falha_nao_derruba_as_outras()
    {
        await using var db = await LocalDb.CreateAsync(Setup);
        var (connection, provider) = await db.OpenSideAsync(default);
        await using var conn = connection;

        var stats = await MetadataService.LoadStatsAsync(conn, new SemTamanho(provider.Metadata));

        var t = Assert.Single(stats.Tables, x => x.Name == "QuaseCheia");
        Assert.Null(t.Bytes);
        Assert.NotNull(t.IdPercent);
        Assert.True(stats.DbUsedBytes > 0);
    }

    private sealed class SemTamanho(IMetadataSql inner) : IMetadataSql
    {
        public string ObjectsSql => inner.ObjectsSql;
        public string ColumnsSql => inner.ColumnsSql;
        public string ForeignKeysSql => inner.ForeignKeysSql;
        public string TableSizesSql => "SELECT * FROM esta_tabela_nao_existe";
        public string IdUsageSql => inner.IdUsageSql;
        public string DatabaseSizeSql => inner.DatabaseSizeSql;
        public string ObjectKind(string rawType) => inner.ObjectKind(rawType);
        public string FormatType(DbDataReader row) => inner.FormatType(row);
        public bool HasSchemaLevel => inner.HasSchemaLevel;
    }
}
