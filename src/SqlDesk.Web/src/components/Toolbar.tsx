import { textOn } from '../colors'
import { Toggle } from './Toggle'
import { retriesOnRun, type Tab } from '../tabsState'

interface Props {
  tab: Tab
  color: string
  onSave: () => void
  onOpen: () => void
  onConnect: () => void
  onDisconnect: () => void
  onPickConnection: () => void
  running: boolean
  onRun: () => void
  onRunScript: () => void
  onStop: () => void
  tranCount: number
  onBeginTran: () => void
  autoAlias: boolean
  onToggleAlias: () => void
  metaLoading: boolean
  onFormat: () => void
  onExplain: () => void
  onRefreshMetadata: () => void
  aiMode: boolean
  aiBusy: boolean
  onToggleAi: () => void
}

const ghost = 'flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 text-sm text-fg enabled:hover:bg-hover disabled:opacity-40'

export function Toolbar({ tab, color, onSave, onOpen, onConnect, onDisconnect, onPickConnection, running, onRun, onRunScript, onStop, tranCount, onBeginTran, autoAlias, onToggleAlias, metaLoading, onRefreshMetadata, onFormat, onExplain, aiMode, aiBusy, onToggleAi }: Props) {
  const connected = tab.status === 'connected'
  const canRun = (connected || retriesOnRun(tab)) && !running && !aiBusy
  return (
    <div role="toolbar" aria-label="Ações da aba" className="mx-2 mb-2 flex shrink-0 flex-wrap items-center gap-1.5 rounded-3xl border border-line bg-input py-2 pl-3 pr-2">
      <button
        disabled={!canRun}
        onClick={onRun}
        title={aiMode
          ? 'Modo IA: converte o pedido (seleção ou parágrafo sob o cursor) em uma consulta de leitura e a executa (Ctrl+Enter)'
          : 'Executar a seleção ou o statement sob o cursor (Ctrl+Enter). Ctrl+\\ abre o resultado em nova sub-aba'}
        style={{ backgroundColor: color, color: textOn(color) }}
        data-busy={running || aiBusy}
        className="run-button flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-5 font-display text-[15px] font-semibold disabled:opacity-50"
      >
        <span className="icon">{aiMode ? '' : ''}</span> {aiBusy ? 'Consultando…' : aiMode ? 'Consultar (IA)' : 'Executar'}
      </button>
      <button disabled={!canRun} onClick={onRunScript} title="Executar o script inteiro (F5)" className={ghost}>
        <span className="icon">&#xEA37;</span> Script
      </button>
      <button
        disabled={!running}
        onClick={onStop}
        title="Parar (Esc)"
        aria-label="Parar"
        style={running ? { backgroundColor: '#C42B1C', color: '#FFFFFF' } : undefined}
        className={`${running ? 'font-medium' : 'text-fg opacity-40'} flex h-8 items-center gap-2 rounded-full px-3 text-sm`}
      >
        <span className="icon">&#xE71A;</span> {running && 'Parar'}
      </button>
      <button
        disabled={!canRun || tranCount > 0}
        onClick={onBeginTran}
        title={tranCount > 0 ? 'Há uma transação aberta nesta aba (Commit e Rollback na barra de status)' : 'Iniciar uma transação nesta aba (BEGIN TRANSACTION)'}
        className={ghost}
      >
        <span className="icon">&#xE8C8;</span> {tranCount > 0 ? 'Transação aberta' : 'Transação'}
      </button>
      <span className="mx-1 h-5 w-px bg-line" aria-hidden />
      <button className={`${ghost} icon w-9 justify-center px-0`} title="Salvar (Ctrl+S)" aria-label="Salvar" onClick={onSave}>&#xE74E;</button>
      <button className={`${ghost} icon w-9 justify-center px-0`} title="Abrir arquivo .sql (Ctrl+O)" aria-label="Abrir arquivo" onClick={onOpen}>&#xE8E5;</button>
      <span className="mx-1 h-5 w-px bg-line" aria-hidden />
      <button
        className={`${ghost} icon w-9 justify-center px-0 ${metaLoading ? 'animate-pulse' : ''}`}
        title="Atualizar metadados (tabelas e colunas do autocomplete)"
        aria-label="Atualizar metadados"
        disabled={tab.connectionId === null}
        onClick={onRefreshMetadata}
      >
        &#xE72C;
      </button>
      <button className={ghost} title="Formatar o SQL: a seleção ou o texto todo (Shift+Alt+F)" onClick={onFormat}>
        Formatar
      </button>
      <button className={ghost} disabled={!connected || running} title="Plano estimado da consulta sob o cursor, sem executar (Ctrl+Shift+E)" onClick={onExplain}>
        Plano
      </button>
      <Toggle
        on={autoAlias}
        label="Alias"
        title={`Alias automático ao aceitar uma tabela depois de FROM ou JOIN (${autoAlias ? 'ligado' : 'desligado'})`}
        onClick={onToggleAlias}
      />
      <Toggle
        on={aiMode}
        label="IA"
        title={`Modo IA (${aiMode ? 'ligado' : 'desligado'}): escreva o que quer consultar em português e o Ctrl+Enter converte em SQL e executa (só consultas de leitura; qualquer outra coisa nunca é executada)`}
        onClick={onToggleAi}
      />

      <div className="ml-auto flex min-w-0 items-center gap-3 text-[15px] text-muted">
        {tab.connectionId === null ? (
          <button className={ghost} onClick={onPickConnection}>Escolher conexão…</button>
        ) : (
          <>
            {connected ? (
              <button className={ghost} onClick={onDisconnect}>Desconectar</button>
            ) : (
              tab.status !== 'connecting' && <button className={ghost} onClick={onConnect}>Conectar</button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
