import { useEffect, useRef } from 'react'
import type { PlanNode, PlanResponse } from '../contracts'

/** Azul (barato) até vermelho (caro). */
const heat = (cost: number) => `hsl(${Math.max(0, 215 - cost * 3.2)} 92% 64%)`

function Step({ node }: { node: PlanNode }) {
  const color = heat(node.cost)
  return (
    <li className="plan-step flex items-center">
      <div
        className="island w-56 shrink-0 px-3 py-2"
        style={{ borderColor: color, boxShadow: node.cost >= 25 ? `0 0 ${Math.min(node.cost, 70) / 2 + 8}px ${color}` : undefined }}
      >
        <p className="font-display text-[14px] leading-tight text-fg">{node.operation}</p>
        {node.target && <p className="truncate font-mono text-[12px] text-muted" title={node.target}>{node.target}</p>}
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-hover">
          <div className="h-full rounded-full" style={{ width: `${Math.max(2, node.cost)}%`, background: color }} />
        </div>
        <p className="mt-1 flex justify-between text-[11px] text-muted">
          <span>{node.cost.toFixed(0)}% do custo</span>
          {node.rows !== null && node.rows !== undefined && <span>{Math.round(node.rows).toLocaleString('pt-BR')} linhas</span>}
        </p>
        {node.warning && <p className="mt-1 text-[11px]" style={{ color: '#ffd27a' }}>{node.warning}</p>}
      </div>
      {node.children.length > 0 && (
        <ul className="plan-children ml-8 flex flex-col gap-3">
          {node.children.map((c, i) => (
            <Step key={i} node={c} />
          ))}
        </ul>
      )}
    </li>
  )
}

/** Plano estimado desenhado como árvore: o resultado sai da esquerda, os dados entram pela direita. */
export function PlanView({ plan, onClose }: { plan: PlanResponse; onClose: () => void }) {
  const close = useRef(onClose)
  close.current = onClose
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    button.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current()
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [])

  return (
    <div role="dialog" aria-modal aria-label="Plano de execução" className="map-in fixed inset-0 z-40 flex flex-col bg-[#080a18]/92 backdrop-blur-xl">
      <header className="flex shrink-0 items-start gap-4 p-5">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl text-fg">Plano estimado</h2>
          <p className="text-xs text-muted">A consulta não foi executada. Os dados fluem da direita para a esquerda.</p>
          <p className="mt-1 truncate font-mono text-[12px] text-muted" title={plan.sql}>{plan.sql}</p>
        </div>
        <button ref={button} className="shrink-0 rounded-full border border-line px-4 py-2 text-sm hover:bg-hover" onClick={onClose}>
          Fechar (Esc)
        </button>
      </header>
      <div className="thin-scroll min-h-0 flex-1 overflow-auto p-6">
        <ul className="w-max min-w-full">
          <Step node={plan.root} />
        </ul>
      </div>
    </div>
  )
}
