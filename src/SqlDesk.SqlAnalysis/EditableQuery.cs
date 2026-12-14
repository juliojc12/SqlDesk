using System.Text;

namespace SqlDesk.SqlAnalysis;

/// <summary>Tabela citada no FROM ou num JOIN, sem os colchetes ou crases.</summary>
public sealed record QueryTable(string? Schema, string Name);

/// <summary>
/// Diz se o resultado de uma consulta pode ser editado: um único SELECT sobre tabelas citadas pelo nome, cada uma uma
/// vez só, para que cada coluna do resultado aponte para exatamente uma linha de uma tabela. Na dúvida, recusa.
/// Quem chama ainda precisa conferir no catálogo que todas são tabelas de verdade (uma view poderia reler a tabela).
/// </summary>
public static class EditableQuery
{
    private readonly record struct Token(string Text, bool Quoted, int Depth)
    {
        public bool Is(string word) => !Quoted && string.Equals(Text, word, StringComparison.OrdinalIgnoreCase);
        public bool IsName => Quoted || (Text.Length > 0 && (char.IsLetter(Text[0]) || Text[0] is '_' or '#'));
    }

    private static readonly string[] BlockedWords = ["UNION", "EXCEPT", "INTERSECT", "APPLY", "PIVOT", "UNPIVOT", "INTO"];

    private static readonly string[] ClauseWords = ["WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "OPTION", "OFFSET", "FOR", "WINDOW"];

    private static readonly string[] JoinWords = ["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "NATURAL", "STRAIGHT_JOIN"];

    public static bool TryAnalyze(string sql, bool mysql, out IReadOnlyList<QueryTable> tables, out string? reason)
    {
        var found = new List<QueryTable>();
        tables = found;
        reason = Analyze(sql, mysql, found);
        return reason is null;
    }

    private static string? Analyze(string sql, bool mysql, List<QueryTable> tables)
    {
        if (sql.Contains("/*!") || sql.Contains("/*M!", StringComparison.OrdinalIgnoreCase))
            return "a consulta tem comentário executável do MySQL";

        var t = Tokenize(sql, mysql);
        while (t.Count > 0 && t[^1].Is(";")) t.RemoveAt(t.Count - 1);
        if (t.Count == 0 || !t[0].Is("SELECT")) return "a consulta não é um SELECT simples";
        if (t.Any(x => x.Is(";"))) return "a consulta tem mais de um comando";
        foreach (var word in BlockedWords)
            if (t.Any(x => x.Is(word))) return $"a consulta usa {word}";

        var from = t.FindIndex(x => x.Depth == 0 && x.Is("FROM"));
        if (from < 0) return "a consulta não lê de uma tabela";
        if (t.Skip(1).Take(from - 1).Any(x => x.Is("SELECT"))) return "a consulta tem subconsulta na lista de colunas";
        if (t.Skip(from).Any(x => x.Depth == 0 && x.Is("SELECT"))) return "a consulta tem mais de um comando";

        var i = from;
        while (true)
        {
            // t[i] é o FROM, ou o JOIN: o que vem depois tem de ser o nome de uma tabela.
            i++;
            var parts = new List<string>();
            while (i < t.Count && t[i].IsName)
            {
                parts.Add(t[i].Text);
                i++;
                if (i < t.Count && t[i].Is(".")) i++;
                else break;
            }
            if (parts.Count == 0) return "a consulta usa subconsulta no lugar de uma tabela";
            if (parts.Count > 2) return "a consulta lê de outro banco ou servidor";
            if (i < t.Count && t[i].Is("(") ) return "a consulta lê de uma função";
            tables.Add(new QueryTable(parts.Count == 2 ? parts[0] : null, parts[^1]));

            // Pula apelido, dicas e a condição do ON até o próximo JOIN ou o fim da lista de tabelas.
            while (i < t.Count && !(t[i].Depth == 0 && t[i].Is("JOIN")) && !(t[i].Depth == 0 && t[i].Is("STRAIGHT_JOIN")))
            {
                if (t[i].Depth == 0 && ClauseWords.Any(t[i].Is)) return Repeated(tables);
                if (t[i].Depth == 0 && t[i].Is(",")) return "a consulta separa tabelas por vírgula (use JOIN)";
                i++;
            }
            if (i >= t.Count) return Repeated(tables);
        }
    }

    private static string? Repeated(List<QueryTable> tables) =>
        tables.GroupBy(x => x.Name, StringComparer.OrdinalIgnoreCase).FirstOrDefault(g => g.Count() > 1) is { } twice
            ? $"a tabela {twice.Key} aparece mais de uma vez na consulta"
            : null;

    /// <summary>Palavras, nomes e sinais; strings e comentários são descartados.</summary>
    private static List<Token> Tokenize(string sql, bool mysql)
    {
        var tokens = new List<Token>();
        var depth = 0;
        var i = 0;
        char Peek(int k) => k < sql.Length ? sql[k] : '\0';
        while (i < sql.Length)
        {
            var c = sql[i];
            if (char.IsWhiteSpace(c)) i++;
            else if ((c == '-' && Peek(i + 1) == '-') || (mysql && c == '#'))
            {
                while (i < sql.Length && sql[i] != '\n') i++;
            }
            else if (c == '/' && Peek(i + 1) == '*')
            {
                var end = sql.IndexOf("*/", i + 2, StringComparison.Ordinal);
                i = end < 0 ? sql.Length : end + 2;
            }
            else if (c == '\'' || (mysql && c == '"'))
            {
                for (i++; i < sql.Length; i++)
                {
                    if (mysql && sql[i] == '\\') i++;
                    else if (sql[i] == c)
                    {
                        if (Peek(i + 1) == c) i++;
                        else break;
                    }
                }
                i++;
                tokens.Add(new Token("'", false, depth));
            }
            else if (c is '[' or '`' or '"')
            {
                var close = c == '[' ? ']' : c;
                var name = new StringBuilder();
                for (i++; i < sql.Length; i++)
                {
                    if (sql[i] == close)
                    {
                        if (Peek(i + 1) != close) break;
                        i++;
                    }
                    name.Append(sql[i]);
                }
                i++;
                tokens.Add(new Token(name.ToString(), true, depth));
            }
            else if (char.IsLetterOrDigit(c) || c is '_' or '#' or '@' or '$')
            {
                var start = i;
                while (i < sql.Length && (char.IsLetterOrDigit(sql[i]) || sql[i] is '_' or '#' or '@' or '$')) i++;
                tokens.Add(new Token(sql[start..i], false, depth));
            }
            else
            {
                if (c == ')') depth--;
                tokens.Add(new Token(c.ToString(), false, depth));
                if (c == '(') depth++;
                i++;
            }
        }
        return tokens;
    }
}
