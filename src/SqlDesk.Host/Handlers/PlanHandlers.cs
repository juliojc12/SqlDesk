using SqlDesk.Core.Execution;
using SqlDesk.Core.Plans;
using SqlDesk.Core.Sessions;
using SqlDesk.Host.Bridge;

namespace SqlDesk.Host.Handlers;

public sealed record PlanRequest(string TabId, string Text, int Cursor, int SelectionStart, int SelectionEnd);

public sealed record PlanResponse(string Sql, PlanNode Root);

/// <summary>
/// Plano estimado do statement sob o cursor (ou da seleção). Usa uma conexão própria: o SHOWPLAN nunca fica ligado na
/// conexão da aba. Por isso tabelas temporárias da aba não são vistas.
/// </summary>
public sealed class PlanHandler(TabSessionManager sessions) : MessageHandler<PlanRequest, PlanResponse>
{
    public override string Type => "plan.explain";

    protected override async Task<PlanResponse> HandleAsync(PlanRequest r, CancellationToken ct)
    {
        if (sessions.GetProvider(r.TabId) is not { } provider || sessions.GetConnection(r.TabId) is not { } tab
            || sessions.GetConnectionId(r.TabId) is not { } connectionId)
            throw new BridgeException("not_connected", "A aba não está conectada.");

        var plan = ExecutionPlanner.Plan(provider.Analyzer, r.Text, r.Cursor, r.SelectionStart, r.SelectionEnd, wholeScript: false);
        var batches = plan switch
        {
            ExecutionPlan.Runnable p => p.Batches,
            ExecutionPlan.Dangerous p => p.Batches,
            _ => null,
        };
        if (batches is not { Count: 1 }) throw new BridgeException("plan_refused", "Coloque o cursor em uma única consulta para ver o plano.");
        var sql = batches[0].Text;

        try
        {
            var (side, _) = await sessions.OpenSideConnectionAsync(connectionId, ct);
            await using var connection = side;
            if (!string.IsNullOrEmpty(tab.Database) && tab.Database != connection.Database) await connection.ChangeDatabaseAsync(tab.Database, ct);
            return new PlanResponse(sql, await PlanService.ExplainAsync(connection, provider, sql, sessions.GetCommandTimeout(r.TabId) ?? 30, ct));
        }
        catch (PlanException ex) { throw new BridgeException("plan_refused", ex.Message); }
        catch (Exception ex) when (ex is ConnectFailedException or PasswordRequiredException or System.Data.Common.DbException)
        {
            throw new BridgeException("plan_refused", ex.Message);
        }
    }
}
