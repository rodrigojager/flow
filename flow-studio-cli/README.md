# flow-studio-cli

CLI, TUI, API local autenticada e o Studio web (`flow serve`) do Flow.

O executável público é apenas `flow`. O grafo padrão é `flow.graph.json`.

```powershell
flow template "Meu fluxo" meu-flow.json
flow validate meu-flow.json
flow providers --search OpenCode
flow models openrouter --search gpt
flow providers login openrouter
flow tui meu-flow.json
flow serve meu-flow.json --workspace .
flow run meu-flow.json --input '{"pedido":"analise isto"}' --simulate
```

## Catálogo e autenticação standalone

O Flow inclui um snapshot próprio do catálogo Models.dev e o atualiza diretamente
pela API oficial. O OpenCode não é dependência: quando presente, entra como
fonte opcional mesclada em paralelo para OAuth, sessões e adapters
especializados. O modo standalone oferece catálogo, cofre criptografado e execução
HTTP nativa para OpenAI/compatíveis, Anthropic e Google. Use:

```powershell
flow providers
flow providers --source flow
flow providers login openai
flow providers login openai --source opencode --method "ChatGPT Pro/Plus (browser)"
flow providers logout openrouter
flow models openrouter
flow models --search claude
flow models openrouter --json
```

Sem `--source`, o Flow mescla seu catálogo com o do OpenCode quando ele existe.
`--source flow` garante operação autônoma; `--source opencode` força o host
externo. `flow run --model <provider/model>` usa
o runner standalone por padrão para providers de API.

### Receitas de conexão

```powershell
# API key no cofre standalone (entrada mascarada)
flow providers login openai

# Login Codex/ChatGPT pelo navegador, quando o OpenCode estiver instalado
flow providers login openai --source opencode --method "ChatGPT Pro/Plus (browser)"

# OpenCode Zen e OpenCode Go
flow models opencode
flow providers login opencode-go
flow models opencode-go

# OpenRouter standalone
flow providers login openrouter
flow models openrouter --search gpt

# Automação segura por stdin ou variável de ambiente
'minha-chave' | flow providers login openrouter --source flow --api-key-stdin
flow providers login openrouter --source flow --api-key-env OPENROUTER_API_KEY

# Endpoint OpenAI-compatible alternativo para um provider do catálogo
flow providers login openai --source flow --base-url https://llm.exemplo.com/v1

# Forçar o OpenCode original
flow providers --source opencode
flow providers login openrouter --source opencode
```

Para usar o popup visual, execute `flow serve flow.graph.json --workspace .`,
abra a URL impressa pelo comando e clique em **Modelos**. O mesmo popup aparece
quando o Studio é aberto pela ferramenta `flow_open` do plugin.

## Comandos, opções e parâmetros

`flow template [nome] [arquivo]` cria um grafo de exemplo (`"format": "flow"`). `nome` é opcional e
`arquivo` recebe o JSON; sem arquivo, o grafo é impresso no terminal.

`flow validate <arquivo>` valida schema, rotas, permissões e semântica sem
executar o grafo.

`flow providers [list|login|logout] [provider]` lista ou autentica providers.
As opções são `--source flow|opencode`, `--method
<nome-do-método>`, `--api-key-stdin`, `--api-key-env <variável>`, `--base-url
<url>`, `--headers '<json>'`, `--protocol auto|openai|anthropic|google`,
`--search <texto>` e `--json`. `--method` escolhe
OAuth de um host externo; as demais opções de credencial configuram o Flow.

`flow models [provider]` lista modelos. Aceita `--source
flow|opencode`, `--search <texto>` e `--json`. A referência utilizável é
sempre `<provider>/<model>`, por exemplo `openrouter/openai/gpt-5.5`.

`flow author <pedido> [arquivo]` cria ou atualiza um grafo por IA. Aceita
`--profile <id>`, `--author-exec <comando>`, `--tool-exec <toolId=comando>` e
`--playbook-exec <playbookId=comando>`.

`flow run <arquivo>` executa o grafo. Opções mais usadas:

- `--input '<json>'` ou `--input @arquivo.json`: entrada inicial;
- `--provider <provider>` e `--model <provider/model>`: override do modelo;
- `--reasoning none|low|medium|high|xhigh`: esforço de raciocínio;
- `--watch`: eventos ao vivo; `--max-steps <n>`: teto adicional de passos;
- `--simulate`: adapters simulados, sem chamada real ao provider;
- `--provider-exec <provider[:model]=comando>`, `--tool-exec
  <toolId=comando>`, `--playbook-exec <playbookId=comando>` e `--memory-exec
  <comando>`: bridges personalizados;
- `--memory-approval '<json>'` ou `@arquivo.json`: receipt de aprovação;
- `--allow-graph-tools`, `--allow-graph-runners`, `--allow-command <padrão>` e
  `--allow-runner-host <host>`: teto explícito para execução declarada pelo
  grafo.

`flow serve [arquivo]` abre a API e o Studio Web. Aceita `--host <host>`,
`--port <porta>`, `--workspace <pasta>`, `--token <token>`, `--provider-host
flow|opencode`, `--simulate` e as mesmas opções de adapters/permissões de
`run`.

`flow tui [arquivo]` abre a interface de terminal e aceita as mesmas opções de
host de `run`/`serve`. `flow --help` imprime a referência compacta instalada.

No Studio Web, o botão **Modelos** abre um catálogo visual com busca, status de
conexão, custos, limites e capabilities. Providers de API key usam o cofre local
AES-256-GCM do Flow; OAuth continua disponível por hosts opcionais. A chave não é
salva no GraphSpec, no catálogo de perfis ou em logs. Ao escolher **Usar no Flow**,
somente uma assinatura sem segredos é persistida em
`.flow-studio.model-profiles.json`. O cache e o cofre ficam em `%APPDATA%\flow`
no Windows ou em `$XDG_CONFIG_HOME/flow` nos demais sistemas; `FLOW_CONFIG_DIR`
permite mudar esse diretório.

O comando `serve` imprime a URL com um token de sessão. Comandos declarados no GraphSpec só atravessam o boundary do host com as duas autorizações: `--allow-graph-tools` e ao menos um `--allow-command <pattern>`. O mesmo teto independente vale para runners declarados no grafo: `--allow-graph-runners`, `--allow-command` para runners por processo e `--allow-runner-host` para endpoints HTTP. As permissões do GraphSpec continuam obrigatórias, mas nunca ampliam esse teto do host. Sem `--simulate` ou adapters reais, nós de IA falham fechados.

`fileRoots`, validação de `cwd` e inspeção dos argumentos reduzem a superfície acidental, mas não formam uma sandbox do sistema operacional: um processo autorizado ainda pode acessar tudo que a conta do servidor puder acessar. Execute GraphSpecs não confiáveis em container, VM ou sandbox de SO com credenciais e filesystem mínimos.

Os blocos `Context` e `Memory Write` usam por padrão o armazenamento aprovado e atômico `.flow-studio/memory.json`. A busca desse store local é textual (não vetorial). O lock por diretório é recuperável após crash; cada registro é limitado a 512 KiB, o store a 16 MiB/10.000 entradas e a retenção mantém até 20 revisões por identidade. `--memory-exec <comando>` substitui o store local por um bridge confiável — por exemplo, um serviço de memória do host — que recebe JSON por stdin com `operation: "loadContext" | "writeCandidate"`. Um host também pode fornecer `--memory-approval '<json>'` ou `--memory-approval @arquivo.json`; cada receipt inclui `graphId`/`nodeId` e, quando usados, `scopeId`/`storeId`, além de `candidateDigest`. O servidor expõe `POST /api/memory/candidate-digest` para a UI autenticada calcular o digest sem persistir o candidato. `candidate` e `approved` são estados editoriais; nenhum deles isoladamente prova aprovação.

Playbooks inline/em arquivo usam o próprio runtime. Um playbook hospedado externamente pode ser registrado com `--playbook-exec id=comando`, recebendo JSON por stdin e devolvendo o resultado estruturado por stdout. Os ids de `--tool-exec` e `--playbook-exec` também entram no catálogo enviado à autoria por IA. Processos de provider, ferramenta, playbook e memória recebem apenas um conjunto mínimo de variáveis de ambiente, sem herdar segredos arbitrários do servidor.

O runner `flow` executa providers configurados sem outro CLI. Runners `codex` e
`opencode` permanecem disponíveis e reutilizam seus logins, modelos
e sessões quando instalados. Providers com autenticação ou protocolo especializado
(por exemplo, OAuth proprietário ou alguns serviços cloud) podem continuar usando
esses adapters opcionais. `command`, MCP por comando e HTTP/worker autorizado
continuam disponíveis para integrações próprias.

## Schedules, dialogs, secrets, templates and packaging

The commands below were added with schedules, dialogs and `flow pack`. Running a command without its arguments prints
its usage; `flow` alone prints every command.

- `flow templates [--json]` lists the shipped templates (news monitor, study notes from a PDF, review of local code
  changes); `flow template <template-id> [file]` writes one as a graph in the current language. `flow template [name]
  [file]` with any other name still writes the blank template.
- `flow presets list [graph] [--json] | save <name> [graph] --input <json|@file> | delete <name> [graph]` keeps named
  inputs for a graph's Entry, offered by the Studio's New run dialog and by schedule triggers (`inputPreset`).
- `flow answer <runId> --action <id> [--data <json|@file>] [--set path=value ...] [--json @answer.json | --json]
  [--workspace <folder>]` answers a waiting dialog from a script. The first answer from any channel (Studio, packaged
  app, Telegram, terminal) wins. `--json` alone prints only `{ runId, status, answer }`; a refused answer prints
  `{ runId, status: "invalid", errors }`, writes the field errors to standard error and exits with 1.
- `flow secrets set <name> [--value-env <variable>] | list [--json] | delete <name>` manages the Flow vault
  (`secrets.vault.json` in the Flow config directory, encrypted). `set` reads the value from standard input; graphs and
  settings refer to secrets by name only.
- `flow daemon run | install [--autostart] | uninstall | status [--json] | pause | resume | register <path> | forget
  <path> | log [--count <lines>]` controls the per-user background service that runs every schedule. `install
  --autostart` adds it to the current user's Run key.
- `flow schedule list [--json] | enable <graph> <trigger> | disable <graph> <trigger> | next <graph> <trigger> [--count
  5] [--json]` shows and toggles a graph's triggers and their next runs.
- `flow pack <graph.json> --name "<App name>" [--installer | --portable] [--runtime embedded|shared] [--icon <id|file.svg>]
  [--autostart] [--context-menu .pdf,.txt] [--out ./dist] [--dry-run] [--json]` turns a flow into a Windows app.
  Secrets are never packed: the app asks for them on first run.

New HTTP routes of `flow serve` (same token and origin rules as the others): `/api/graphs`, `/api/presets`,
`/api/schedule` (`/pause`, `/resume`, `/run-now`), `/api/runs/{id}/answer`, `/api/connectors`, `/api/settings/channels`,
`/api/templates`, `/api/explain`, `/api/rules/compile`, `/api/pack` and `/api/secrets`.

Workspace MCP servers live in `.flow-studio/mcp.json`; Data block collections in `.flow-studio/data/flow.sqlite`
(Node.js 24 or later, built-in `node:sqlite`). Messages follow the system language, or `FLOW_LOCALE=en|pt-BR`.

## Flow 2.0: format marker, runs, inbox, templates, language and dialog inputs

**Format marker.** Every file Flow writes carries an unversioned `format` field: `flow` for graphs, `flow-run` for run
records, `flow-run-summary` for run summaries, `flow-memory` for the memory store, `flow-provider-catalog` for the
provider catalog, `flow-model-profiles` for model profiles and `flow-template` for template manifests. `flow validate`
reports a graph without `"format": "flow"`; a file with another marker is skipped by listings and refused by the
operation that needs it, with one message, and is never changed. Earlier formats are not converted: run history written
by 1.x is not read. `GET /api/health` answers `version` and `format`.

**Runs, Needs you and Templates.** The Studio has three screens for them, and every operation also works from the
terminal without prompts, with `--json` for scripts and agents:

- `flow runs [--status running,waiting,completed,failed,cancelled] [--flow <id>] [--origin manual|schedule|api]
  [--from <iso>] [--to <iso>] [--search <text>] [--limit 50] [--cursor <c>] [--json] [--workspace <folder>]` lists run
  summaries, newest first, with the counts per status; `GET /api/run-summaries` answers the same page (query `status`,
  `flow`, `origin`, `from`, `to`, `q`, `limit`, `cursor`). A run started from the Studio or `flow run` is `manual`, one
  started by the daemon is `schedule`, and one started over HTTP by another client is `api`.
- `flow inbox [--json] [--workspace <folder>]` and `GET /api/inbox` list every dialog and gate waiting for a person
  (`{ ok, items, total }`, due items first, then the oldest); answer them with `flow answer` or the answer and resume
  routes.
- `flow template save <graph> --name <name> [--description <text>] [--icon <name>] [--tags <a,b>] [--files <a,b>]
  [--presets <a,b>] [--connectors <a,b>] [--json]` saves a flow as a personal template in the user library
  (`templates/` in the Flow config directory, moved with `FLOW_CONFIG_DIR`).
- `flow template export <template-id> [file] [--json]` writes the template as one zip file (never over an existing
  file); `flow template import <file|https link> [--json]` adds a zip to the library; `flow template inspect
  <template-id|file> [--json]` shows what a template or a zip contains without adding it; `flow template delete
  <template-id> [--json]` removes a personal template; `flow templates [--json]` lists shipped and personal templates.
- `flow template <template-id> [file] [--inspected] [--json]` writes a graph from a template and its files into the
  workspace, keeping every file that already exists.

**Template sharing.** A template package is a zip with a `flow-template` manifest that hashes every entry. Import is
inert: nothing runs, no connector is registered, nothing is written into a workspace, and an archive with an entry
outside its folder, too many or too large entries, a missing or foreign manifest, a hash mismatch or an invalid graph is
refused before anything is written. Links must be `https`. An imported template prints its inspection (commands, hosts,
connectors, secret names, files and schedule) and is refused until that inspection is confirmed: in the terminal with
`--inspected` on its first use, in the Studio with "I have read this, use it". Secrets travel by name only.

**Language.** The Studio sends its language with every request (`Accept-Language`); `flow serve` answers each request
in the first supported language of that header (English or Brazilian Portuguese), and a run keeps the language it
started with, also after a resume. CLI output, the daemon and Telegram use the process language: the system language,
or `FLOW_LOCALE=en|pt-BR`.

**Dialog inputs.** Two rules hold for every input with predefined values. A multiple-choice input has a select-all
control of its own: it marks or clears every option and turns off when one option is cleared; "all" is never an option
beside the others. A choice input (`ChoicePicker`) also accepts a value the person types, by default; the author turns
that off for one input with `"acceptTypedValue": false`, and then a value outside the options is refused with a field
error. A typed value is not blank and has at most 200 characters. The answer keeps every value in `data` and lists the
typed ones in `typed` (for example `{ "channel": ["Podcast"] }`), so later steps can tell them from listed ones. In the
terminal, pass typed values with `flow answer --data`; on Telegram, "Other…" asks for a reply that becomes the typed
value.

## Flow 2.1: triggers, webhooks, tunnel, error handling and AI tasks

**Trigger kinds.** A graph's `triggers` list holds triggers of eight kinds, each with `id`, `enabled`, `overlap`
(`skip`, `queue` or `cancel`), `mode` (`real` or `simulate`) and optional `inputPreset`, `budget` and `notifyOn`:
`schedule`, `webhook` (`webhook: { secret, check: token|hmac-sha256, header?, prefix?, encoding?, methods? }`),
`folder` (`folder: { path, pattern?, includeExisting?, moveWhenDone?, recursive? }`; a file starts a run once it is
stable, and `moveWhenDone` moves it to `processed/` or `failed/`), `run` (`run: { graph, statuses? }`, the end of
another flow's run; a loop stops after one round), `email` (IMAP: `email: { host, port, secure, user, passwordSecret,
mailbox?, from?, subject?, markRead? }`; attachments are saved under `.flow-studio/inbox/`), `git` (`git: { repository,
branch }`, new commits), `logon` (once per logon, when the daemon starts with `--logon`, as its autostart entry does)
and `telegram` (`telegram: { command? }`, the bot command `/run <command> [text]`; `/flows` lists them). The per-user
daemon handles every kind. The event becomes `input.event` of the run, and the run's origin in `flow runs` and the Runs
screen is the trigger kind with the trigger id and a one-line event summary.

- `flow triggers list [--json] | add <graph> --trigger <json|@file> | enable|disable|remove <graph> <trigger> | test
  <graph> <trigger> [--event <json|@file>] [--json] | url <graph> <trigger> [--json]` lists and edits the triggers of
  every kind. `test` starts a Test run with a sample event of the trigger's kind (or `--event`); `url` prints
  `{ localUrl, path, check, header }` of a webhook trigger.
- `flow runs --origin manual|api|failure|schedule|webhook|folder|run|email|git|logon|telegram` filters runs by origin.
- `flow daemon settings [--webhook-port <port>] [--json]` shows or changes the per-user daemon settings
  (`daemon-settings.json` in the Flow config directory; the webhook port is 4785 by default). The Studio's background
  service card changes the same port (`POST /api/schedule/settings`); a running daemon uses it after a restart.
- Logon triggers fire when the daemon starts at sign-in: through its autostart entry, or through a packaged app started
  at sign-in. An autostart entry written by 2.0 lacks `--logon`: run `flow daemon install --autostart` once after
  upgrading.

**Webhook address and secrets.** The daemon's webhook listener binds only to `127.0.0.1`. A webhook trigger answers at
`http://127.0.0.1:<port>/hooks/<workspace id>/<graph id>/<trigger id>`; the workspace id is the first 12 hex characters
of a SHA-256 of the workspace folder's path, so **moving a workspace folder changes its webhook addresses**. The trigger
names a vault secret (`flow secrets set <name>`), never its value. With `check: token` the caller sends the secret in the
`X-Flow-Token` header (or `header`), or the `token` query parameter; with `check: hmac-sha256` it sends the HMAC-SHA256
of the raw body, keyed by the secret, in `header`, after an optional `prefix` (such as `sha256=`), in `hex` or
`base64`. The answers are 202 with the run id (or queued), 401 for a wrong secret (recorded as refused, without the
secret), 404, 405, 413 past 1 MB, 429 when the overlap rule skips or the queue is full, 503 while paused or when the
secret is missing, and 400 for a body that is not valid JSON. Headers carrying the secret never reach the run.

**Receive from the internet.** `flow tunnel status|start|stop [--way agent|sdk] [--json]`, the Studio's Receive from
the internet card on the Triggers tab, and `GET /api/tunnel` (`POST /api/tunnel/start|stop|way`) expose only the
webhook listener through ngrok and show the public address of each webhook. The way is the installed ngrok agent
(found on the PATH or in its usual install folders) or the ngrok SDK with the token saved in the vault as
`NGROK_AUTHTOKEN`; the choice is kept per user in `daemon-settings.json`, and the tunnel opens again when the daemon
starts.

**Error handling.** One `onError` per node: `{ retry?: { times, delayMs, backoff?: fixed|exponential }, then?:
stop|continue|goto, goto?, output? }`. Retries emit `node.retry`; `continue` deep-merges `output` into the state and
follows the node's edges; `goto` moves to the named node with `error { message, nodeId, attempts }` in the state; both
emit `node.handled`. Cancellation, pauses and run limits are never handled. A node with a mutating effect may retry only
with an idempotency key. One `onFailure` per graph: `{ notify?, email?: { to }, startFlow? }` notifies, sends e-mail and
starts another flow of the workspace with the failed run as `input.event` (origin `failure`); a run started by a
failure starts no further flow. `retries`, `retryDelayMs` and `continueOnError` are no longer part of the format.

**AI tasks.** The editor's palette has an AI tasks group of ready agent steps: Summarize (length), Translate (language),
Classify (2 to 12 categories, with a router by category), and Write and run code, Browse the web and Process media,
which declare `needs` (`code`, `browser`, `media`); `flow validate` warns when such a node's runner is neither Codex nor
OpenCode.

## Flow 2.2: jgenui dialogs and panels, tool calling, generated screens, home screen and documents

**Dialogs and panels in the Studio's look.** Dialogs and panels are A2UI surfaces of the open jgenui base catalog
(`jgenui-base@0.1.0`), validated by `@jgenui/core`, drawn in the Studio by `@jgenui/react` and the jgenui kit, and
played as text on Telegram and in the terminal by `@jgenui/text`. They use one theme, built from the Studio's own
tokens, so they look like the Studio and follow its light or dark mode; a packaged app carries the same theme and follows
the system's mode. There is no theme setting. Bindings are `{ "@path": "/key" }` and function calls
`{ "@call": "name", "args": { ... } }`, and every bound key is declared in the surface's `dataModel`. Every ChoicePicker
declares its `variant`: `mutuallyExclusive` (one option) or `multipleSelection` (several); `flow validate` and the
server refuse a ChoicePicker without it. The select-all control and typed values (`acceptTypedValue`) work as before.

**Panels.** A Panel node (`panel: { title, surface, data?, channels? }`, `data` naming state paths of rows) shows a
table, chart or KPI screen without waiting; a later Panel node with the same id updates it. A run keeps its panels as
`panel.shown` events: the run view's Panels tab, a packaged app's panel window and `flow panels <runId> [--json]` show
the last one of each.

**Tool calling.** Agent steps on Flow's providers (OpenAI-compatible, OpenAI Responses, Anthropic and Google) call
tools natively and loop until the model answers, at most `maxToolCalls` calls per step (20 by default). An agent node
lists its tools in `agentTools` (`[{ "use": "http" }, { "use": "database", "config": { "engine": "sqlite", ... } }]`,
where `config` fixes fields the model may not change): the blocks with a tool form (`http`, `data`, `chart`, `notify`,
`documents`, `extract`, `generate_document`, `knowledge`, `database`), the tools of the workspace's MCP connectors,
and `ask_person` and `show_panel`. Each tool runs its block's code with the graph's permissions; a tool that changes
something also needs `tool:mutate` and is never retried automatically; a refused call goes back to the model as the
tool's result. Steps on Codex and OpenCode keep the tools of their own harness. `flow tools list [--server <id>]
[--json]` (and `GET /api/agent-tools`) lists what an agent may list.

**Generated screens.** With `ui:generate` in the graph's permissions, `ask_person` (`{ title, message?, surface }` or
`{ title, describe }`) asks a person through a form the model builds and waits in Needs you, on Telegram and in the
terminal like a declared dialog; `show_panel` (`{ title, surface, data? }`) shows a panel without waiting. The engine
validates each surface against the catalog and its limits before anyone sees it, and an invalid one goes back to the
model with the problems. A run generates at most 5 screens (`budget.maxGeneratedScreens`).
`flow screens keep <runId> <useId> [--json]` (the run view's Keep this screen, `POST /api/screens/keep`) inserts a
generated screen into the graph as a declared Dialog or Panel node after the agent step;
`flow screens generate --kind dialog|dashboard --describe <text> --model <provider/model> [--json]` builds a screen from
a description.

**Home screen and the Pack assistant.** The Pack wizard's assistant builds an app's home screen from a plain
description; it may read only the flow's last run (`flow-last-run`). The same works from the terminal:
`flow pack home-screen <graph.json> --message <text> --model <provider/model> [--recipe <home.json>] [--json]` prints
`{ recipe }`, and `flow pack <graph.json> ... --home-screen <home.json>` freezes it into the package
(`workspace/.flow-studio/app/home.json`, `options.home` in the manifest). The packaged app opens on it, `GET /api/app`
answers it, and the app's self-test reports its title as `homeScreen`.

**Documents and data blocks.** No block does OCR.

- **Documents** (`documents: { operation: read|convert, path, to?, target?, sheet?, outputPath }`) reads pdf (text per
  page), docx (text and tables), xlsx (sheets), csv, md, txt and html inside the file roots, and converts md or html to
  pdf or docx, xlsx to csv and csv to xlsx. `flow documents read <path> [--sheet <name>] [--json]`,
  `flow documents convert <path> --to <pdf|docx|csv|xlsx> [--target <path>] [--sheet <name>] [--json]`.
- **Extract** (`extract: { schema, from, threshold?, review?, provider, outputPath }`) asks a model for the fields of a
  JSON Schema (strings, dates, numbers, integers, booleans, enums) from a text or a document read by Documents, with a
  confidence for each; fields under `threshold` wait in Needs you, prefilled, and the answer is merged into
  `{ fields, confidence, reviewed, corrected }`.
- **Generate document** (`generateDocument: { format: pdf|docx|pptx|xlsx, template? | templatePath? | sheets?, target,
  outputPath }`) fills a Markdown template from the state (pdf, docx, pptx with one slide per `##` heading) or writes
  rows of the state as Excel sheets. A Markdown image (`![chart]({{charts.main.png}})`, or any PNG or JPEG inside the
  file roots) is embedded in PDF, Word and PowerPoint. `flow documents generate --format <pdf|docx|xlsx|pptx> (--template <file.md> |
  --sheets <json|@file>) --target <path> [--data <json|@file>] [--json]`.
- **Knowledge** (`knowledge: { operation: index|ask, index, folder?, patterns?, question?, limit?, embeddings?,
  outputPath }`) indexes a folder into
  `.flow-studio/knowledge/<index>.sqlite` (full-text search, plus the provider's embeddings when it has them) and
  answers with the passages found. `flow knowledge index <name> --folder <folder> [--pattern <glob>]...
  [--embeddings <provider>/<model>] [--json]`, `flow knowledge ask <name> <question> [--limit <n>] [--json]`.
- **Database** (`database: { engine: sqlite|postgres|sqlserver|mysql, connection, statement, params?, changesData?,
  rowLimit?, outputPath }`) runs one statement with named parameters (`:name`, mapped to state paths); SQLite files stay
  inside the file roots, server passwords are vault names (`passwordSecret`). It only reads unless `changesData` is
  true, which needs `tool:write` and records the change as a write effect; at most `rowLimit` rows (1000 by default,
  up to 100000). `connection.ssl: true` encrypts the connection without verifying the server certificate.
  `flow database query --engine <engine> --connection <json|@file> --statement <sql>
  [--params <json|@file>] [--changes-data] [--row-limit <n>] [--json]`.

## Host-owned production and visual review

Opt-in library modules are available to trusted hosts. They are not enabled by
putting a tool name or a `ready: true` flag in an untrusted GraphSpec:

- `flow-studio-cli/lib/production-loop.js` exports `runProductionQueue`.
  A trusted host supplies prepare/produce/freeze/verifyFrozen/review callbacks.
  Each revision runs through the actual Flow engine, with effect receipts and a
  Fork/Join-all for the two reviewers. The producer invocation is a command
  effect with write-ahead persistence. A known, completed technical failure may
  return `ProductionCorrection` for another revision without fabricated scores.
- `flow-studio-shared` exports `validateProductionReview` and its types.
  Acceptance requires two assigned reviewers with distinct sessions/invocations,
  matching scope/revision/manifest and evidence, ten criteria of ten points each,
  total 100 and no outstanding findings or missing verification. A host must
  rehash the files before review and approval; these checks do not prove semantic
  honesty of an arbitrary model response.

The queue uses an exclusive writer lock and atomic state replacement. Approval
and cursor advancement share one state update. REVISE retains the current asset;
WAIT or an ambiguous effect never silently advances or replays. Session budgets
pause work without approving it. Locks are not stolen, including stale locks.
The owner must explicitly reconcile interrupted work before resuming.

Hosts that require reviewers initialized before modeling can supply the optional
`enrollReviewer(role, args)` callback. The engine runs both read-only setup calls
in a Fork/Join before the producer, validates distinct transport identities and
the scope/rubric, and preserves the first validated pair across revisions.
Setup receipts describe registered, idle reviewers, not asset grades or imaginary
continuously running workers. Later grading uses fresh independent invocations
linked to the original enrollment/model and complete role-specific history.
Removing enrollment after it has been enabled cannot bypass that contract.

For work spanning multiple invocations, `produce` may return host-verified
`ProductionProgress` (`status: "IN_PROGRESS"`) with its native invocation/session
and a new checkpoint file descriptor. An explicit read-only `verifyProgress`
callback is required: the host must verify actual completion, file hashes and
preservation, not trust a model's progress claim. Only a literal successful
verification continues the SAME asset in another revision, without freezing or
grading the incomplete family. Checkpoints, pending work and the original
reviewer enrollments remain in history. Progress can never produce ACCEPT or
advance an asset; missing proof, reused identities or an ambiguous result wait.

`retryProductionPreparation` is a narrow host-only reconciliation API for a
completed, read-only preparation that returned BLOCKED. It requires the expected
run ID, catalog hash and an audit reason, rechecks the original receipts under
queue/run locks, and only then permits a new preparation call. Existing run
leases are rejected without stale recovery. It never retries production, freeze
or review effects, changes grades, advances an asset, or rewrites the old run.
Other waiting/ambiguous states still require operation-specific reconciliation.

These modules are not an OS sandbox or Blender rollback facility. Only the host
may issue trusted receipts or write queue/approval records. Keep evidence immutable
while it is read, protect control files from producers, and
serialize all access to the shared Blender scene. A declared vision capability
or successful checkpoint test is not a substitute for a real image/MCP probe.
