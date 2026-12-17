# Tamanho das tabelas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar na árvore de objetos o tamanho de cada tabela, o uso do Id e o tamanho/limite do banco.

**Architecture:** `IMetadataSql` ganha três consultas de catálogo. `MetadataService` roda as três depois de colunas e FKs, cada uma isolada em try/catch, e guarda o resultado no snapshot. O frontend recebe em `metadata.get` e só desenha.

**Tech Stack:** .NET 8, xUnit, React 19, Tailwind 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-tamanho-tabelas-design.md`

## Global Constraints

- Só catálogo: nenhum `COUNT(*)`, nenhuma leitura das tabelas do usuário.
- Não atrasa a árvore nem o autocomplete.
- Cada consulta falha de forma independente.
- Alerta acima de 80% (Id e banco). Incremento negativo: sem alerta.
- UI e mensagens em pt-BR. Commits em português, sem trailer de coautoria.

## Review Focus

- Login sem permissão no catálogo de tamanho: árvore e autocomplete continuam (teste na Task 1).
- Tabela vazia (0 bytes) e schema só com tabelas vazias: barra sem divisão por zero (Task 2).
- Arquivo de dados sem `max_size`: tamanho sem barra, nunca "de 0 GB" (Task 2).
- Id `bigint` / `bigint unsigned`: percentual sem overflow (Task 1, divisão em ponto flutuante).
- Nomes de tabela iguais em schemas diferentes: cada uma com o seu tamanho (Task 2).

---

### Task 1: Backend

**Files:**
- Modify: `src/SqlDesk.Core/Metadata/MetadataService.cs`, `src/SqlDesk.Core/Providers/{IDatabaseProvider,SqlServerProvider,MySqlProvider}.cs`, `src/SqlDesk.Host/Bridge/Contracts.cs`, `src/SqlDesk.Host/Handlers/MetadataHandlers.cs`
- Test: `tests/SqlDesk.Integration.Tests/TableStatsTests.cs`

**Interfaces — Produces:**
- `record MetaTableStat(string Schema, string Name, long? Bytes, double? IdPercent)`
- `record MetaStats(IReadOnlyList<MetaTableStat> Tables, long? DbUsedBytes, long? DbMaxBytes)`
- `IMetadataSql.TableSizesSql` (schema, tabela, bytes), `.IdUsageSql` (schema, tabela, percentual), `.DatabaseSizeSql` (usado, máximo ou NULL; uma linha)
- `MetadataSnapshot.Stats: MetaStats?` (init) e `MetadataDto.Stats: MetaStats?`

- [ ] Teste `[LocalDbFact]`: tabela com `int IDENTITY(2000000000,1)` e uma linha → `Bytes > 0`, `IdPercent` entre 93 e 94, `DbUsedBytes > 0`; tabela `bigint IDENTITY` → `IdPercent < 1`; tabela com `IDENTITY(-1,-1)` → `IdPercent == null`.
- [ ] Teste `[LocalDbFact]`: provedor com `TableSizesSql` inválido → `ColumnsLoaded == true`, colunas presentes, `IdPercent` ainda preenchido.
- [ ] Rodar `dotnet test tests/SqlDesk.Integration.Tests --filter TableStats` → falha.
- [ ] Implementar. Após cachear colunas+FKs, emitir `onPhase(Objects)` (o frontend rebusca e o autocomplete libera), depois carregar `Stats` e atualizar o cache com `with`.
- [ ] Rodar de novo → passa. `dotnet test tests/SqlDesk.Core.Tests` → passa.
- [ ] Commit: `Lê tamanho das tabelas, uso do Id e limite do banco pelo catálogo`

### Task 2: Frontend

**Files:**
- Create: `src/SqlDesk.Web/src/tableStats.ts`, `src/SqlDesk.Web/src/tableStats.test.ts`
- Modify: `src/SqlDesk.Web/src/metadataIndex.ts`, `src/SqlDesk.Web/src/components/ObjectTree.tsx`

**Interfaces — Consumes:** `MetadataDto.stats` (camelCase de `MetaStats`). **Produces:**
- `formatBytes(bytes: number): string`
- `percentOf(part: number, whole: number): number` (0 a 100; `whole <= 0` devolve 0)
- `MetaIndex.statOf(o: MetaObject): MetaTableStat | undefined`, `MetaIndex.maxBytesOf(schema: string): number`, `MetaIndex.stats: MetaStats | null`

- [ ] Testes: `formatBytes(0) === '0 KB'`, `formatBytes(348127232) === '332 MB'`, `formatBytes(1288490189) === '1,2 GB'`; `percentOf(5, 0) === 0`; `percentOf(12, 10) === 100`; índice com `a.Log` e `b.Log` devolve bytes diferentes em `statOf`.
- [ ] Rodar `npm test -- tableStats` → falha.
- [ ] Implementar helpers, índice e UI: tamanho à direita do nome, barra de 2px sob a linha, `⚠ Id em N%` quando `idPercent > 80`, linha "Banco" no topo da árvore com barra só se `dbMaxBytes` existe.
- [ ] `npm test` e `npm run build` → passam.
- [ ] Conferir a tela no Edge headless com metadados fictícios (screenshot).
- [ ] Commit: `Mostra tamanho das tabelas e alertas de limite na árvore de objetos`

### Task 3: Fechamento

- [ ] README: citar a feature; regenerar `docs/screenshot.png` se a tela do README mudar.
- [ ] Uma revisão do diff inteiro da branch.
- [ ] Publicar o app para o usuário testar. Merge e push só com o aval dele.
