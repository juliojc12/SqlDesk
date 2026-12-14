// Geometria do mapa do banco: cada objeto é um ponto numa espiral (os maiores no centro).
import type { MetaColumn, MetaIndex, MetaObject } from './metadataIndex'

export interface MapNode {
  object: MetaObject
  columns: MetaColumn[]
  x: number
  y: number
}

export interface SchemaMapData {
  nodes: MapNode[]
  /** Ligações prováveis, deduzidas do nome da coluna (não são chaves estrangeiras lidas do banco). */
  links: { from: number; to: number }[]
  /** Quantos objetos casam com o filtro, mesmo os que ficaram de fora pelo limite. */
  total: number
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const SPACING = 96

const key = (s: string) => s.toLowerCase().replace(/_/g, '')

export function buildMap(index: MetaIndex, filter: string, limit = 240): SchemaMapData {
  const term = filter.trim().toLowerCase()
  const matches = index.objects
    .map((object) => ({ object, columns: index.columnsOf(object) }))
    .filter(
      (o) =>
        !term ||
        `${o.object.schema}.${o.object.name}`.toLowerCase().includes(term) ||
        o.columns.some((c) => c.name.toLowerCase().includes(term)),
    )
    .sort((a, b) => b.columns.length - a.columns.length || a.object.name.localeCompare(b.object.name))

  const nodes = matches.slice(0, limit).map((o, i) => {
    const radius = SPACING * Math.sqrt(i + 0.35)
    return { ...o, x: Math.cos(i * GOLDEN_ANGLE) * radius, y: Math.sin(i * GOLDEN_ANGLE) * radius }
  })

  // `ClienteId` ou `cliente_id` aponta para a tabela Cliente ou Clientes.
  const tables = new Map<string, number>()
  nodes.forEach((n, i) => {
    if (n.object.type === 'table') tables.set(key(n.object.name), i)
  })
  const links: SchemaMapData['links'] = []
  nodes.forEach((n, from) => {
    const targets = new Set<number>()
    for (const c of n.columns) {
      const name = key(c.name)
      if (name.length <= 2 || !name.endsWith('id')) continue
      const base = name.slice(0, -2)
      const to = tables.get(base) ?? tables.get(`${base}s`)
      if (to !== undefined && to !== from) targets.add(to)
    }
    targets.forEach((to) => links.push({ from, to }))
  })

  return { nodes, links, total: matches.length }
}
