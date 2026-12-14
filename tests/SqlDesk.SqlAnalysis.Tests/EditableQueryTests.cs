using SqlDesk.SqlAnalysis;

namespace SqlDesk.SqlAnalysis.Tests;

public class EditableQueryTests
{
    private static string Tables(string sql, bool mysql = false)
    {
        Assert.True(EditableQuery.TryAnalyze(sql, mysql, out var tables, out var reason), reason);
        return string.Join(",", tables.Select(t => t.Schema is null ? t.Name : $"{t.Schema}.{t.Name}"));
    }

    [Theory]
    [InlineData("SELECT * FROM Clientes", "Clientes")]
    [InlineData("select top 100 c.Nome from dbo.Clientes c where c.Id > 1 order by c.Nome, c.Id;", "dbo.Clientes")]
    [InlineData("SELECT * FROM [dbo].[Meus Clientes] AS c WITH (NOLOCK)", "dbo.Meus Clientes")]
    [InlineData("-- nota\n/* bloco */ SELECT * FROM Clientes WHERE Nome = 'FROM x, y UNION'", "Clientes")]
    [InlineData("SELECT * FROM Clientes c INNER JOIN Pedidos p ON p.ClienteId = c.Id LEFT OUTER JOIN Itens i ON i.PedidoId = p.Id WHERE p.Total IN (1, 2)", "Clientes,Pedidos,Itens")]
    [InlineData("SELECT * FROM Pedidos WHERE ClienteId IN (SELECT Id FROM Clientes)", "Pedidos")]
    public void Aceita_select_sobre_tabelas(string sql, string expected) => Assert.Equal(expected, Tables(sql));

    [Fact]
    public void Aceita_crases_e_limit_do_mysql() =>
        Assert.Equal("loja.clientes", Tables("SELECT * FROM `loja`.`clientes` c # fim\nWHERE c.nome = 'a\\'b' LIMIT 100", mysql: true));

    [Theory]
    [InlineData("UPDATE Clientes SET Nome = 'x'")]
    [InlineData("WITH x AS (SELECT * FROM T) SELECT * FROM x a JOIN x b ON 1 = 1")]
    [InlineData("SELECT * FROM T a JOIN T b ON b.Id = a.PaiId")]
    [InlineData("SELECT * FROM dbo.T a JOIN T b ON b.Id = a.PaiId")]
    [InlineData("SELECT * FROM A, B")]
    [InlineData("SELECT * FROM A JOIN B ON A.x = B.x, C")]
    [InlineData("SELECT * FROM (SELECT * FROM T) x")]
    [InlineData("SELECT * FROM A JOIN (SELECT * FROM B) b ON 1 = 1")]
    [InlineData("SELECT Id FROM A UNION SELECT Id FROM B")]
    [InlineData("SELECT Id, (SELECT Nome FROM B) AS n FROM A")]
    [InlineData("SELECT * FROM A CROSS APPLY dbo.fn(A.Id) f")]
    [InlineData("SELECT * FROM dbo.fn(1)")]
    [InlineData("SELECT * INTO B FROM A")]
    [InlineData("SELECT * FROM A SELECT * FROM B")]
    [InlineData("SELECT * FROM A; SELECT * FROM B")]
    [InlineData("SELECT * FROM outro.dbo.A")]
    [InlineData("SELECT 1")]
    [InlineData("SELECT * FROM A /*!50000 JOIN B */")]
    public void Recusa_o_que_nao_identifica_a_linha_com_certeza(string sql)
    {
        Assert.False(EditableQuery.TryAnalyze(sql, mysql: false, out _, out var reason));
        Assert.False(string.IsNullOrWhiteSpace(reason));
    }
}
