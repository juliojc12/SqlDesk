import { useState } from 'react'
import type { MetaIndex, MetaObject, MetaStats, ObjectType } from '../metadataIndex'
import { formatBytes, percentOf, WARN_PERCENT } from '../tableStats'

const GROUPS: { type: ObjectType; label: string; icon: string }[] = [
  { type: 'table', label: 'Tabelas', icon: '' },
  { type: 'view', label: 'Views', icon: '' },
  { type: 'procedure', label: 'Procedures', icon: '' },
  { type: 'function', label: 'Funções', icon: '' },
]

/** Itens por grupo exibidos de início; o resto aparece sob demanda (bancos grandes têm milhares de tabelas). */
const PAGE = 300

interface Props {
  index: MetaIndex | null
  loading: boolean
  error?: string
  onOpen: (o: MetaObject) => void
}

/** Tamanho dos dados do banco; a barra só existe quando há um limite conhecido. */
function DatabaseSize({ stats }: { stats: MetaStats }) {
  const used = stats.dbUsedBytes
  if (used == null) return null
  const max = stats.dbMaxBytes
  const percent = max ? percentOf(used, max) : null
  const warn = percent !== null && percent > WARN_PERCENT
  return (
    <div className="px-2 pb-1.5 pt-0.5 text-xs" title={percent === null ? 'Espaço usado pelos dados. Sem limite de tamanho conhecido.' : `${Math.floor(percent)}% do limite de tamanho dos dados`}>
      <div className="flex justify-between gap-2">
        <span className="text-muted">Banco</span>
        <span className={warn ? 'text-amber-300' : 'text-muted'}>
          {warn && '⚠ '}
          {max ? `${formatBytes(used)} de ${formatBytes(max)}` : formatBytes(used)}
        </span>
      </div>
      {percent !== null && (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-hover">
          <div className={`h-full rounded-full ${warn ? 'bg-amber-400' : 'bg-[var(--accent)]'}`} style={{ width: `${percent}%` }} />
        </div>
      )}
    </div>
  )
}

/** Schemas (ou bancos, no MySQL), tabelas, views, procedures e funções de uma conexão, a partir do cache de metadados. */
export function ObjectTree({ index, loading, error, onOpen }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [shown, setShown] = useState<Record<string, number>>({})
  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur)
      if (!next.delete(key)) next.add(key)
      return next
    })

  const row = 'flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-hover'

  if (error) return <p role="alert" className="px-3 py-1 text-xs text-danger">{error}</p>
  if (!index) return <p className="px-3 py-1 text-xs text-muted">{loading ? 'Carregando metadados…' : 'Metadados não carregados.'}</p>
  if (index.schemas.length === 0) return <p className="px-3 py-1 text-xs text-muted">Nenhum objeto visível neste banco.</p>

  return (
    <div role="tree" className="pb-1 pl-3">
      {loading && !index.columnsLoaded && <p className="px-2 pb-1 text-xs text-muted">Carregando colunas…</p>}
      {index.stats && <DatabaseSize stats={index.stats} />}
      {index.schemas.map((schema) => {
        const sKey = `s:${schema}`
        const objects = index.objectsOfSchema(schema)
        return (
          <div key={schema} role="treeitem" aria-expanded={open.has(sKey)}>
            <button className={row} onClick={() => toggle(sKey)}>
              <span className="icon w-3 text-[10px] text-muted">{open.has(sKey) ? '' : ''}</span>
              <span className="truncate" title={index.hasSchemaLevel ? 'schema' : 'banco'}>{schema}</span>
              <span className="ml-auto text-xs text-muted">{objects.length}</span>
            </button>
            {open.has(sKey) && (
              <div className="pl-3">
                {GROUPS.map((g) => {
                  const items = objects.filter((o) => o.type === g.type)
                  if (items.length === 0) return null
                  const gKey = `${sKey}:${g.type}`
                  const limit = shown[gKey] ?? PAGE
                  return (
                    <div key={g.type} role="group">
                      <button className={row} onClick={() => toggle(gKey)}>
                        <span className="icon w-3 text-[10px] text-muted">{open.has(gKey) ? '' : ''}</span>
                        <span>{g.label}</span>
                        <span className="ml-auto text-xs text-muted">{items.length}</span>
                      </button>
                      {open.has(gKey) && (
                        <ul className="pl-5">
                          {items.slice(0, limit).map((o) => {
                            const oKey = `${gKey}:o:${o.name}`
                            const hasColumns = o.type !== 'procedure'
                            const expanded = open.has(oKey)
                            const stat = index.statOf(o)
                            const idWarn = stat?.idPercent != null && stat.idPercent > WARN_PERCENT
                            return (
                              <li key={o.name} role="treeitem" aria-expanded={hasColumns ? expanded : undefined}>
                                <div
                                  title={o.type === 'procedure' ? 'Duplo clique: EXEC' : 'Duplo clique: SELECT TOP 100 em uma nova aba'}
                                  className="flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-sm hover:bg-hover"
                                  onDoubleClick={() => onOpen(o)}
                                >
                                  {hasColumns ? (
                                    <button
                                      className="icon flex h-4 w-4 shrink-0 items-center justify-center rounded text-[9px] text-muted hover:bg-selected"
                                      aria-label={`${expanded ? 'Recolher' : 'Mostrar'} as colunas de ${o.name}`}
                                      onClick={() => toggle(oKey)}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                    >
                                      {expanded ? '\uE70D' : '\uE76C'}
                                    </button>
                                  ) : (
                                    <span className="w-4 shrink-0" />
                                  )}
                                  <span className="icon text-xs text-muted">{g.icon}</span>
                                  <span className="min-w-0 truncate">{o.name}</span>
                                  {idWarn && (
                                    <span className="shrink-0 text-[11px] text-amber-300" title={`O Id automático já usou ${Math.floor(stat.idPercent!)}% dos valores do tipo. Quando acabar, os INSERT falham.`}>
                                      ⚠ Id {Math.floor(stat.idPercent!)}%
                                    </span>
                                  )}
                                  {stat?.bytes != null && (
                                    <span className="ml-auto shrink-0 pl-1 text-[11px] tabular-nums text-muted" title="Tamanho da tabela (dados + índices)">{formatBytes(stat.bytes)}</span>
                                  )}
                                </div>
                                {stat?.bytes != null && (
                                  <div aria-hidden className="ml-6 mr-1 h-0.5">
                                    <div className="h-full rounded-full bg-[var(--accent)] opacity-60" style={{ width: `${percentOf(stat.bytes, index.maxBytesOf(schema))}%` }} />
                                  </div>
                                )}
                                {expanded && (
                                  <ul role="group" aria-label={`Colunas de ${o.name}`} className="pb-1 pl-8">
                                    {!index.columnsLoaded ? (
                                      <li className="px-1 text-xs text-muted">Carregando colunas…</li>
                                    ) : (
                                      index.columnsOf(o).map((c) => (
                                        <li key={c.name} role="treeitem" className="flex items-baseline gap-2 px-1 py-px text-xs" title={`${c.name} ${c.type}${c.nullable ? ' (aceita NULL)' : ' NOT NULL'}`}>
                                          <span className="max-w-[55%] shrink-0 truncate">{c.name}</span>
                                          <span className="ml-auto min-w-0 truncate text-muted">{c.type}{c.nullable ? '' : ' · not null'}</span>
                                        </li>
                                      ))
                                    )}
                                    {index.columnsLoaded && index.columnsOf(o).length === 0 && <li className="px-1 text-xs text-muted">Sem colunas visíveis.</li>}
                                  </ul>
                                )}
                              </li>
                            )
                          })}
                          {items.length > limit && (
                            <li>
                              <button className="px-2 py-0.5 text-xs text-muted underline" onClick={() => setShown((s) => ({ ...s, [gKey]: limit + PAGE }))}>
                                Mostrar mais ({items.length - limit})
                              </button>
                            </li>
                          )}
                        </ul>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
