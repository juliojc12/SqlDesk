import Editor from '@monaco-editor/react'
import '../monacoSetup'

export const modelPath = (tabId: string) => `inmemory://sqldesk/${tabId}.sql`

interface Props {
  tabId: string
  initialText: string
  onChange: (text: string) => void
}

/**
 * Uma única instância do Monaco; cada aba tem o seu modelo (mantém desfazer e posição do cursor ao alternar).
 * O texto é a verdade do modelo; o React só o acompanha via onChange.
 */
export function EditorPane({ tabId, initialText, onChange }: Props) {
  return (
    <Editor
      height="100%"
      path={modelPath(tabId)}
      defaultLanguage="sql"
      defaultValue={initialText}
      theme="sqldesk-dark"
      keepCurrentModel
      onChange={(v) => onChange(v ?? '')}
      loading={<div className="p-4 text-sm text-muted">Carregando editor…</div>}
      options={{
        fontFamily: '"Fira Code", "Cascadia Code", Consolas, monospace',
        fontSize: 13,
        lineHeight: 24,
        fontLigatures: true,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        padding: { top: 12, bottom: 12 },
        renderLineHighlight: 'line',
        tabSize: 4,
        insertSpaces: true,
        wordWrap: 'off',
        smoothScrolling: true,
        contextmenu: false,
        // A ilha do editor tem overflow hidden: sem isso a lista de sugestões é cortada na borda dela.
        fixedOverflowWidgets: true,
        overviewRulerLanes: 0,
        scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      }}
    />
  )
}
