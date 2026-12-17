# Tamanho das tabelas e proximidade dos limites

## Intenção
Ver na árvore de objetos quanto cada tabela ocupa e se algo está perto de estourar, sem escrever query nem abrir outra tela.

## O que aparece
- **Cada tabela:** tamanho total (dados + índices) e uma barra relativa à maior tabela do mesmo schema (como no DBeaver).
- **Cada tabela com coluna de Id automático:** `⚠ Id em N%` quando o último valor usado passa de 80% do máximo do tipo.
- **Topo da árvore da conexão:** tamanho dos dados do banco e, se houver limite conhecido, barra `usado de máximo`.

## De onde vêm os dados
| | SQL Server | MySQL / MariaDB |
|---|---|---|
| Tamanho da tabela | `sys.partitions` + `sys.allocation_units` | `information_schema.TABLES` (aproximado) |
| Id usado | `sys.identity_columns` | `AUTO_INCREMENT` + tipo da coluna (aproximado) |
| Limite do banco | Express: limite da edição; Azure SQL: `MaxSizeInBytes`; demais: `max_size` dos arquivos de dados | não disponível |

## Não objetivos
- Espaço livre em disco, tamanho do log, histórico de crescimento.
- `COUNT(*)` ou qualquer leitura das tabelas do usuário.
- Ações de manutenção (shrink, reseed, alterar limite).

## Restrições
- Só catálogo, na conexão de metadados já existente, depois de colunas e FKs: não atrasa a árvore nem o autocomplete.
- Cada consulta falha de forma independente (permissão, versão, timeout): o dado não aparece e o resto continua.
- Atualiza com o botão de atualizar metadados que já existe.
- A barra lateral é estreita: o nome da tabela tem prioridade, a barra fica fina sob a linha, valores exatos no tooltip.

## Abordagens
1. Tamanho + alertas de limite (banco e Id). Responde "está cheia?", mas não compara tabelas.
2. Tamanho + barra relativa. Compara tabelas, mas não avisa de limite.
3. **As duas juntas (escolhida pelo usuário).** Cobre os dois usos, ao custo de mais informação por linha.

## Decisões de implementação (minhas, corrigíveis)
- Alerta a partir de 80%, para o Id e para o banco.
- Arquivo de dados sem limite (`max_size = -1`, fora do Express/Azure): mostra só o tamanho do banco, sem barra.
- Id com incremento negativo: sem alerta.
- Views, procedures e funções: nada novo.
