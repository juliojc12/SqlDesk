import { useEffect, useRef } from 'react'
import { mix } from '../colors'

export type Mood = 'idle' | 'running' | 'success' | 'error'

const PARTICLES = 110

/**
 * Fundo vivo: manchas de luz na cor da conexão e um fluxo de partículas que acelera enquanto a consulta roda.
 * Ao terminar, uma onda sai de baixo (na cor da conexão, ou vermelha se falhou). Desenhado em meia resolução,
 * a 30 quadros por segundo em repouso, parado com a janela oculta e estático para quem pediu menos movimento.
 */
export function LivingBackground({ color, mood }: { color: string; mood: Mood }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const props = useRef({ color, mood })
  props.current = { color, mood }
  const redraw = useRef<() => void>(() => {})

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    const dots = Array.from({ length: PARTICLES }, () => ({ x: Math.random(), y: Math.random(), z: 0.3 + Math.random() * 0.7 }))
    let tint = props.current.color
    let speed = 1
    let lastMood: Mood = props.current.mood
    let wave: { start: number; color: string } | null = null
    let frame = 0
    let last = 0
    let time = 0

    const resize = () => {
      el.width = Math.ceil(window.innerWidth / 2)
      el.height = Math.ceil(window.innerHeight / 2)
      draw(last, 0)
    }

    function draw(now: number, dt: number) {
      if (!ctx || !el) return
      const { color: target, mood: current } = props.current
      tint = still.matches ? target : mix(tint, target, Math.min(1, dt * 3))
      speed += ((current === 'running' ? 11 : 1) - speed) * Math.min(1, dt * 2.5)
      if (current !== lastMood) {
        if (current === 'success' || current === 'error') wave = { start: now, color: current === 'error' ? '#FF5C6C' : target }
        lastMood = current
      }
      time += dt * (0.6 + speed * 0.12)
      const w = el.width
      const h = el.height
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.fillStyle = '#090B1A'
      ctx.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'lighter'

      const glows = [
        [0.12 + Math.sin(time * 0.21) * 0.1, 0.1 + Math.cos(time * 0.17) * 0.12, 0.6, tint, '70'],
        [0.88 + Math.cos(time * 0.15) * 0.1, 0.85 + Math.sin(time * 0.23) * 0.1, 0.55, mix(tint, '#7B4DFF', 0.6), '60'],
        [0.6 + Math.sin(time * 0.12) * 0.25, 0.35 + Math.cos(time * 0.19) * 0.2, 0.4, mix(tint, '#00D2FF', 0.55), '33'],
      ] as const
      for (const [gx, gy, gr, c, alpha] of glows) {
        const radius = Math.max(w, h) * gr
        const g = ctx.createRadialGradient(gx * w, gy * h, 0, gx * w, gy * h, radius)
        g.addColorStop(0, c + alpha)
        g.addColorStop(1, `${c}00`)
        ctx.fillStyle = g
        ctx.fillRect(0, 0, w, h)
      }

      ctx.strokeStyle = mix(tint, '#FFFFFF', 0.45)
      ctx.lineCap = 'round'
      for (const d of dots) {
        const drift = Math.sin(d.x * 6 + time * 0.8 + d.z * 9) * 0.00045
        d.x = (d.x + dt * 0.012 * d.z * speed) % 1
        d.y = (d.y + drift * speed * 0.35 + 1) % 1
        ctx.globalAlpha = 0.18 + d.z * 0.42
        ctx.lineWidth = d.z * 1.6
        ctx.beginPath()
        ctx.moveTo(d.x * w, d.y * h)
        ctx.lineTo(d.x * w - d.z * speed * 2.2, d.y * h - drift * speed * h * 2)
        ctx.stroke()
      }

      if (wave) {
        const t = (now - wave.start) / 900
        if (t >= 1) wave = null
        else {
          ctx.globalAlpha = (1 - t) * 0.8
          ctx.strokeStyle = wave.color
          ctx.lineWidth = 3 + 26 * (1 - t)
          ctx.beginPath()
          ctx.arc(w / 2, h, Math.max(w, h) * t * 1.1, 0, Math.PI * 2)
          ctx.stroke()
        }
      }
    }

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop)
      const busy = props.current.mood !== 'idle' || wave !== null || speed > 1.2
      if (document.hidden || still.matches || (!busy && now - last < 32)) return
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      draw(now, dt)
    }

    redraw.current = () => still.matches && draw(last, 0)
    window.addEventListener('resize', resize)
    resize()
    frame = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
    }
  }, [])

  // Sem animação, a troca de conexão ainda precisa repintar o fundo.
  useEffect(() => {
    redraw.current()
  }, [color, mood])

  return <canvas ref={canvas} aria-hidden className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
}
