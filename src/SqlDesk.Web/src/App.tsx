import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { BridgeCallError, invoke, on } from './bridge'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ConnectionDialog, nextDefaultColor } from './components/ConnectionDialog'
import { EditorPane, modelPath } from './components/EditorPane'
import { ResultsPanel } from './components/ResultsPanel'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { AppCloseDialog, DangerDialog, GuardDialog, TranAdviceBar, TranCloseDialog } from './components/GuardDialogs'
import { ExportChoiceDialog, ExportToast, type ExportJob } from './components/ExportDialogs'
import { ConnectionPicker, PasswordPrompt, UnsavedDialog } from './components/TabDialogs'
import { TabBar } from './components/TabBar'
import { TitleBar } from './components/TitleBar'
import { LivingBackground, type Mood } from './components/LivingBackground'
import { SchemaMap } from './components/SchemaMap'
import { PlanView } from './components/PlanView'
import { Toolbar } from './components/Toolbar'
import { generateAlias } from './alias'
import { describeRejection, errorDisplayMs } from './rejections'
import { buildLoadedPayload, resultOrdinal, suggestedFileName, type GridView } from './exporter'
import { NEUTRAL_COLOR } from './colors'
import { registerCompletion } from './completion'
import type {
  AppCloseRequestedEvent, CellEditPlan, CellEditRequest, PlanResponse, ConnectionInfo, ExportProgressEvent, DocRange, GuardExpiredEvent, GuardInfo, MetadataUpdatedEvent, TabConnectionLostEvent,
  TabTransactionEvent,
} from './contracts'
import { findRequest, resultText } from './aiRequest'
import { formatEditor, highlightRange, replaceRequest, revealLine, snapshotOf, wrapInTransaction, type EditorSnapshot } from './editorActions'
import { quoteIfNeeded } from './suggest'
import { applyMetadata, getMeta, patchMeta, providerOfTab, setConnectionDatabase, setConnectionProvider, setTabConnection, useMeta } from './metadataStore'
import { aliasReservedWords, providerOf } from './providers'
import type { MetaObject } from './metadataIndex'
import { monaco } from './monacoSetup'
import { SettingsDialog } from './components/SettingsDialog'
import { getAiEnabled, getAutoAlias, getCsvDelimiter, getMaxRows, loadSettings, saveSettings, type AppSettings } from './settings'
import { beginRun, failRun, finishRun, type ResultSet } from './results'
import { clearResults, getResults, listenToQueryEvents, updateResults, useTabResults } from './resultsStore'
import { deserialize, initialTabsState, isDirty, retriesOnRun, serialize, tabsReducer, type Tab } from './tabsState'

const msg = (e: unknown) => (e instanceof BridgeCallError ? e.detail.message : String(e))

async function loadMetadata(connectionId: string) {
  try {
    applyMetadata(connectionId, await invoke('metadata.get', { connectionId }))
  } catch (e) {
    patchMeta(connectionId, { loading: false, error: msg(e) })
  }
}

function loadNumber(key: string, fallback: number): number {
  try {
    const v = Number(localStorage.getItem(key))
    return Number.isFinite(v) && v > 0 ? v : fallback
  } catch {
    return fallback
  }
}

function storeNumber(key: string, value: number) {
  try {
    localStorage.setItem(key, String(Math.round(value)))
  } catch {
    /* preferência de conveniência; sem armazenamento, segue com o padrão */
  }
}

interface RunOpts {
  newSubTab?: boolean
  snapshot?: EditorSnapshot
  noRowLimit?: boolean
  confirmDangerous?: boolean
  skipTranAdvice?: boolean
  /** Modo IA: pergunta e SQL gerado, mostrados nas mensagens da execução (e mantidos se a execução pedir confirmação). */
  aiIntro?: string
  /** A chamada vem de um diálogo que acabou de fechar (o estado dele ainda não saiu do ref). */
  fromDialog?: boolean
}
type RunMode = 'current' | 'script'

type Picker = { purpose: 'new-tab' | 'open-file' | 'assign'; title: string; file?: { path: string; name: string; content: string }; tabId?: string }

export default function App() {
  const [connections, setConnections] = useState<ConnectionInfo[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [tabsState, dispatch] = useReducer(tabsReducer, initialTabsState)
  const [booted, setBooted] = useState(false)
  const [editing, setEditing] = useState<{ connection: ConnectionInfo | null } | null>(null)
  const [deleting, setDeleting] = useState<ConnectionInfo | null>(null)
  const [closing, setClosing] = useState<Tab | null>(null)
  const [picker, setPicker] = useState<Picker | null>(null)
  const [promptTabId, setPromptTabId] = useState<string | null>(null)
  const [promptError, setPromptError] = useState<string | undefined>()
  // Aviso de erro: some sozinho depois de alguns segundos. Só os críticos (`sticky`) ficam até o usuário fechar.
  const [errorBanner, setErrorBanner] = useState<{ text: string; sticky: boolean } | null>(null)
  const setError = useCallback((text: string | null, opts?: { sticky?: boolean }) => {
    setErrorBanner(text === null ? null : { text, sticky: opts?.sticky ?? false })
  }, [])
  const [notice, setNotice] = useState<string | null>(null)
  const [tranCounts, setTranCounts] = useState<Record<string, number>>({})
  const [danger, setDanger] = useState<{ tabId: string; mode: RunMode; opts: RunOpts; blocked: { line: number; description: string }[]; irreversible: boolean } | null>(null)
  const [guardDlg, setGuardDlg] = useState<{ tabId: string; guard: GuardInfo } | null>(null)
  const [guardBusy, setGuardBusy] = useState(false)
  const [advice, setAdvice] = useState<{ tabId: string; mode: RunMode; opts: RunOpts; range: DocRange } | null>(null)
  const [noAdvice, setNoAdvice] = useState<ReadonlySet<string>>(new Set())
  const [closingTran, setClosingTran] = useState<Tab | null>(null)
  const [tranBusy, setTranBusy] = useState(false)
  const [appClose, setAppClose] = useState<{ tabId: string; count: number }[] | null>(null)
  const [exportChoice, setExportChoice] = useState<{ format: 'csv' | 'xlsx'; set: ResultSet; view: GridView } | null>(null)
  const [exportJob, setExportJob] = useState<ExportJob | null>(null)
  const [autoAlias, setAutoAliasState] = useState(getAutoAlias)
  const [aiMode, setAiMode] = useState(getAiEnabled)
  const [aiBusyTab, setAiBusyTab] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const [plan, setPlan] = useState<PlanResponse | null>(null)
  const [cellEdit, setCellEdit] = useState<{ request: CellEditRequest; plan: CellEditPlan; setKey: string; row: number } | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState<{ message: string; run: () => Promise<void> } | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(() => loadNumber('sidebarWidth', 260))
  const [resultsHeight, setResultsHeight] = useState(() => loadNumber('resultsHeight', 260))

  const { tabs, activeId } = tabsState
  const activeTab = tabs.find((t) => t.id === activeId) ?? null
  const connById = useCallback((id: string | null) => connections.find((c) => c.id === id) ?? null, [connections])
  const activeConn = connById(activeTab?.connectionId ?? null)
  const activeColor = activeConn?.color ?? NEUTRAL_COLOR
  const results = useTabResults(activeId)
  const connectedIds = useMemo(
    () => new Set(tabs.filter((t) => t.status === 'connected' && t.connectionId).map((t) => t.connectionId as string)),
    [tabs],
  )

  // O índice de metadados usa o banco atual da conexão para desempatar nomes sem schema (MySQL); o autocomplete e o
  // formatador usam o provedor da conexão para escolher o dialeto.
  useEffect(() => {
    connections.forEach((c) => {
      setConnectionDatabase(c.id, c.settings.database)
      setConnectionProvider(c.id, providerOf(c.settings).id)
    })
  }, [connections])

  // ---------- Inicialização: conexões + restauração das abas ----------
  useEffect(() => {
    void (async () => {
      try {
        const list = (await invoke('connections.list', {})).connections
        setConnections(list)
        const saved = await invoke('session.load', {})
        dispatch({ type: 'restore', state: deserialize(saved.state, new Set(list.map((c) => c.id))) })
      } catch (e) {
        setError(msg(e))
      } finally {
        setBooted(true)
      }
    })()
  }, [setError])

  const reloadConnections = useCallback(async () => {
    try {
      const list = (await invoke('connections.list', {})).connections
      setConnections(list)
      return list
    } catch (e) {
      setError(msg(e))
      return null
    }
  }, [setError])

  // ---------- Eventos de execução (resultados, mensagens, transações) ----------
  useEffect(() => {
    const offResults = listenToQueryEvents()
    const offTran = on<TabTransactionEvent>('tab.transaction', (p) =>
      setTranCounts((m) => (m[p.tabId] === p.count ? m : { ...m, [p.tabId]: p.count })),
    )
    const offLost = on<TabConnectionLostEvent>('tab.connectionLost', (p) => {
      dispatch({ type: 'setStatus', id: p.tabId, status: 'disconnected', message: 'A conexão com o servidor caiu.' })
      setGuardDlg((g) => (g?.tabId === p.tabId ? null : g))
      if (p.hadTransaction) setError('A conexão caiu e o servidor desfez a transação aberta (rollback): as alterações não confirmadas foram perdidas.', { sticky: true })
      else setNotice('A conexão com o servidor caiu.')
    })
    // Sem resposta em 120 s o backend já fez o rollback; só resta fechar o diálogo e avisar.
    const offExpired = on<GuardExpiredEvent>('query.guardExpired', (p) => {
      setGuardDlg((g) => (g?.tabId === p.tabId ? null : g))
      setNotice(p.message)
    })
    // Promessa rejeitada sem tratamento (falha inesperada de uma chamada): aviso em vez de falha silenciosa.
    const onRejection = (e: PromiseRejectionEvent) => {
      e.preventDefault()
      const text = describeRejection(e.reason) // cancelamentos (ex.: o "Canceled" do Monaco) não são falha e não avisam
      if (text) setError(text)
    }
    window.addEventListener('unhandledrejection', onRejection)
    const offClose = on<AppCloseRequestedEvent>('app.closeRequested', (p) => setAppClose(p.tabs))
    const offExport = on<ExportProgressEvent>('export.progress', (p) =>
      setExportJob((j) => (j && j.id === p.exportId && j.status === 'running' ? { ...j, rows: p.rows } : j)),
    )
    const offMeta = on<MetadataUpdatedEvent>('metadata.updated', (p) => {
      if (p.phase === 'error') patchMeta(p.connectionId, { loading: false, error: p.message ?? 'Não foi possível carregar os metadados.' })
      else void loadMetadata(p.connectionId)
    })
    return () => {
      window.removeEventListener('unhandledrejection', onRejection)
      offExport()
      offMeta()
      offResults()
      offTran()
      offLost()
      offExpired()
      offClose()
    }
  }, [setError])

  useEffect(() => {
    if (!errorBanner || errorBanner.sticky) return
    const h = window.setTimeout(() => setErrorBanner(null), errorDisplayMs(errorBanner.text))
    return () => window.clearTimeout(h)
  }, [errorBanner])

  useEffect(() => {
    if (!notice) return
    const h = window.setTimeout(() => setNotice(null), 5000)
    return () => window.clearTimeout(h)
  }, [notice])

  // ---------- Metadados (autocomplete e árvore de objetos) ----------
  useEffect(() => {
    registerCompletion()
  }, [])

  // O provider do Monaco só enxerga o modelo da aba: aqui se mantém a conexão de cada uma.
  useEffect(() => {
    tabs.forEach((t) => setTabConnection(t.id, t.connectionId))
  }, [tabs])

  /** Dispara o carregamento em segundo plano (sem bloquear a interface). Sem `force`, não recarrega cache completo. */
  async function ensureMetadata(connectionId: string, force = false) {
    const current = getMeta(connectionId)
    if (!force && (current.loading || current.columnsLoaded)) return
    patchMeta(connectionId, { loading: true, error: undefined })
    try {
      const r = await invoke('metadata.refresh', { connectionId, force })
      if (!r.started && !r.loading) await loadMetadata(connectionId) // o backend já tinha o cache (o frontend foi recarregado)
    } catch (e) {
      patchMeta(connectionId, { loading: false, error: msg(e) })
    }
  }

  /**
   * Duplo clique na árvore: abre uma nova aba com `SELECT TOP 100 * FROM schema.Tabela alias` (ou EXEC, para procedure).
   * No MySQL: `SELECT * FROM banco.tabela alias LIMIT 100` (ou CALL), com crases onde precisar.
   */
  function openObject(conn: ConnectionInfo, o: MetaObject) {
    const p = providerOf(conn.settings).id
    const name = `${quoteIfNeeded(o.schema, p)}.${quoteIfNeeded(o.name, p)}`
    const alias = generateAlias(o.name, [], aliasReservedWords(p))
    const text = p === 'mysql'
      ? (o.type === 'procedure' ? `CALL ${name}()` : `SELECT * FROM ${name} ${alias} LIMIT 100`)
      : (o.type === 'procedure' ? `EXEC ${name}` : `SELECT TOP 100 * FROM ${name} ${generateAlias(o.name)}`)
    addTab(conn, { text, title: o.name })
  }

  /** Formata a seleção ou o texto todo da aba ativa. Nunca altera o texto se não puder garantir que o conteúdo é o mesmo. */
  function formatActive() {
    const tab = latest.current.activeTab
    if (!tab) return
    const r = formatEditor(tab.id, providerOfTab(tab.id))
    if (r?.status === 'refused') setNotice(`Não foi possível formatar com segurança (${r.reason}). O texto não foi alterado.`)
    else if (r?.status === 'unchanged') setNotice('O texto já está formatado.')
  }

  function toggleAi() {
    setAiMode(saveSettings({ ...loadSettings(), aiEnabled: !aiMode }).aiEnabled)
  }

  /**
   * Modo IA: o pedido em linguagem natural (seleção ou parágrafo sob o cursor) vira SQL no backend e, se a trava de somente
   * leitura aprovar, o SQL é EXECUTADO direto na aba, sem entrar no editor (o texto do pedido continua lá para ajustar e repetir).
   * Reprovado na trava, nada roda: o SQL substitui o pedido, comentado, só para revisão.
   */
  async function generateSql() {
    const l = latest.current
    const tab = l.activeTab
    if (!tab || l.modalOpen || aiBusyRef.current) return
    if (tab.connectionId === null) {
      setNotice('Escolha uma conexão para a aba antes de gerar uma consulta.')
      return
    }
    if (tab.status !== 'connected' && !(await connectForRun(tab, 'consultar'))) return
    const snap = snapshotOf(tab.id)
    const span = snap && findRequest(snap.text, snap.cursor, snap.selectionStart, snap.selectionEnd)
    if (!span) {
      setNotice('Modo IA: escreva o que você quer consultar (selecione o texto ou deixe o cursor no parágrafo) e use Ctrl+Enter.')
      return
    }
    aiBusyRef.current = true
    setAiBusyTab(tab.id)
    try {
      const r = await invoke('ai.generate', { tabId: tab.id, connectionId: tab.connectionId, prompt: span.text })
      if (r.readOnly) {
        // Só executa na mesma aba de onde saiu o pedido (o usuário pode ter trocado de aba durante a resposta).
        if (latest.current.activeTab?.id !== tab.id) {
          setNotice('Você trocou de aba enquanto a IA respondia, então a consulta não foi executada. Peça de novo.')
          return
        }
        setNotice(r.notes ? `${r.notes} O SQL gerado está na aba Mensagens.` : 'Consulta gerada e executada. O SQL está na aba Mensagens.')
        // O SQL entra como texto completo selecionado: é também o que "Carregar todas" e a exportação reexecutam.
        aiBusyRef.current = false
        setAiBusyTab(null)
        void execute('current', {
          snapshot: { text: r.sql, cursor: 0, selectionStart: 0, selectionEnd: r.sql.length },
          aiIntro: `Pergunta: ${span.text.trim()}

SQL gerado pela IA:
${r.sql}`,
        })
        return
      }
      const done = replaceRequest(tab.id, span.start, span.end, span.text, resultText(r.sql, false, r.reason))
      setNotice(done
        ? `A consulta pedida não é somente leitura (${r.reason ?? 'reprovada na trava'}), então NADA foi executado. O SQL entrou comentado no lugar do pedido, só para você revisar.`
        : 'O texto mudou enquanto a IA respondia, então nada foi alterado. Peça de novo.')
    } catch (e) {
      if (!(e instanceof BridgeCallError && e.detail.code === 'cancelled')) setNotice(msg(e))
    } finally {
      aiBusyRef.current = false
      setAiBusyTab(null)
    }
  }

  function toggleAutoAlias() {
    setAutoAliasState(saveSettings({ ...loadSettings(), autoAlias: !autoAlias }).autoAlias)
  }

  // ---------- Persistência das abas (com debounce) ----------
  const stateJson = useMemo(() => serialize(tabsState), [tabsState])
  useEffect(() => {
    if (!booted) return
    const h = window.setTimeout(() => void invoke('session.save', { state: stateJson }).catch((e) => setError(msg(e))), 500)
    return () => window.clearTimeout(h)
  }, [stateJson, booted, setError])

  // ---------- Conexão das abas ----------
  const connectTab = useCallback(async (tabId: string, connectionId: string, password?: string) => {
    dispatch({ type: 'setStatus', id: tabId, status: 'connecting' })
    try {
      const r = await invoke('tabs.open', { tabId, connectionId, password: password ?? null })
      dispatch({ type: 'setStatus', id: tabId, status: 'connected', serverVersion: r.serverVersion })
      void ensureMetadata(connectionId)
      setPromptTabId((cur) => (cur === tabId ? null : cur))
      return true
    } catch (e) {
      if (e instanceof BridgeCallError && e.detail.code === 'password_required') {
        dispatch({ type: 'setStatus', id: tabId, status: 'needs-password', message: 'Esta conexão não tem senha salva.' })
        if (password !== undefined) setPromptError(e.detail.message)
      } else {
        const untrusted = e instanceof BridgeCallError && e.detail.code === 'certificate_untrusted'
        dispatch({ type: 'setStatus', id: tabId, status: 'error', message: msg(e), certificateUntrusted: untrusted })
        setPromptTabId((cur) => (cur === tabId ? null : cur))
      }
      return false
    }
  }, [])

  /**
   * Executar numa aba não conectada. Se a última tentativa de conectar falhou, tenta de novo e devolve true quando dá para
   * seguir (conectou e o usuário continua na mesma aba); se falhar outra vez, o aviso da aba já mostra o motivo.
   */
  async function connectForRun(tab: Tab, verb: string) {
    if (tab.status === 'connecting') setNotice('Aguarde a aba terminar de conectar.')
    else if (!retriesOnRun(tab) || !tab.connectionId) setNotice(`Conecte a aba antes de ${verb}.`)
    else return (await connectTab(tab.id, tab.connectionId)) && latest.current.activeTab?.id === tab.id
    return false
  }

  // Conecta a aba ativa ao ser exibida. Sem senha salva, nunca tenta sozinho (a menos que outra aba já a tenha informado).
  useEffect(() => {
    if (!activeTab || activeTab.status !== 'idle' || !activeTab.connectionId) return
    const conn = connById(activeTab.connectionId)
    if (!conn) return
    if (conn.hasPassword || connectedIds.has(conn.id)) void connectTab(activeTab.id, conn.id)
    else dispatch({ type: 'setStatus', id: activeTab.id, status: 'needs-password', message: 'Esta conexão não tem senha salva.' })
  }, [activeTab, connById, connectedIds, connectTab])

  function requestConnect(tab: Tab) {
    if (!tab.connectionId) return
    const conn = connById(tab.connectionId)
    if (!conn) return
    if (conn.hasPassword || connectedIds.has(conn.id)) void connectTab(tab.id, conn.id)
    else {
      setPromptError(undefined)
      setPromptTabId(tab.id)
    }
  }

  /** Ação explícita do usuário no aviso da aba: grava TrustServerCertificate na conexão e reconecta. */
  async function trustCertificateAndReconnect(tab: Tab) {
    const conn = connById(tab.connectionId)
    if (!conn) return
    try {
      await invoke('connections.save', {
        id: conn.id, name: conn.name, color: conn.color, password: null,
        settings: { ...conn.settings, trustServerCertificate: true },
      })
      await reloadConnections()
      void connectTab(tab.id, conn.id)
    } catch (e) {
      setError(msg(e))
    }
  }

  function clearTran(tabId: string) {
    setTranCounts((m) => (m[tabId] ? { ...m, [tabId]: 0 } : m))
  }

  async function disconnectNow(tab: Tab) {
    try {
      await invoke('tabs.disconnect', { tabId: tab.id })
      clearTran(tab.id)
      dispatch({ type: 'setStatus', id: tab.id, status: 'disconnected' })
    } catch (e) {
      setError(msg(e))
    }
  }

  /** Desconectar com transação aberta desfaz tudo (o servidor faz rollback): pede confirmação. */
  function disconnectTab(tab: Tab) {
    if ((tranCounts[tab.id] ?? 0) > 0) {
      setConfirmDisconnect({
        message: `A aba “${tab.title}” tem uma transação aberta. Desconectar desfaz (rollback) as alterações não confirmadas.`,
        run: () => disconnectNow(tab),
      })
    } else void disconnectNow(tab)
  }

  // ---------- Execução ----------
  /**
   * Pede ao backend para executar. O backend decide o que rodar (seleção, statement sob o cursor ou script) e
   * aplica as travas; aqui só se envia texto, cursor e seleção. Uma aba executa um comando por vez.
   */
  async function execute(mode: RunMode, opts: RunOpts = {}) {
    const l = latest.current
    const tab = l.activeTab
    if (!tab || getResults(tab.id).running || (l.modalOpen && !opts.fromDialog)) return
    // Modo IA: Executar, Script, Ctrl+Enter e F5 geram o SQL em vez de rodar. Reexecuções internas (confirmações, "Carregar todas") passam.
    if (aiModeRef.current && !opts.fromDialog && !opts.snapshot && !opts.confirmDangerous && !opts.skipTranAdvice && !opts.noRowLimit) return void generateSql()
    if (tab.status !== 'connected' && !(await connectForRun(tab, 'executar'))) return
    setAdvice(null)
    const snap = opts.snapshot ?? snapshotOf(tab.id) ?? { text: tab.text, cursor: 0, selectionStart: 0, selectionEnd: 0 }
    const executionId = crypto.randomUUID()
    updateResults(tab.id, (s) => beginRun(s, executionId, snap.text, opts.newSubTab ?? false, opts.aiIntro ?? null))
    try {
      const r = await invoke('query.execute', {
        tabId: tab.id, executionId, ...snap, mode,
        noRowLimit: opts.noRowLimit ?? false,
        maxRows: getMaxRows(),
        confirmDangerous: opts.confirmDangerous ?? false,
        skipTranAdvice: opts.skipTranAdvice ?? l.noAdvice.has(tab.id),
      })
      updateResults(tab.id, (s) => finishRun(s, executionId, r))
      // Em caso de nova tentativa (confirmações), reenvia exatamente o mesmo texto, cursor e seleção.
      const again: RunOpts = { ...opts, snapshot: snap }
      switch (r.status) {
        case 'nothing':
        case 'refused':
          if (r.message) setNotice(r.message)
          break
        case 'needs_confirmation':
          // irreversible (MySQL/MariaDB): o backend roda direto, sem transação; a resposta seguinte já é completed/error.
          setDanger({ tabId: tab.id, mode, opts: again, blocked: r.blocked ?? [], irreversible: r.irreversible === true })
          break
        case 'advise_transaction':
          if (r.range) setAdvice({ tabId: tab.id, mode, opts: again, range: r.range })
          break
        case 'pending_decision':
          if (r.guard) setGuardDlg({ tabId: tab.id, guard: r.guard })
          break
        case 'tran_lost':
          setNotice('A transação foi encerrada durante a execução: as alterações não podem mais ser desfeitas por aqui. Confira os dados.')
          break
      }
    } catch (e) {
      updateResults(tab.id, (s) => failRun(s, executionId, msg(e)))
    }
  }

  async function resolveGuard(commit: boolean) {
    const g = guardDlg
    if (!g) return
    setGuardBusy(true)
    try {
      await invoke('query.guard.resolve', { tabId: g.tabId, guardId: g.guard.guardId, commit })
      setGuardDlg(null)
    } catch (e) {
      if (e instanceof BridgeCallError && e.detail.code === 'guard_expired') {
        setGuardDlg(null)
        setNotice(e.detail.message)
      } else setError(msg(e))
    } finally {
      setGuardBusy(false)
    }
  }

  async function tranAction(kind: 'begin' | 'commit' | 'rollback', tab: Tab): Promise<boolean> {
    setTranBusy(true)
    try {
      const r = await invoke(kind === 'begin' ? 'tran.begin' : kind === 'commit' ? 'tran.commit' : 'tran.rollback', { tabId: tab.id })
      setTranCounts((m) => ({ ...m, [tab.id]: r.tranCount }))
      return true
    } catch (e) {
      setError(msg(e))
      return false
    } finally {
      setTranBusy(false)
    }
  }

  function stop() {
    const tab = latest.current.activeTab
    if (tab && aiBusyRef.current) void invoke('ai.cancel', { tabId: tab.id }).catch((e) => setError(msg(e)))
    if (tab && getResults(tab.id).running) void invoke('query.cancel', { tabId: tab.id }).catch((e) => setError(msg(e)))
  }

  /** "Carregar todas": reexecuta o trecho que gerou o resultado, sem o limite de linhas. */
  function loadAll(set: ResultSet) {
    void execute('current', {
      noRowLimit: true,
      snapshot: { text: set.sourceText, cursor: 0, selectionStart: 0, selectionEnd: set.sourceText.length },
    })
  }

  function activateResult(key: string) {
    if (!activeTab) return
    updateResults(activeTab.id, (s) => ({ ...s, active: key }))
    // Clicar numa sub-aba de resultado destaca no editor o trecho que a gerou.
    const set = getResults(activeTab.id).sets.find((s) => s.key === key)
    // Só destaca se o editor ainda tem esse trecho (editado depois, ou consulta gerada pela IA que nunca esteve no editor, não casa).
    const doc = snapshotOf(activeTab.id)?.text
    if (set && doc?.substr(set.source.start, set.source.length) === set.sourceText) highlightRange(activeTab.id, set.source, { reveal: true })
  }

  async function explain() {
    const l = latest.current
    const tab = l.activeTab
    if (!tab || l.modalOpen) return
    if (tab.status !== 'connected') {
      setNotice('Conecte a aba antes de ver o plano.')
      return
    }
    const snap = snapshotOf(tab.id) ?? { text: tab.text, cursor: 0, selectionStart: 0, selectionEnd: 0 }
    try {
      setPlan(await invoke('plan.explain', { tabId: tab.id, ...snap }))
    } catch (e) {
      setError(msg(e))
    }
  }

  // ---------- Edição de célula ----------
  /** Primeiro o backend diz se dá e qual UPDATE faria; só depois da confirmação ele grava. */
  async function prepareCellEdit(set: ResultSet, row: number, column: number, value: string | null) {
    const tab = latest.current.activeTab
    if (!tab) return
    if (tab.status !== 'connected') {
      setNotice('Conecte a aba antes de editar.')
      return
    }
    const request: CellEditRequest = {
      tabId: tab.id, sourceText: set.sourceText, column, newValue: value,
      row: set.rows[row].map((v) => (v === null ? null : String(v))),
    }
    try {
      setCellEdit({ request, plan: await invoke('cell.prepare', request), setKey: set.key, row })
    } catch (e) {
      setError(msg(e))
    }
  }

  async function applyCellEdit() {
    const edit = cellEdit
    if (!edit) return
    setCellEdit(null)
    try {
      const r = await invoke('cell.apply', edit.request)
      updateResults(edit.request.tabId, (s) => ({
        ...s,
        sets: s.sets.map((x) => {
          if (x.key !== edit.setKey) return x
          x.rows[edit.row][edit.request.column] = r.value // as linhas são mutadas no lugar, como na chegada dos dados
          return { ...x }
        }),
      }))
      setNotice(r.pending ? 'Valor alterado dentro da transação aberta: falta o Commit na barra de status.' : 'Valor gravado.')
    } catch (e) {
      setError(msg(e))
    }
  }

  // ---------- Exportação ----------
  /** O destino é escolhido no "Salvar como" nativo (aberto pelo host); depois a exportação roda em segundo plano, com progresso. */
  async function runExport(format: 'csv' | 'xlsx', set: ResultSet, view: GridView, mode: 'loaded' | 'rerun') {
    const tab = latest.current.activeTab
    if (!tab) return
    try {
      const pick = await invoke('export.pickPath', { format, suggestedName: suggestedFileName(tab.title, set.title, format) })
      if (pick.cancelled || !pick.path) return
      const id = crypto.randomUUID()
      const name = pick.path.split(/[\\/]/).pop() ?? pick.path
      setExportJob({ id, format, name, rows: 0, status: 'running' })
      const delimiter = getCsvDelimiter()
      const done =
        mode === 'loaded'
          ? await (() => {
              const { columns, rows } = buildLoadedPayload(set, view)
              return invoke('export.loaded', { exportId: id, format, path: pick.path as string, delimiter, columns, rows })
            })()
          : await invoke('export.rerun', {
              exportId: id, tabId: tab.id, sourceText: set.sourceText, format, path: pick.path, delimiter,
              resultOrdinal: resultOrdinal(getResults(tab.id).sets, set), columnOrder: view.colOrder,
            })
      setExportJob({ id, format, name, rows: done.rows, status: 'done', path: done.path, elapsedMs: done.elapsedMs })
    } catch (e) {
      if (e instanceof BridgeCallError && e.detail.code === 'cancelled') {
        setExportJob(null)
        setNotice('Exportação cancelada. Nenhum arquivo foi gravado.')
      } else setExportJob((j) => ({ id: j?.id ?? '', format, name: j?.name ?? '', rows: 0, status: 'error', message: msg(e) }))
    }
  }

  function requestExport(format: 'csv' | 'xlsx', set: ResultSet, view: GridView) {
    if (set.truncated) setExportChoice({ format, set, view })
    else void runExport(format, set, view, 'loaded')
  }

  function cancelExport() {
    if (exportJob?.status === 'running') void invoke('export.cancel', { exportId: exportJob.id }).catch((e) => setError(msg(e)))
  }

  // ---------- Abas ----------
  function addTab(conn: ConnectionInfo | null, extra: { text?: string; title?: string; filePath?: string | null } = {}) {
    const id = crypto.randomUUID()
    dispatch({ type: 'add', id, connectionId: conn?.id ?? null, ...extra })
    if (conn && !conn.hasPassword && !connectedIds.has(conn.id)) {
      // O usuário pediu esta aba agora: pede a senha na hora.
      dispatch({ type: 'setStatus', id, status: 'needs-password', message: 'Esta conexão não tem senha salva.' })
      setPromptError(undefined)
      setPromptTabId(id)
    }
  }

  function newTab() {
    const current = activeConn ?? connById(selectedId)
    if (current) addTab(current)
    else if (connections.length === 1) addTab(connections[0])
    else setPicker({ purpose: 'new-tab', title: 'Nova aba — escolha a conexão' })
  }

  function closeNow(tab: Tab) {
    dispatch({ type: 'close', id: tab.id })
    clearResults(tab.id)
    clearTran(tab.id)
    setAdvice((a) => (a?.tabId === tab.id ? null : a))
    void invoke('tabs.disconnect', { tabId: tab.id }).catch((e) => setError(msg(e)))
    monaco.editor.getModel(monaco.Uri.parse(modelPath(tab.id)))?.dispose()
  }

  function closeAfterTran(tab: Tab) {
    if (isDirty(tab)) setClosing(tab)
    else closeNow(tab)
  }

  function requestClose(tab: Tab) {
    // Fechar uma aba com transação aberta pede a decisão (Commit / Rollback / Cancelar) antes de qualquer outra pergunta.
    if ((tranCounts[tab.id] ?? 0) > 0) setClosingTran(tab)
    else closeAfterTran(tab)
  }

  async function saveTab(tab: Tab, saveAs = false): Promise<boolean> {
    try {
      const name = tab.title.toLowerCase().endsWith('.sql') ? tab.title : `${tab.title}.sql`
      const r = await invoke('files.save', { path: tab.filePath, suggestedName: name, content: tab.text, saveAs })
      if (r.cancelled) return false
      dispatch({ type: 'saved', id: tab.id, filePath: r.path ?? '', title: r.name ?? tab.title })
      return true
    } catch (e) {
      setError(msg(e))
      return false
    }
  }

  async function openFile() {
    try {
      const r = await invoke('files.open', {})
      if (r.cancelled) return
      const file = { path: r.path ?? '', name: r.name ?? 'script.sql', content: r.content ?? '' }
      if (connections.length === 0) {
        setError('Crie uma conexão antes de abrir um arquivo .sql.')
        return
      }
      setPicker({ purpose: 'open-file', title: `Abrir “${file.name}” — escolha a conexão`, file })
    } catch (e) {
      setError(msg(e))
    }
  }

  function onPick(c: ConnectionInfo) {
    const p = picker
    setPicker(null)
    if (!p) return
    if (p.purpose === 'new-tab') addTab(c)
    else if (p.purpose === 'open-file' && p.file) addTab(c, { text: p.file.content, title: p.file.name, filePath: p.file.path })
    else if (p.purpose === 'assign' && p.tabId) {
      dispatch({ type: 'setConnection', id: p.tabId, connectionId: c.id })
    }
  }

  // ---------- Conexões (painel lateral) ----------
  async function duplicate(c: ConnectionInfo) {
    try {
      const copy = await invoke('connections.duplicate', { id: c.id })
      await reloadConnections()
      setSelectedId(copy.id)
    } catch (e) {
      setError(msg(e))
    }
  }

  async function disconnectConnectionNow(c: ConnectionInfo) {
    try {
      await invoke('connections.disconnect', { id: c.id })
      tabs
        .filter((t) => t.connectionId === c.id && t.status === 'connected')
        .forEach((t) => {
          clearTran(t.id)
          dispatch({ type: 'setStatus', id: t.id, status: 'disconnected' })
        })
    } catch (e) {
      setError(msg(e))
    }
  }

  function disconnectConnection(c: ConnectionInfo) {
    const open = tabs.filter((t) => t.connectionId === c.id && (tranCounts[t.id] ?? 0) > 0)
    if (open.length > 0) {
      setConfirmDisconnect({
        message: `${open.length === 1 ? 'Uma aba desta conexão tem' : `${open.length} abas desta conexão têm`} transação aberta. Desconectar desfaz (rollback) as alterações não confirmadas.`,
        run: () => disconnectConnectionNow(c),
      })
    } else void disconnectConnectionNow(c)
  }

  async function confirmDelete() {
    if (!deleting) return
    try {
      await invoke('connections.disconnect', { id: deleting.id })
      await invoke('connections.delete', { id: deleting.id })
      dispatch({ type: 'detachConnection', connectionId: deleting.id })
      if (selectedId === deleting.id) setSelectedId(null)
      setDeleting(null)
      await reloadConnections()
    } catch (e) {
      setDeleting(null)
      setError(msg(e))
    }
  }

  // ---------- Atalhos globais (fase de captura: antes do Monaco) ----------
  const modalOpen = !!(danger || guardDlg || closingTran || appClose || confirmDisconnect || mapOpen || cellEdit || plan)
  const aiModeRef = useRef(aiMode)
  aiModeRef.current = aiMode
  const aiBusyRef = useRef(false)
  const latest = useRef({ newTab, requestClose, saveTab, openFile, activeTab, execute, stop, modalOpen, noAdvice, formatActive, explain })
  latest.current = { newTab, requestClose, saveTab, openFile, activeTab, execute, stop, modalOpen, noAdvice, formatActive, explain }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = latest.current
      const run = (fn: () => void) => {
        e.preventDefault()
        e.stopPropagation()
        fn()
      }
      // Execução (como no DBeaver): F5 roda o script; Esc cancela só se houver execução em andamento.
      if (e.key === 'F5' && !e.ctrlKey && !e.altKey) return run(() => void l.execute('script'))
      if (e.shiftKey && e.altKey && !e.ctrlKey && e.code === 'KeyF') return run(l.formatActive)
      if (e.key === 'Escape' && l.activeTab && (getResults(l.activeTab.id).running || aiBusyRef.current)) return run(l.stop)
      // Troca de aba como no VS Code: Alt+1..Alt+9 vai para a aba nessa posição e Alt+0 para a última.
      // Usa `e.code` (tecla física) para funcionar em qualquer layout; AltGr chega com ctrlKey e fica de fora.
      // Com um diálogo de confirmação aberto não troca, para a decisão não ficar escondida atrás de outra aba.
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && /^Digit\d$/.test(e.code)) {
        const n = Number(e.code.slice(5))
        return run(() => !l.modalOpen && dispatch({ type: 'activateIndex', index: n === 0 ? -1 : n - 1 }))
      }
      // Alt+Seta esquerda/direita: aba vizinha (reaproveita o `cycle` do Ctrl+Tab, que dá a volta nas pontas).
      // Também impede o Alt+Seta de virar "voltar/avançar" do navegador embutido.
      if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const direction = e.key === 'ArrowRight' ? 1 : -1
        return run(() => !l.modalOpen && dispatch({ type: 'cycle', direction }))
      }

      if (!e.ctrlKey || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'enter') return run(() => void l.execute('current'))
      if (k === 'e' && e.shiftKey) return run(() => void l.explain())
      if (e.key === '\\' || e.code === 'Backslash' || e.code === 'IntlBackslash') return run(() => void l.execute('current', { newSubTab: true }))
      if (k === 't') run(l.newTab)
      else if (k === 'w') run(() => l.activeTab && l.requestClose(l.activeTab))
      else if (k === 'tab') run(() => dispatch({ type: 'cycle', direction: e.shiftKey ? -1 : 1 }))
      else if (k === 's') run(() => l.activeTab && void l.saveTab(l.activeTab, e.shiftKey))
      else if (k === 'o') run(() => void l.openFile())
      else if (k === 'b') run(() => setSidebarOpen((o) => !o))
      else if (k === 'k') run(() => (l.modalOpen ? setMapOpen(false) : setMapOpen(true)))
      else if (k === ',') run(() => setSettingsOpen(true))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // ---------- Divisores redimensionáveis ----------
  function drag(onMove: (ev: MouseEvent) => void, onEnd: () => void) {
    const move = (ev: MouseEvent) => onMove(ev)
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.style.cursor = ''
      onEnd()
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  function startSidebarResize(e: React.MouseEvent) {
    e.preventDefault()
    document.body.style.cursor = 'col-resize'
    let w = sidebarWidth
    drag(
      (ev) => setSidebarWidth((w = Math.min(420, Math.max(180, ev.clientX)))),
      () => storeNumber('sidebarWidth', w),
    )
  }

  function startResultsResize(e: React.MouseEvent) {
    e.preventDefault()
    document.body.style.cursor = 'row-resize'
    const bottom = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect().bottom
    let h = resultsHeight
    drag(
      (ev) => setResultsHeight((h = Math.min(window.innerHeight - 320, Math.max(100, bottom - ev.clientY)))),
      () => storeNumber('resultsHeight', h),
    )
  }

  const activeMeta = useMeta(activeConn?.id)

  // O mapa mostra o banco da aba ativa; sem aba com conexão, o da conexão selecionada no painel.
  const mapConn = activeConn ?? connById(selectedId)
  const mapMeta = useMeta(mapConn?.id)
  useEffect(() => {
    if (mapOpen && mapConn) void ensureMetadata(mapConn.id)
    // ensureMetadata é recriada a cada render; só abrir o mapa ou trocar de conexão dispara a carga.
  }, [mapOpen, mapConn?.id])

  // A luz do ambiente: cor da conexão e o que está acontecendo com a consulta da aba.
  const light = activeConn?.color ?? '#6C7BFF'
  const mood: Mood = results.running || aiBusyTab === activeId && activeId !== null
    ? 'running'
    : results.lastRun?.status === 'error' ? 'error' : results.lastRun?.status === 'completed' ? 'success' : 'idle'
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', light)
  }, [light])
  const tranTabs = useMemo(
    () => new Set(tabs.filter((t) => (tranCounts[t.id] ?? 0) > 0).map((t) => t.id)),
    [tabs, tranCounts],
  )
  const promptTab = tabs.find((t) => t.id === promptTabId) ?? null
  const promptConn = connById(promptTab?.connectionId ?? null)

  return (
    <div className="flex h-full flex-col text-fg">
      <LivingBackground color={light} mood={mood} />
      <TitleBar onToggleSidebar={() => setSidebarOpen((o) => !o)} onOpenSettings={() => setSettingsOpen(true)} onOpenMap={() => setMapOpen(true)} />
      <div className="flex min-h-0 flex-1 px-2 pb-2">
        {sidebarOpen && (
          <>
            <Sidebar
              connections={connections}
              selectedId={selectedId}
              connectedIds={connectedIds}
              width={sidebarWidth}
              onSelect={setSelectedId}
              onNew={() => setEditing({ connection: null })}
              onNewQuery={addTab}
              onEdit={(c) => setEditing({ connection: c })}
              onDuplicate={(c) => void duplicate(c)}
              onDisconnect={(c) => void disconnectConnection(c)}
              onDelete={setDeleting}
              onExpand={(c) => void ensureMetadata(c.id)}
              onRefreshMetadata={(c) => void ensureMetadata(c.id, true)}
              onOpenObject={openObject}
            />
            <div role="separator" aria-orientation="vertical" className="w-2 shrink-0 cursor-col-resize rounded-full hover:bg-hover" onMouseDown={startSidebarResize} />
          </>
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          <TabBar
            tabs={tabs}
            activeId={activeId}
            connections={connections}
            onActivate={(id) => dispatch({ type: 'activate', id })}
            onClose={(id) => {
              const t = tabs.find((x) => x.id === id)
              if (t) requestClose(t)
            }}
            onRename={(id, title) => dispatch({ type: 'rename', id, title })}
            onMove={(id, toIndex) => dispatch({ type: 'move', id, toIndex })}
            onNew={newTab}
            tranTabs={tranTabs}
          />

          {errorBanner && (
            <p role="alert" className="dialog-in my-1 flex items-center justify-between rounded-xl bg-red-200 px-4 py-2 text-sm text-red-950">
              {errorBanner.text}
              <button className="icon ml-4" aria-label="Dispensar aviso" onClick={() => setError(null)}>&#xE8BB;</button>
            </p>
          )}

          {notice && (
            <p role="status" className="dialog-in my-1 flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-2 text-sm">
              {notice}
              <button className="icon ml-4" aria-label="Dispensar aviso" onClick={() => setNotice(null)}>&#xE8BB;</button>
            </p>
          )}

          {activeTab ? (
            <>
              {(activeTab.status === 'error' || activeTab.status === 'no-connection') && activeTab.statusMessage && (
                <div role="alert" className="my-1 flex items-center gap-4 rounded-xl border border-line bg-surface px-4 py-2 text-sm">
                  <p title={activeTab.statusMessage} className="min-w-0 flex-1 truncate">{activeTab.statusMessage}</p>
                  {retriesOnRun(activeTab) && (
                    <button className="shrink-0 font-medium underline" onClick={() => requestConnect(activeTab)}>Tentar de novo</button>
                  )}
                  {activeTab.certificateUntrusted && (
                    <label className="flex shrink-0 cursor-pointer items-center gap-2 font-medium">
                      <input type="checkbox" checked={false} onChange={() => void trustCertificateAndReconnect(activeTab)} />
                      Confiar no certificado deste servidor e reconectar
                    </label>
                  )}
                </div>
              )}
              <div className="mt-1 flex min-h-0 flex-1 flex-col">
                <div className="island flex min-h-0 flex-1 flex-col overflow-hidden">
                {advice && advice.tabId === activeTab.id && (
                  <TranAdviceBar
                    onWrap={() => {
                      wrapInTransaction(advice.tabId, advice.range, providerOfTab(advice.tabId))
                      setAdvice(null)
                    }}
                    onRunAnyway={() => void execute(advice.mode, { ...advice.opts, skipTranAdvice: true })}
                    onNeverAsk={() => {
                      setNoAdvice((cur) => new Set(cur).add(advice.tabId))
                      void execute(advice.mode, { ...advice.opts, skipTranAdvice: true })
                    }}
                  />
                )}
                <div className="min-h-0 flex-1">
                  <EditorPane
                    tabId={activeTab.id}
                    initialText={activeTab.text}
                    onChange={(text) => {
                      dispatch({ type: 'setText', id: activeTab.id, text })
                      // O texto mudou: a recomendação (que guarda o trecho antigo) deixa de valer.
                      setAdvice((a) => (a?.tabId === activeTab.id ? null : a))
                    }}
                  />
                </div>
              <Toolbar
                tab={activeTab}
                color={activeColor}
                onSave={() => void saveTab(activeTab)}
                onOpen={() => void openFile()}
                onConnect={() => requestConnect(activeTab)}
                onDisconnect={() => void disconnectTab(activeTab)}
                onPickConnection={() => setPicker({ purpose: 'assign', title: 'Escolha a conexão desta aba', tabId: activeTab.id })}
                running={results.running}
                onRun={() => void execute('current')}
                onRunScript={() => void execute('script')}
                onStop={stop}
                tranCount={tranCounts[activeTab.id] ?? 0}
                onBeginTran={() => void tranAction('begin', activeTab)}
                autoAlias={autoAlias}
                onToggleAlias={toggleAutoAlias}
                metaLoading={activeMeta.loading}
                onFormat={formatActive}
                  onExplain={() => void explain()}
                aiMode={aiMode}
                aiBusy={aiBusyTab === activeTab.id}
                onToggleAi={toggleAi}
                onRefreshMetadata={() => activeTab.connectionId && void ensureMetadata(activeTab.connectionId, true)}
              />
                </div>
                <div role="separator" aria-orientation="horizontal" className="h-2 shrink-0 cursor-row-resize rounded-full hover:bg-hover" onMouseDown={startResultsResize} />
                <div style={{ height: resultsHeight }} className="shrink-0">
                  <ResultsPanel
                    results={results}
                    color={activeColor}
                    onActivate={activateResult}
                    onJumpToLine={(line) => revealLine(activeTab.id, line)}
                    onLoadAll={loadAll}
                    canLoadAll={activeTab.status === 'connected' && !results.running}
                    onExport={requestExport}
                    exportBusy={exportJob?.status === 'running'}
                    onStop={stop}
                    onEditCell={(set, row, column, value) => void prepareCellEdit(set, row, column, value)}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted">
              <p>Nenhuma aba aberta.</p>
              <p className="text-sm">Dê um duplo clique numa conexão ou use Ctrl+T para abrir uma query.</p>
            </div>
          )}
        </main>
      </div>
      <StatusBar
        tab={activeTab}
        connection={activeConn}
        results={results}
        openTranTabs={tranTabs.size}
        activeTran={!!activeTab && tranTabs.has(activeTab.id)}
        tranBusy={tranBusy || results.running}
        onCommit={() => activeTab && void tranAction('commit', activeTab)}
        onRollback={() => activeTab && void tranAction('rollback', activeTab)}
      />

      {plan && <PlanView plan={plan} onClose={() => setPlan(null)} />}
      {cellEdit && (
        <ConfirmDialog title="Gravar no banco" confirmLabel={cellEdit.plan.inTransaction ? 'Alterar na transação' : 'Gravar'} danger onConfirm={() => void applyCellEdit()} onCancel={() => setCellEdit(null)}>
          <p>
            <strong className="text-fg">{cellEdit.plan.table}.{cellEdit.plan.column}</strong> de 1 linha:{' '}
            <span className="font-mono">{cellEdit.plan.oldValue ?? 'NULL'}</span> passa a <span className="font-mono text-fg">{cellEdit.plan.newValue ?? 'NULL'}</span>
          </p>
          <pre className="thin-scroll my-3 max-h-48 select-text overflow-auto rounded-lg border border-line bg-input p-3 font-mono text-[12px] text-fg">{cellEdit.plan.preview}</pre>
          <p>{cellEdit.plan.inTransaction ? 'A aba tem uma transação aberta: a alteração só vale depois do Commit.' : 'A alteração é confirmada na hora, sem desfazer.'}</p>
        </ConfirmDialog>
      )}
      {mapOpen && (
        <SchemaMap
          connectionName={mapConn?.name ?? null}
          meta={mapMeta}
          color={light}
          onClose={() => setMapOpen(false)}
          onOpen={(o) => {
            setMapOpen(false)
            if (mapConn) openObject(mapConn, o)
          }}
        />
      )}
      {editing && (
        <ConnectionDialog
          connection={editing.connection}
          defaultColor={nextDefaultColor(connections)}
          onClose={() => setEditing(null)}
          onSaved={async (c) => {
            setEditing(null)
            await reloadConnections()
            setSelectedId(c.id)
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog title="Excluir conexão" confirmLabel="Excluir" danger onConfirm={() => void confirmDelete()} onCancel={() => setDeleting(null)}>
          Excluir a conexão <strong className="text-fg">{deleting.name}</strong>? A senha salva também será removida. As abas dela continuam abertas, sem conexão.
        </ConfirmDialog>
      )}
      {exportChoice && (
        <ExportChoiceDialog
          loaded={exportChoice.set.rowCount}
          hasSort={exportChoice.view.sort.length > 0}
          canRerun={!!activeTab && activeTab.status === 'connected' && !results.running}
          onCancel={() => setExportChoice(null)}
          onLoaded={() => {
            const c = exportChoice
            setExportChoice(null)
            void runExport(c.format, c.set, c.view, 'loaded')
          }}
          onRerun={() => {
            const c = exportChoice
            setExportChoice(null)
            void runExport(c.format, c.set, c.view, 'rerun')
          }}
        />
      )}
      {exportJob && (
        <ExportToast
          job={exportJob}
          onCancel={cancelExport}
          onDismiss={() => setExportJob(null)}
          onOpenFile={() => exportJob.path && void invoke('export.openFile', { path: exportJob.path }).catch((e) => setError(msg(e)))}
          onShowFolder={() => exportJob.path && void invoke('export.showInFolder', { path: exportJob.path }).catch((e) => setError(msg(e)))}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          settings={loadSettings()}
          onCancel={() => setSettingsOpen(false)}
          onSave={(s: AppSettings) => {
            const saved = saveSettings(s)
            setAutoAliasState(saved.autoAlias)
            setAiMode(saved.aiEnabled)
            setSettingsOpen(false)
            setNotice('Configurações salvas.')
          }}
        />
      )}
      {danger && (
        <DangerDialog
          blocked={danger.blocked}
          irreversible={danger.irreversible}
          onCancel={() => setDanger(null)}
          onContinue={() => {
            const d = danger
            setDanger(null)
            void execute(d.mode, { ...d.opts, confirmDangerous: true, fromDialog: true })
          }}
        />
      )}
      {guardDlg && (
        <GuardDialog
          guard={guardDlg.guard}
          busy={guardBusy}
          onCommit={() => void resolveGuard(true)}
          onRollback={() => void resolveGuard(false)}
        />
      )}
      {closingTran && (
        <TranCloseDialog
          title={closingTran.title}
          busy={tranBusy}
          onCancel={() => setClosingTran(null)}
          onCommit={async () => {
            const t = closingTran
            if (await tranAction('commit', t)) {
              setClosingTran(null)
              closeAfterTran(t)
            }
          }}
          onRollback={async () => {
            const t = closingTran
            if (await tranAction('rollback', t)) {
              setClosingTran(null)
              closeAfterTran(t)
            }
          }}
        />
      )}
      {confirmDisconnect && (
        <ConfirmDialog
          title="Desconectar"
          confirmLabel="Desconectar e desfazer"
          danger
          onCancel={() => setConfirmDisconnect(null)}
          onConfirm={() => {
            const c = confirmDisconnect
            setConfirmDisconnect(null)
            void c.run()
          }}
        >
          {confirmDisconnect.message}
        </ConfirmDialog>
      )}
      {appClose && (
        <AppCloseDialog
          tabs={appClose.map((t) => ({ ...t, title: tabs.find((x) => x.id === t.tabId)?.title ?? 'Aba' }))}
          onCancel={() => setAppClose(null)}
          onDecide={async (tabId, commit) => {
            const r = await invoke(commit ? 'tran.commit' : 'tran.rollback', { tabId })
            setTranCounts((m) => ({ ...m, [tabId]: r.tranCount }))
          }}
          onDone={() => void invoke('window.forceClose', {})}
        />
      )}
      {closing && (
        <UnsavedDialog
          title={closing.title}
          onCancel={() => setClosing(null)}
          onDiscard={() => {
            closeNow(closing)
            setClosing(null)
          }}
          onSave={async () => {
            const tab = closing
            setClosing(null)
            if (await saveTab(tab)) closeNow(tab)
          }}
        />
      )}
      {picker && (
        <ConnectionPicker
          connections={connections}
          title={picker.title}
          initialId={activeConn?.id ?? selectedId}
          onPick={onPick}
          onCancel={() => setPicker(null)}
        />
      )}
      {promptTab && promptConn && (
        <PasswordPrompt
          connectionName={promptConn.name}
          error={promptError}
          onCancel={() => setPromptTabId(null)}
          onSubmit={(pwd) => {
            setPromptError(undefined)
            void connectTab(promptTab.id, promptConn.id, pwd)
          }}
        />
      )}
    </div>
  )
}
