import { useEffect, useMemo, useRef, useState } from 'react'
import type { MetaObject } from '../metadataIndex'
import type { MetaState } from '../metadataStore'
import { buildMap } from '../schemaMap'

const KIND: Record<MetaObject['type'], string> = { table: 'tabela', view: 'view', procedure: 'procedure', function: 'função' }

interface Props {
  connectionName: string | null
  meta: MetaState
  color: string
  onOpen: (object: MetaObject) => void
  onClose: () => void
}

/** Mapa do banco: os objetos como uma constelação pesquisável. Arraste para mover, role para aproximar. */
export function SchemaMap({ connectionName, meta, color, onOpen, onClose }: Props) {
  const [filter, setFilter] = useState('')
  const [focus, setFocus] = useState<number | null>(null)
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  const map = useMemo(() => (meta.index ? buildMap(meta.index, filter) : null), [meta.index, filter])

  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    // Na janela: Esc fecha mesmo depois de um clique no fundo, que tira o foco do mapa.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current()
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [])

  // Filtrar redesenha a espiral: volta ao centro para o resultado não ficar fora da tela.
  useEffect(() => {
    setView({ x: 0, y: 0, zoom: 1 })
    setFocus(null)
  }, [filter])

  const focused = focus !== null ? map?.nodes[focus] : undefined
  const related = new Set<number>()
  if (focus !== null) {
    map?.links.forEach((l) => {
      if (l.from === focus) related.add(l.to)
      if (l.to === focus) related.add(l.from)
    })
  }

  return (
    <div
      role="dialog"
      aria-modal
      aria-label="Mapa do banco"
      className="map-in fixed inset-0 z-40 overflow-hidden bg-[#080a18]/90 backdrop-blur-xl"
    >
      <div
        className="absolute inset-0 cursor-grab active:cursor-grabbing"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) setView((v) => ({ ...v, x: e.clientX - d.x, y: e.clientY - d.y }))
        }}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => setView((v) => ({ ...v, zoom: Math.min(2, Math.max(0.3, v.zoom * (e.deltaY < 0 ? 1.12 : 0.89))) }))}
      >
        <div className="absolute left-1/2 top-1/2" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
          <svg className="pointer-events-none absolute overflow-visible" width="1" height="1" aria-hidden>
            {map?.links.map((l) => {
              const a = map.nodes[l.from]
              const b = map.nodes[l.to]
              const lit = focus === l.from || focus === l.to
              return (
                <line
                  key={`${l.from}-${l.to}`}
                  x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                  stroke={lit ? color : '#8d95d6'}
                  strokeOpacity={lit ? 0.95 : 0.16}
                  strokeWidth={lit ? 1.6 : 1}
                  className={lit ? 'map-link' : undefined}
                />
              )
            })}
          </svg>
          {map?.nodes.map((n, i) => {
            const size = 14 + Math.min(n.columns.length, 24) * 1.1
            const dim = focus !== null && focus !== i && !related.has(i)
            return (
              <button
                key={`${n.object.type}:${n.object.schema}.${n.object.name}`}
                className="map-node group absolute flex w-36 -translate-x-1/2 flex-col items-center gap-1 outline-none"
                style={{ left: n.x, top: n.y - size / 2, opacity: dim ? 0.28 : 1, animationDelay: `${Math.min(i * 14, 500)}ms` }}
                onPointerEnter={() => setFocus(i)}
                onPointerLeave={() => setFocus(null)}
                onFocus={() => setFocus(i)}
                onBlur={() => setFocus(null)}
                onClick={() => onOpen(n.object)}
                aria-label={`Abrir ${KIND[n.object.type]} ${n.object.schema}.${n.object.name}`}
              >
                <span
                  className={`block shrink-0 transition-transform group-hover:scale-125 group-focus-visible:scale-125 ${n.object.type === 'table' ? 'rounded-full' : n.object.type === 'view' ? 'rounded-full border-2' : 'rotate-45 rounded-[3px]'}`}
                  style={{
                    width: size,
                    height: size,
                    borderColor: color,
                    background: n.object.type === 'view' ? 'transparent' : `radial-gradient(circle at 35% 30%, #fff, ${color} 55%)`,
                    boxShadow: `0 0 ${focus === i ? 34 : 14}px ${color}`,
                  }}
                />
                <span className="max-w-full truncate font-mono text-[12px] text-fg">{n.object.name}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-center gap-2 p-5">
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.ctrlKey && map?.nodes[0]) onOpen(map.nodes[0].object)
          }}
          placeholder={`Procurar em ${connectionName ?? 'um banco'}: tabela, view ou coluna`}
          aria-label="Procurar no mapa"
          className="pointer-events-auto w-[min(560px,80vw)] rounded-full border border-line bg-input px-5 py-3 font-display text-lg text-fg outline-none focus:border-[var(--accent)]"
        />
        <p className="text-xs text-muted" aria-live="polite">
          {map
            ? `${map.total} ${map.total === 1 ? 'objeto' : 'objetos'}${map.total > map.nodes.length ? `, mostrando ${map.nodes.length}: refine a busca` : ''}. Enter abre o primeiro. ${map.guessed ? 'Sem chaves estrangeiras: as linhas são prováveis, pelo nome da coluna.' : 'As linhas são as chaves estrangeiras do banco.'}`
            : meta.loading
              ? 'Lendo os metadados do banco…'
              : meta.error ?? (connectionName ? 'Metadados ainda não carregados. Conecte uma aba a este banco.' : 'Abra uma aba com conexão para ver o mapa.')}
        </p>
      </div>

      {focused && (
        <aside className="island pointer-events-none absolute bottom-5 right-5 max-h-[55vh] w-72 overflow-hidden p-4">
          <p className="font-display text-base text-fg">{focused.object.name}</p>
          <p className="mb-2 text-xs text-muted">{KIND[focused.object.type]} em {focused.object.schema}</p>
          {focused.columns.slice(0, 14).map((c) => (
            <p key={c.name} className="flex justify-between gap-3 font-mono text-[12px] leading-5">
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 text-muted">{c.type}</span>
            </p>
          ))}
          {focused.columns.length > 14 && <p className="text-xs text-muted">mais {focused.columns.length - 14} colunas</p>}
        </aside>
      )}

      <button className="absolute right-5 top-5 rounded-full border border-line px-4 py-2 text-sm hover:bg-hover" onClick={onClose}>
        Fechar (Esc)
      </button>
    </div>
  )
}
