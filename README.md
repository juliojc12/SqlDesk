<p align="center"><img src="docs/icon.png" alt="Ícone do LigIA SQLStudio" width="112"></p>

# LigIA SQLStudio

Cliente desktop leve para consultar bancos **SQL Server, MySQL e MariaDB**, só para Windows. Visual próprio em vidro e luz (a cor da conexão ativa ilumina o ambiente), execução no estilo do DBeaver e travas contra comandos destrutivos.

![LigIA SQLStudio](docs/screenshot.png)

![Mapa do banco](docs/mapa.png)

![Plano de execução](docs/plano.png)

## Funcionalidades

- **Mapa do banco** (`Ctrl+K`): tabelas, views e procedures como uma constelação pesquisável por nome ou coluna; clicar abre a query. As linhas entre tabelas são as **chaves estrangeiras** do banco; num banco sem nenhuma declarada, são prováveis, deduzidas do nome da coluna (`ClienteId` aponta para `Clientes`). As chaves também vão para a IA junto do esquema.
- **Plano de execução** (`Ctrl+Shift+E` ou botão Plano): o plano **estimado** da consulta sob o cursor, desenhado como árvore, com o custo de cada passo, linhas estimadas e alertas (leitura da tabela inteira, índice sugerido). A consulta não é executada e só `SELECT` de leitura é aceito. Usa uma conexão própria, então tabelas temporárias da aba não são vistas.
- **Ambiente vivo:** o fundo assume a cor da conexão, acelera enquanto a consulta roda e solta uma onda quando ela termina (vermelha em caso de erro). Com a opção do Windows de reduzir animações, fica parado.
- **Várias conexões ao mesmo tempo**, com autenticação por usuário e senha, cada uma com a sua cor e o tipo do banco ao lado do nome. O diálogo de conexão tem o seletor **Tipo de servidor** (SQL Server, MySQL ou MariaDB). A senha é guardada criptografada (DPAPI) e nunca volta para a interface.
- **Abas de query coloridas** pela conexão, com restauração das abas ao reabrir o app. `Alt+1` a `Alt+9` vão para a aba nessa posição e `Alt+0` para a última (como no VS Code); `Ctrl+Tab` e `Ctrl+Shift+Tab`, ou `Alt+→` e `Alt+←`, passam para a próxima e a anterior.
- **Editor Monaco** com autocomplete contextual (tabelas, colunas, schemas ou bancos, procedures) e alias automático de tabela.
- **Formatação do SQL** (`Shift+Alt+F` ou botão Formatar): da seleção ou do texto todo, preservando comentários e textos entre aspas, e só aceita o resultado se o conteúdo do script não mudar.
- **Execução como no DBeaver:** `Ctrl+Enter` executa a seleção ou o statement sob o cursor, `Ctrl+\` abre o resultado numa nova sub-aba, `F5` executa o script inteiro (com `GO`) e `Esc` cancela.
- **Editar um valor no resultado:** duplo clique na célula (ou `F2`), `Enter`, e o app mostra o `UPDATE` para você confirmar; há botão para gravar `NULL`. Só funciona quando a linha pode ser identificada com certeza: `SELECT` simples (`JOIN` entre tabelas diferentes vale), chave primária no resultado, coluna que não seja calculada, gerada pelo banco nem parte da chave. O `UPDATE` confere o valor antigo e é desfeito se não atingir exatamente uma linha. Com transação aberta na aba, a alteração espera o Commit; sem transação, é confirmada na hora.
- **Resultados** em grade virtualizada: ordenação pela setinha do cabeçalho, clique no título para selecionar a coluna inteira, colunas redimensionáveis e reordenáveis, cópia para o Excel, vários result sets e aba de mensagens.
- **Travas de segurança:** `UPDATE` e `DELETE` sem `WHERE`, `TRUNCATE` e `DROP` são travados. No SQL Server exigem dupla confirmação: o comando roda dentro de uma transação, mostra o antes e o depois, e só então você escolhe Commit ou Rollback. No MySQL e no MariaDB, `UPDATE`/`DELETE` sem `WHERE` rodam em transação com contagem prévia das linhas afetadas (em tabelas InnoDB); já o que o servidor confirma sozinho (DDL como `DROP`, `TRUNCATE`, `ALTER`, `CREATE`, e comandos como `COMMIT` ou `START TRANSACTION`) exige **uma única confirmação, mais forte**, avisando que não dá para desfazer, e **roda direto, sem Commit nem Rollback depois**. O mesmo vale para `UPDATE`/`DELETE` sem `WHERE` numa tabela que não guarda as alterações em transação (MyISAM, Aria, MEMORY, ou uma view): o app consulta o mecanismo da tabela antes de pedir a confirmação e, se não conseguir conferir, também trata como irreversível. Se um `ROLLBACK` da trava não desfizer alguma tabela não transacional (por exemplo, alterada por outro comando do mesmo trecho), o app avisa em vez de dizer que desfez.
- **Transações:** recomendação de `TRANSACTION` para comandos de escrita, indicador de transação aberta nas abas e decisão ao fechar a aba ou o app.
- **Exportação** em CSV e XLSX, em streaming, respeitando a ordenação atual; resultados grandes podem ser reexecutados e exportados por inteiro.
- **Árvore de objetos** com schemas, tabelas, views e procedures; cada tabela e view expande para mostrar os **campos**, com o tipo e se aceitam NULL. No MySQL e no MariaDB não há nível de schema: o primeiro nível são os **bancos**. Duplo clique abre um `SELECT TOP 100` da tabela (no MySQL e no MariaDB, `SELECT * ... LIMIT 100`). Cada tabela mostra o **tamanho** (dados + índices), com uma barra em relação à maior do schema, e avisa quando o **Id automático** passou de 80% do máximo do tipo. No topo aparece o tamanho do banco e, no SQL Server, quanto falta para o limite quando existe um (Express, Azure SQL ou arquivo com tamanho máximo). Tudo lido do catálogo, sem contar linhas; no MySQL e no MariaDB os valores são aproximados.
- **Consulta com IA (opcional):** o botão **IA** liga o modo em que `Ctrl+Enter` (ou F5, ou o botão Consultar) converte em SQL o pedido escrito em português no editor (selecione o texto ou deixe o cursor no parágrafo) e **executa a consulta direto**, mostrando o resultado; a pergunta e o SQL gerado ficam na aba Mensagens, e o editor não é alterado (o pedido continua lá para ajustar e repetir). Só roda se o SQL passar pela trava de somente leitura do app (um único `SELECT`/`WITH`, sem efeitos colaterais); se o pedido exigir alterar dados ou estrutura, **nada é executado** e o SQL volta no lugar do pedido, todo comentado e com aviso, para você revisar (`Ctrl+Z` devolve o pedido). Provedor, modelo e chave de API ficam em Configurações (com botão para testar): Claude, ChatGPT, Gemini, NVIDIA, Groq, OpenRouter, Cerebras, Mistral, Ollama (modelo local, sem chave) ou qualquer servidor compatível com a API da OpenAI (informando o endereço). Vários têm plano gratuito, bom para testar. Cada provedor guarda a sua chave, com DPAPI, e ela nunca volta para a interface. Ao consultar, o pedido e os **nomes** de tabelas, colunas e tipos são enviados ao provedor; o conteúdo das linhas nunca é enviado.

## MySQL e MariaDB

**Como conectar:** escolha o **Tipo de servidor** no diálogo e informe `host` ou `host:porta` (a porta padrão é 3306). As duas opções de segurança viram o `SslMode` do driver: sem "Criptografar a conexão", `None`; criptografando e aceitando o certificado não verificado, `Required`; criptografando sem aceitar, `VerifyCA`.

**Limitações conhecidas:**

- O analisador de SQL do MySQL é **léxico** (não há um parser como o ScriptDom): na dúvida, trata o trecho como perigoso. Comando que grava ou muda a estrutura (`INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `TRUNCATE`, `DROP`, `ALTER`, `CREATE`, `RENAME`...) e tem comentário executável (`/*! ... */`, `/*M! ... */`) no próprio texto é **sempre irreversível**, com a confirmação forte: o MySQL e o MariaDB executam ou ignoram esse trecho conforme a versão do servidor, e o analisador não tem como saber o que vai rodar. Isso inclui os inofensivos (`INSERT /*! IGNORE */`, `CREATE TABLE ... /*!50100 PARTITION ... */`, e as views, triggers e procedures de um dump, que vêm em comentários executáveis). Os statements do dump que estão inteiros num comentário (`/*!40101 SET NAMES utf8mb4 */;`) não são afetados. Dicas de otimizador (`/*+ ... */`) são tratadas como comentário comum. `PREPARE ... FROM @var` e `CALL` não são inspecionados por dentro.
- A reexecução para exportar aceita `SELECT` que chama funções (`SELECT f()`, `GET_LOCK`, `NEXTVAL`): no MySQL uma função armazenada pode gravar dados, e a reexecução roda a consulta de novo.
- A checagem do mecanismo de armazenamento olha a tabela-alvo de cada `UPDATE`/`DELETE` perigoso; com mais de uma tabela (`UPDATE a JOIN b`, `DELETE x FROM a JOIN x`...) não há um alvo só e o comando é tratado como irreversível. Gravações em tabela não transacional que ela não vê (trigger, outro comando do mesmo trecho, ou uma tabela `TEMPORARY` não InnoDB com o mesmo nome de uma InnoDB, que a checagem lê como InnoDB) só são percebidas no `ROLLBACK`, pelo aviso do servidor.
- Só autenticação por usuário e senha: na connection string, certificado de cliente (`CertificateFile`, `SslCert`, `SslKey`...), arquivos de CA ou de chave, socket/pipe/memória compartilhada (`ConnectionProtocol`, `PipeName`), Kerberos (`ServerSPN`) e `AllowLoadLocalInfile` são recusados; o TLS vem das duas caixas do diálogo.
- O formatador **recusa formatar** quando não tem certeza de preservar o script, por exemplo com comentários executáveis `/*! ... */`; o texto fica como estava.
- O autocomplete usa as palavras-chave e os snippets do T-SQL, além de tabelas, colunas e bancos reais.
- No MariaDB os tipos inteiros aparecem como `int(11)`.
- `BIGINT UNSIGNED` no Excel perde dígitos acima de 2^53 (o Excel guarda números como `double`); no CSV sai completo. Datas zero (`0000-00-00`) aparecem como texto.

**Testes de integração:** rodam contra containers descartáveis, e **sem a variável de ambiente `SQLDESK_TEST_PWD` (ou com um container fora do ar) aparecem como pulados**, sem falhar:

```powershell
$env:SQLDESK_TEST_PWD = "<senha descartável>"   # não grave em arquivo
docker compose -f tests/docker/docker-compose.yml up -d
dotnet test tests/SqlDesk.Integration.Tests
docker compose -f tests/docker/docker-compose.yml down
```

## Como executar

**Requisitos:** Windows 10 ou 11, [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0), [Node.js](https://nodejs.org) (versão LTS) e o [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (já vem no Windows 10 e 11).

**Em desenvolvimento** (dois terminais, na raiz do repositório):

```powershell
# 1. frontend (Vite)
cd src/SqlDesk.Web
npm install
npm run dev

# 2. aplicativo
dotnet run --project src/SqlDesk.Host
```

**Gerar o executável único:**

```powershell
dotnet publish src/SqlDesk.Host -c Release -o publish
```

O resultado é um único `publish/SqlDesk.exe`, que já leva o runtime e o frontend embutidos.

**Testes:**

```powershell
dotnet test
cd src/SqlDesk.Web; npm test
```

## Estrutura

| Pasta | Conteúdo |
| --- | --- |
| `src/SqlDesk.Host` | Janela WPF com WebView2 e ponte de mensagens |
| `src/SqlDesk.Core` | Conexões, execução, metadados, transações e exportação |
| `src/SqlDesk.SqlAnalysis` | Análise de T-SQL (ScriptDom) e de MySQL (léxica): statements, travas e reescrita com `OUTPUT` |
| `src/SqlDesk.Web` | Frontend React, Vite e Monaco |
| `tests` | Testes de Core e SqlAnalysis; `tests/SqlDesk.Integration.Tests` e `tests/docker` para MySQL e MariaDB |

Os dados do usuário (conexões e sessão) ficam em `%APPDATA%\SqlDesk`. Decisões de projeto e limitações estão em [`docs/decisoes.md`](docs/decisoes.md).
