import { useEffect, useMemo, useRef, useState } from 'react'
import type { Cell, ColumnInfo } from '../contracts'
import type { GridView } from '../exporter'
import { toTsvSelection } from '../gridCopy'
import {
  dragTo, emptySelection, hasSelection, isColumnSelected, isSelected, moveFocus, pressCell, pressColumn, pressRow, selectAll, selectedCount,
  type Mods, type Selection,
} from '../gridSelection'
import { nextSort, sortedOrder, type SortKey } from '../gridSort'
import type { ResultSet } from '../results'

const ROW_H = 30
const HEADER_H = 34
const ROWNUM_W = 56
const OVERSCAN = 6
const MIN_COL_W = 48

interface Props {
  set: ResultSet
  color: string
  copyWithHeader: boolean
  onCopyWithHeaderChange: (v: boolean) => void
  onLoadAll: () => void
  canLoadAll: boolean
  /** Pede para gravar um valor novo (null = NULL) na linha `row` de `rows` e na coluna `column` do resultado. */
  onEditCell?: (row: number, column: number, value: string | null) => void
  /** Informa a ordem de colunas e a ordenação atuais (a exportação os respeita). */
  onViewChange?: (view: GridView) => void
}

function initialWidth(col: ColumnInfo, sample: readonly Cell[][], index: number): number {
  let chars = col.name.length + 3
  for (let i = 0; i < Math.min(sample.length, 100); i++) {
    const v = sample[i][index]
    if (v !== null) chars = Math.max(chars, String(v).length)
  }
  return Math.min(360, Math.max(80, Math.round(chars * 8.5 + 28)))
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Sem permissão da API assíncrona: cai para o comando antigo, que funciona dentro de um gesto do usuário.
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
}

function Value({ value, kind }: { value: Cell; kind: ColumnInfo['kind'] }) {
  if (value === null) return <span className="rounded bg-hover px-1.5 text-[12px] italic text-muted">NULL</span>
  if (kind === 'bool') return <>{value ? 'true' : 'false'}</>
  return <>{String(value)}</>
}

/** Campo de edição sobre a célula. Enter confirma; Esc ou clicar fora desiste (`undefined`). */
function CellEditor({ initial, label, onDone }: { initial: string; label: string; onDone: (value: string | null | undefined) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.select()
  }, [])
  const finish = (value: string | null | undefined) => {
    if (done.current) return
    done.current = true
    onDone(value)
  }
  return (
    <span className="flex h-full items-center gap-1" onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <input
        ref={ref}
        defaultValue={initial}
        aria-label={`Novo valor de ${label}`}
        className="h-6 min-w-0 flex-1 rounded border border-[var(--accent)] bg-surface px-1 text-fg"
        onBlur={() => finish(undefined)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter' && !e.ctrlKey) finish(e.currentTarget.value)
          if (e.key === 'Escape') finish(undefined)
        }}
      />
      <button type="button" title="Gravar NULL" className="h-6 shrink-0 rounded border border-line px-1 text-[10px] text-muted hover:text-fg" onMouseDown={(e) => e.preventDefault()} onClick={() => finish(null)}>
        NULL
      </button>
    </span>
  )
}

/**
 * Grade virtualizada: só as linhas visíveis existem no DOM. Ordenação, redimensionamento, reordenação de colunas
 * e seleção/cópia vivem aqui, no cliente, sem reexecutar a query.
 */
export function DataGrid({ set, color, copyWithHeader, onCopyWithHeaderChange, onLoadAll, canLoadAll, onViewChange, onEditCell }: Props) {
  const { columns, rows } = set
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(300)
  const [sort, setSort] = useState<SortKey[]>([])
  const [colOrder, setColOrder] = useState<number[]>(() => columns.map((_, i) => i))
  const [widths, setWidths] = useState<number[]>(() => columns.map((c, i) => initialWidth(c, rows, i)))
  const [sel, setSel] = useState<Selection>(emptySelection)
  /** Célula em edição: linha visível `r` e posição `p` da coluna. */
  const [editing, setEditing] = useState<{ r: number; p: number } | null>(null)
  const autosized = useRef(rows.length > 0)
  // Cascata de entrada só na primeira exibição: a virtualização remonta linhas a cada rolagem.
  const [entering, setEntering] = useState(true)
  const hasRows = rows.length > 0
  useEffect(() => {
    if (!hasRows) return
    const h = window.setTimeout(() => setEntering(false), 800)
    return () => window.clearTimeout(h)
  }, [hasRows])
  const dragging = useRef(false)
  const dragFrom = useRef<number | null>(null)

  // Ajusta a largura inicial das colunas quando chegam as primeiras linhas.
  useEffect(() => {
    if (autosized.current || rows.length === 0) return
    autosized.current = true
    setWidths(columns.map((c, i) => initialWidth(c, rows, i)))
  }, [rows, rows.length, columns])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight))
    ro.observe(el)
    setViewH(el.clientHeight)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const up = () => (dragging.current = false)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  useEffect(() => {
    onViewChange?.({ colOrder, sort })
  }, [colOrder, sort, onViewChange])

  const kinds = useMemo(() => columns.map((c) => c.kind), [columns])
  const total = Math.min(set.rowCount, rows.length)
  // `rows` é mutado no lugar: o tamanho (total) é o que diz quando recalcular.
  const order = useMemo(() => sortedOrder(rows, kinds, sort, total), [rows, total, kinds, sort])
  const totalW = ROWNUM_W + colOrder.reduce((sum, c) => sum + widths[c], 0)

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN)
  const last = Math.min(total - 1, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN)

  function copy(withHeader: boolean) {
    if (!hasSelection(sel)) return
    void copyText(toTsvSelection(rows, columns.map((c) => c.name), (r) => order[r], colOrder, sel, total, withHeader))
  }

  /** Ctrl (ou Cmd) soma/tira; Shift estende. */
  const modsOf = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): Mods => ({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })

  const scrollIntoView = (r: number) => {
    const el = scroller.current
    if (!el) return
    const top = r * ROW_H
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + el.clientHeight - HEADER_H) el.scrollTop = top + ROW_H - el.clientHeight + HEADER_H
  }

  /** Clique no título: seleciona todas as linhas da coluna (Shift estende; Ctrl soma ou tira outra coluna). */
  function selectColumn(position: number, mods: Mods) {
    if (total === 0) return
    setSel((cur) => pressColumn(cur, position, total, mods))
    scroller.current?.focus()
  }

  function startEdit(r: number, p: number) {
    if (onEditCell) setEditing({ r, p })
  }

  function finishEdit(value: string | null | undefined) {
    const cell = editing
    setEditing(null)
    scroller.current?.focus()
    if (!cell || value === undefined) return
    const c = colOrder[cell.p]
    const current = rows[order[cell.r]][c]
    if (value === (current === null ? null : String(current))) return
    onEditCell?.(order[cell.r], c, value)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const key = e.key.toLowerCase()
    if (key === 'f2' && sel.focus) {
      e.preventDefault()
      startEdit(sel.focus.r, sel.focus.c)
    } else if (e.ctrlKey && key === 'c') {
      e.preventDefault()
      copy(e.shiftKey ? true : copyWithHeader)
    } else if (e.ctrlKey && key === 'a') {
      e.preventDefault()
      setSel(selectAll(total, columns.length))
    } else if (key.startsWith('arrow') && sel.focus) {
      e.preventDefault()
      const dr = key === 'arrowdown' ? 1 : key === 'arrowup' ? -1 : 0
      const dc = key === 'arrowright' ? 1 : key === 'arrowleft' ? -1 : 0
      const next = moveFocus(sel, dr, dc, e.shiftKey, total, columns.length)
      setSel(next)
      if (next.focus) scrollIntoView(next.focus.r)
    }
  }

  function onCellDown(e: React.MouseEvent, r: number, c: number) {
    if (e.button !== 0) return
    const result = pressCell(sel, { r, c }, modsOf(e))
    dragging.current = result.dragging
    setSel(result.sel)
  }

  function onRowNumberDown(e: React.MouseEvent, r: number) {
    if (e.button !== 0) return
    setSel((cur) => pressRow(cur, r, columns.length - 1, modsOf(e)))
  }

  function startResize(e: React.MouseEvent, col: number) {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startW = widths[col]
    const move = (ev: MouseEvent) => setWidths((w) => w.map((x, i) => (i === col ? Math.max(MIN_COL_W, startW + ev.clientX - startX) : x)))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  function moveColumn(from: number, to: number) {
    if (from === to) return
    setColOrder((o) => {
      const next = o.slice()
      const [c] = next.splice(from, 1)
      next.splice(to, 0, c)
      return next
    })
    setSel(emptySelection)
  }

  const selectedCountValue = useMemo(() => selectedCount(sel), [sel])
  const selBg = `color-mix(in srgb, ${color} 28%, transparent)`
  const visible: number[] = []
  for (let i = first; i <= last; i++) visible.push(i)

  return (
    <div className={`flex h-full min-h-0 flex-col font-mono ${entering ? 'rows-in' : ''}`}>
      <div
        ref={scroller}
        tabIndex={0}
        role="grid"
        aria-label={set.title}
        aria-rowcount={total}
        aria-colcount={columns.length}
        className="thin-scroll relative min-h-0 flex-1 select-none overflow-auto bg-[var(--grid-bg)] outline-none"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={onKeyDown}
      >
        <div style={{ width: totalW, height: HEADER_H + total * ROW_H }} className="relative">
          <div role="row" style={{ height: HEADER_H, width: totalW }} className="sticky top-0 z-10 flex border-b border-[var(--grid-line)] bg-[#1d2147] text-[13px] font-semibold">
            <div style={{ width: ROWNUM_W }} className="shrink-0 border-r border-line" />
            {colOrder.map((c, p) => {
              const key = sort.findIndex((k) => k.col === c)
              const colSelected = isColumnSelected(sel, p, total)
              return (
                <div
                  key={c}
                  role="columnheader"
                  aria-sort={key < 0 ? 'none' : sort[key].dir === 'asc' ? 'ascending' : 'descending'}
                  draggable
                  title={`${columns[c].name} (${columns[c].typeName}) — clique para selecionar a coluna (Ctrl soma, Shift estende)`}
                  aria-selected={colSelected}
                  className={`relative flex shrink-0 cursor-pointer items-center gap-1 border-r border-line pl-2 pr-1 hover:bg-hover ${colSelected ? 'bg-selected' : ''}`}
                  style={{ width: widths[c], ...(colSelected ? { boxShadow: `inset 0 -2px 0 ${color}` } : {}) }}
                  // Clicar no título seleciona a coluna inteira (Shift estende até esta coluna); a ordenação fica na setinha.
                  onClick={(e) => selectColumn(p, modsOf(e))}
                  onDragStart={(e) => {
                    dragFrom.current = p
                    e.dataTransfer.effectAllowed = 'move'
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragFrom.current !== null) moveColumn(dragFrom.current, p)
                    dragFrom.current = null
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{columns[c].name}</span>
                  <button
                    type="button"
                    draggable={false}
                    aria-label={`Ordenar por ${columns[c].name}`}
                    title="Ordenar: crescente, decrescente e original (Shift: várias colunas)"
                    className={`flex h-6 shrink-0 items-center gap-0.5 rounded px-1 text-[11px] hover:bg-selected ${key >= 0 ? 'text-fg' : 'text-muted opacity-40 hover:opacity-100'}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSort((cur) => nextSort(cur, c, e.shiftKey))
                    }}
                  >
                    {key >= 0 && sort.length > 1 && <span>{key + 1}</span>}
                    <span aria-hidden>{key >= 0 && sort[key].dir === 'desc' ? '▼' : '▲'}</span>
                  </button>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-line"
                    onMouseDown={(e) => startResize(e, c)}
                    onClick={(e) => e.stopPropagation()}
                    draggable={false}
                  />
                </div>
              )
            })}
          </div>

          {visible.map((r) => {
            const src = rows[order[r]]
            return (
              <div
                key={r}
                role="row"
                aria-rowindex={r + 1}
                style={{ position: 'absolute', top: HEADER_H + r * ROW_H, height: ROW_H, width: totalW, backgroundColor: r % 2 === 1 ? 'var(--stripe)' : undefined, ['--i' as string]: r }}
                className="flex border-b border-[var(--grid-line)] text-[13px] hover:!bg-hover"
              >
                <div
                  style={{ width: ROWNUM_W }}
                  className="shrink-0 cursor-default border-r border-line pr-2 text-right text-[12px] leading-[30px] text-muted"
                  onMouseDown={(e) => onRowNumberDown(e, r)}
                >
                  {r + 1}
                </div>
                {colOrder.map((c, p) => {
                  const selected = isSelected(sel, r, p)
                  const kind = columns[c].kind
                  const text = src[c]
                  return (
                    <div
                      key={c}
                      role="gridcell"
                      style={{ width: widths[c], backgroundColor: selected ? selBg : undefined }}
                      title={typeof text === 'string' && text.length > 40 ? text.slice(0, 500) : undefined}
                      className={`shrink-0 truncate border-r border-[var(--grid-line)] px-2 leading-[30px] ${kind === 'number' ? 'text-right tabular-nums' : ''}`}
                      onMouseDown={(e) => onCellDown(e, r, p)}
                      onMouseEnter={() => {
                        if (dragging.current) setSel((cur) => dragTo(cur, { r, c: p }))
                      }}
                      onDoubleClick={() => startEdit(r, p)}
                    >
                      {editing?.r === r && editing.p === p ? (
                        <CellEditor initial={text === null ? '' : String(text)} label={columns[c].name} onDone={finishEdit} />
                      ) : (
                        <Value value={text} kind={kind} />
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>

      <div className="flex h-9 shrink-0 items-center gap-4 border-t border-line px-4 text-[13px] text-muted">
        <span>
          {total.toLocaleString('pt-BR')} {total === 1 ? 'linha' : 'linhas'}
          {!set.done && ' · carregando…'}
        </span>
        {selectedCountValue > 1 && <span aria-live="polite">{selectedCountValue.toLocaleString('pt-BR')} células selecionadas</span>}
        {set.truncated && (
          <span className="flex items-center gap-2 text-fg">
            Mostrando só as primeiras linhas.
            {canLoadAll && (
              <button className="rounded-md border border-line px-2 py-0.5 hover:bg-hover" onClick={onLoadAll}>
                Carregar todas
              </button>
            )}
          </span>
        )}
        <label className="ml-auto flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={copyWithHeader} onChange={(e) => onCopyWithHeaderChange(e.target.checked)} />
          Copiar com cabeçalho
        </label>
      </div>
    </div>
  )
}
