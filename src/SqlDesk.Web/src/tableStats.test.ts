import { describe, expect, it } from 'vitest'
import { buildIndex, type MetadataDto } from './metadataIndex'
import { formatBytes, percentOf } from './tableStats'

describe('formatBytes', () => {
  it.each([
    [0, '0 KB'],
    [8192, '8 KB'],
    [348127232, '332 MB'],
    [1288490189, '1,2 GB'],
    [10737418240, '10 GB'],
  ])('%i → %s', (bytes, text) => expect(formatBytes(bytes)).toBe(text))
})

describe('percentOf', () => {
  it.each([
    [5, 0, 0],
    [0, 0, 0],
    [5, 10, 50],
    [12, 10, 100],
  ])('%i de %i → %i', (part, whole, expected) => expect(percentOf(part, whole)).toBe(expected))
})

describe('tamanhos no índice de metadados', () => {
  const dto: MetadataDto = {
    loaded: true,
    columnsLoaded: true,
    loading: false,
    schemas: ['a', 'b'],
    objects: [],
    columns: {},
    stats: {
      tables: [
        { schema: 'a', name: 'Log', bytes: 100, idPercent: null },
        { schema: 'a', name: 'Usuario', bytes: 400, idPercent: 91 },
        { schema: 'b', name: 'Log', bytes: 900, idPercent: null },
      ],
      dbUsedBytes: 1400,
      dbMaxBytes: null,
    },
  }

  it('separa tabelas de mesmo nome em schemas diferentes', () => {
    const index = buildIndex(dto)
    expect(index.statOf({ schema: 'a', name: 'Log', type: 'table' })?.bytes).toBe(100)
    expect(index.statOf({ schema: 'b', name: 'Log', type: 'table' })?.bytes).toBe(900)
  })

  it('não dá tamanho de tabela a uma view', () => {
    expect(buildIndex(dto).statOf({ schema: 'a', name: 'Log', type: 'view' })).toBeUndefined()
  })

  it('acha a maior tabela do schema', () => {
    expect(buildIndex(dto).maxBytesOf('a')).toBe(400)
  })

  it('funciona sem estatísticas', () => {
    const index = buildIndex({ ...dto, stats: null })
    expect(index.stats).toBeNull()
    expect(index.maxBytesOf('a')).toBe(0)
  })
})
