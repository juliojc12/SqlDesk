import { describe, expect, it } from 'vitest'
import { buildIndex, type MetadataDto } from './metadataIndex'
import { buildMap } from './schemaMap'

const col = (name: string) => ({ name, type: 'int', nullable: false })

const dto: MetadataDto = {
  loaded: true,
  columnsLoaded: true,
  loading: false,
  schemas: ['dbo'],
  objects: [
    { schema: 'dbo', name: 'Clientes', type: 'table' },
    { schema: 'dbo', name: 'Pedidos', type: 'table' },
    { schema: 'dbo', name: 'vw_Vendas', type: 'view' },
    { schema: 'dbo', name: 'spFechar', type: 'procedure' },
  ],
  columns: {
    'dbo.Clientes': [col('Id'), col('Nome')],
    'dbo.Pedidos': [col('Id'), col('ClienteId'), col('Total')],
    'dbo.vw_Vendas': [col('cliente_id')],
  },
}

describe('buildMap', () => {
  it('coloca no centro o objeto com mais colunas', () => {
    const map = buildMap(buildIndex(dto), '')
    expect(map.nodes[0].object.name).toBe('Pedidos')
    expect(Math.hypot(map.nodes[0].x, map.nodes[0].y)).toBeLessThan(Math.hypot(map.nodes[3].x, map.nodes[3].y))
  })

  it('não sobrepõe os nós', () => {
    const { nodes } = buildMap(buildIndex(dto), '')
    for (const a of nodes) {
      for (const b of nodes) {
        if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(90)
      }
    }
  })

  it('liga as tabelas pelo nome da coluna (ClienteId e cliente_id apontam para Clientes)', () => {
    const map = buildMap(buildIndex(dto), '')
    const names = map.links.map((l) => `${map.nodes[l.from].object.name}>${map.nodes[l.to].object.name}`).sort()
    expect(names).toEqual(['Pedidos>Clientes', 'vw_Vendas>Clientes'])
  })

  it('usa as chaves estrangeiras do banco quando elas existem, sem adivinhar pelo nome', () => {
    const index = buildIndex({
      ...dto,
      foreignKeys: [{ schema: 'dbo', table: 'Pedidos', column: 'Total', refSchema: 'dbo', refTable: 'Clientes', refColumn: 'Id' }],
    })
    const map = buildMap(index, '')
    expect(map.guessed).toBe(false)
    expect(map.links.map((l) => `${map.nodes[l.from].object.name}>${map.nodes[l.to].object.name}`)).toEqual(['Pedidos>Clientes'])
    expect(buildMap(buildIndex(dto), '').guessed).toBe(true)
  })

  it('filtra por nome do objeto ou da coluna e informa o total', () => {
    expect(buildMap(buildIndex(dto), 'pedi').nodes.map((n) => n.object.name)).toEqual(['Pedidos'])
    expect(buildMap(buildIndex(dto), 'nome').nodes.map((n) => n.object.name)).toEqual(['Clientes'])
    expect(buildMap(buildIndex(dto), '').total).toBe(4)
  })

  it('limita a quantidade desenhada', () => {
    const map = buildMap(buildIndex(dto), '', 2)
    expect(map.nodes).toHaveLength(2)
    expect(map.total).toBe(4)
  })
})
