using SqlDesk.Core.Execution;
using SqlDesk.Host.Bridge;

namespace SqlDesk.Host.Handlers;

/// <summary>Base da edição de célula: recusada com execução ou decisão de commit/rollback em andamento.</summary>
public abstract class CellHandler<TResponse>(QueryRunner runner, GuardedRunner guard) : MessageHandler<CellEditRequest, TResponse>
{
    protected abstract Task<TResponse> RunAsync(CellEditRequest r, CancellationToken ct);

    protected override async Task<TResponse> HandleAsync(CellEditRequest r, CancellationToken ct)
    {
        if (runner.IsRunning(r.TabId)) throw new BridgeException("busy", "Esta aba está executando um comando.");
        if (guard.HasPending(r.TabId)) throw new BridgeException("guard_pending", "Há uma decisão de commit/rollback pendente nesta aba.");
        try { return await RunAsync(r, ct); }
        catch (CellEditException ex) { throw new BridgeException("cell_refused", ex.Message); }
        catch (TabNotConnectedException ex) { throw new BridgeException("not_connected", ex.Message); }
    }
}

/// <summary>Confere se a célula pode ser gravada e devolve o UPDATE para o usuário confirmar. Não altera nada.</summary>
public sealed class CellPrepareHandler(QueryRunner runner, GuardedRunner guard, CellEditService edit)
    : CellHandler<CellEditPlan>(runner, guard)
{
    public override string Type => "cell.prepare";
    protected override Task<CellEditPlan> RunAsync(CellEditRequest r, CancellationToken ct) => edit.PrepareAsync(r, ct);
}

public sealed class CellApplyHandler(QueryRunner runner, GuardedRunner guard, CellEditService edit, TransactionNotifier notifier)
    : CellHandler<CellEditResult>(runner, guard)
{
    public override string Type => "cell.apply";

    protected override async Task<CellEditResult> RunAsync(CellEditRequest r, CancellationToken ct)
    {
        var result = await edit.ApplyAsync(r, ct);
        await notifier.RefreshAsync(r.TabId);
        return result;
    }
}
