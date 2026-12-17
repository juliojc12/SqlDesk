// Monaco empacotado localmente (nada de CDN: o app precisa funcionar offline).
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main'
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution'
import { language as sqlLanguage } from 'monaco-editor/esm/vs/basic-languages/sql/sql'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

// O Monaco classifica AND, OR, JOIN, IN, LIKE... como "operator", o mesmo token de = e +,
// e por isso essas palavras ficavam sem cor. Aqui elas viram "keyword" (a busca já ignora
// maiúsculas/minúsculas) e só os símbolos continuam como operador.
type Rule = unknown[] | { include: string }
const root = sqlLanguage.tokenizer.root as Rule[]
const sqlTokens = {
  ...sqlLanguage,
  tokenizer: {
    ...sqlLanguage.tokenizer,
    root: root.map((rule) => {
      if (!Array.isArray(rule)) return rule
      const action = rule[1] as { cases?: Record<string, string> } | string
      if (typeof action === 'object' && action.cases?.['@operators']) {
        return [rule[0], { cases: { ...action.cases, '@operators': 'keyword' } }]
      }
      if (action === 'operator') return [rule[0], 'operator.symbol']
      return rule
    }),
  },
}
monaco.languages.setMonarchTokensProvider('sql', sqlTokens as never)

// Fundo transparente: o editor assenta direto sobre a ilha de vidro e a luz da conexão passa por trás do texto.
monaco.editor.defineTheme('sqldesk-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword.sql', foreground: '8FA2FF', fontStyle: 'bold' },
    { token: 'operator.symbol.sql', foreground: 'C9CEF5' },
    { token: 'string.sql', foreground: 'FFB38A' },
    { token: 'number.sql', foreground: '6FF0C8' },
    { token: 'comment.sql', foreground: '6C74A8', fontStyle: 'italic' },
    { token: 'comment.quote.sql', foreground: '6C74A8', fontStyle: 'italic' },
    { token: 'predefined.sql', foreground: 'FF9BE0' },
  ],
  colors: {
    'editor.background': '#00000000',
    'editor.lineHighlightBackground': '#A5B0FF12',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#565D8C',
    'editorLineNumber.activeForeground': '#ECEEFF',
    'editorGutter.background': '#00000000',
    'editor.selectionBackground': '#5B6BE066',
    'editorCursor.foreground': '#FFFFFF',
    // Opaco: sem isso o cabeçalho fixo herda o fundo transparente e as linhas rolam por baixo dele, misturando os textos.
    'editorStickyScroll.background': '#171A38',
    'editorWidget.background': '#171A38',
    'editorSuggestWidget.background': '#171A38',
    'editorSuggestWidget.border': '#3B4080',
    'editorSuggestWidget.selectedBackground': '#2E3575',
  },
})

export { monaco }
