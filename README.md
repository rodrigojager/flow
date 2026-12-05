# Flow

Flow runs graphs of AI agents on your own machine. A flow is a GraphSpec file (`"format": "flow"`) that you build in the
Studio, with AI authoring or from a template, and run by hand, from the terminal or on a schedule. It ships as a
standalone CLI (`flow`) with a TUI, a local HTTP API and the Studio web app, plus a plugin for OpenCode. Neither
OpenCode nor Codex is needed to configure providers and models.

[Português (Brasil)](#português-brasil)

## Highlights

- **Studio**: a Flows home with every flow of the workspace (input kind, trigger, last and next run), an editor with a
  grouped palette and per-block inspectors, a run view with live state on the canvas, a Triggers tab and a Pack wizard.
  Three screens follow the work: **Runs** (every run of the workspace, with counts, filters by status, flow, origin and
  period, search, Replay and Cancel), **Needs you** (every dialog and gate waiting for a person, due ones first, answered
  in place; the menu shows how many wait) and **Templates** (shipped and personal templates, with preview, use, export
  and import). A flow starts from the AI box, a template or **New blank flow** (Start → End, built block by block); a
  draft is saved to a new file, never over an existing flow.
- **Inside Orca**: the Orca plugin in `flow-studio-orca-plugin/` opens the Studio in an Orca browser tab (status bar
  item **Flow**, or "Flow: Open Studio"), with the **Orca** look (Orca's colors, corners and font). The look is also in
  Settings, or `?skin=orca`.
- **Language**: the Studio and the server speak English and Brazilian Portuguese. The Studio uses the language chosen in
  Settings (the system language the first time) and sends it with
  every request (`Accept-Language`); the server answers in it, and a run keeps the language it started with, also after
  a resume. The CLI, the daemon and Telegram use the system language, or `FLOW_LOCALE=en|pt-BR`.
- **Shareable templates**: any flow becomes a personal template (Save as template in the editor, or
  `flow template save`), kept in the user library (`templates/` in the Flow config directory). A template travels as one
  zip file through any repository or chat: Export, then Import from a file, a dropped file or an `https` link. Import is
  inert: nothing runs, no connector is registered and nothing is written into a workspace; an imported template shows
  what it contains (commands, hosts, connectors, secret names, files, schedule) and is used only after that inspection
  is confirmed.
- **One format marker**: every file Flow writes says what it is with an unversioned `format` field: `flow` (graphs),
  `flow-run`, `flow-run-summary`, `flow-memory`, `flow-provider-catalog`, `flow-model-profiles` and `flow-template`. A
  file with another marker is skipped by listings and refused by the operation that needs it, with one message; there is
  no conversion of earlier formats, so run history written by 1.x is not read.
- **Runs by hand or on a schedule**: one click, a prompt box or a form generated from the Entry fields, with saved
  presets; schedules (every N minutes, hourly, daily, weekdays, weekly, monthly or cron, with a time window and time
  zone) run by `flow daemon`, a per-user background service that starts with Windows.
- **Triggers**: besides schedules, a flow starts from a webhook, a file dropped in a folder, the end of another flow's
  run, a new e-mail, a new commit on a git branch, the user's logon or a Telegram command (`/run <command>`). The
  daemon handles every kind; the event reaches the run as `input.event`, and the Runs screen shows its origin. Webhooks
  arrive at `http://127.0.0.1:4785/hooks/<workspace id>/<graph id>/<trigger id>` on the daemon's loopback listener and
  are checked with a token or an HMAC-SHA256 signature whose key is a vault secret named by the trigger. The workspace
  id is derived from the folder's path, so **moving a workspace folder changes its webhook addresses**. The Triggers
  tab's **Receive from the internet** card (or `flow tunnel`) exposes only that listener through ngrok, with the
  installed ngrok agent or the ngrok SDK and an `NGROK_AUTHTOKEN` saved in the vault.
- **Error handling**: every node may have one `onError` (retry a number of times with a fixed or exponential delay,
  then stop, continue with a default output, or go to another node with the error in the state), and every flow one
  `onFailure` (notify, e-mail, or start another flow with the failed run as `input.event`). The run view marks retried,
  continued and routed steps.
- **AI tasks**: a palette group of ready agent steps (Summarize, Translate, Classify, Write and run code, Browse the
  web, Process media); the last three need a Codex or OpenCode runner.
- **Blocks**: the 19 original blocks (agents, routers, gates, parallel work, memory and more) plus HTTP request, RSS,
  Data (collections kept between runs), Chart (SVG, PNG and HTML), Notify (Windows, Telegram, e-mail) and MCP tool
  connectors from a curated catalog.
- **Dialogs declared in the flow**: Form and Review steps with buttons, choices, text, numbers, dates and files, and
  viewers for text, images, tables, charts, diffs and PDFs. A person answers in the Studio, in a packaged app's window,
  on Telegram or in the terminal; the first answer wins and every answer is audited. Two rules hold for every input
  with predefined values: a multiple-choice input has its own select-all control (it marks or clears every option and
  turns off when one option is cleared), and a choice input also accepts a value the person types (on Telegram,
  "Other…"), unless the author turns that off for the input (`acceptTypedValue: false`). The answer lists the typed
  values under `typed`, so later steps can tell them from listed ones.
- **Dialogs and panels in the Studio's look**: dialogs and panels are screens of the open jgenui catalog, drawn by its
  renderer in one theme built from the Studio's own colors, so they look like the Studio and follow its light or dark
  mode; a packaged app carries the same theme and follows the system's mode. There is no theme to choose. Every
  ChoicePicker of a dialog declares its `variant`: `mutuallyExclusive` for one option or `multipleSelection` for
  several (a ChoicePicker without it is refused). A **Panel** step shows a table, chart or KPI screen built from the
  state without waiting; a later Panel step with the same id updates it. Panels appear in the run view's Panels tab and
  in a packaged app's panel window.
- **Tool calling**: agent steps on Flow's own providers (OpenAI-compatible, OpenAI Responses, Anthropic and Google) call
  tools natively, in a loop that sends results back until the model answers (at most 20 calls per step by default,
  `maxToolCalls`). An agent lists its tools (`agentTools`): blocks that have a tool form (HTTP, Data, Chart, Notify,
  Documents, Extract, Generate document, Knowledge, Database), the tools of the workspace's MCP connectors, and
  `ask_person` and `show_panel`. A tool runs the same code and permission checks as its block; a tool that changes
  something needs `tool:mutate` besides its block's permission and is never retried automatically. Codex and OpenCode
  steps keep their own tools.
- **Generated screens**: with the permission `ui:generate`, an agent may ask a person through a form it builds
  (`ask_person`, which waits in Needs you like a declared dialog) or show a panel it builds (`show_panel`). Flow
  validates every generated screen against the catalog before anyone sees it, and a run may generate up to 5 screens
  (`budget.maxGeneratedScreens`). A generated screen worth keeping becomes a declared step of the flow with one click
  (Keep this screen) or `flow screens keep`.
- **Documents and data blocks**: **Documents** reads PDF, Word, Excel, CSV, Markdown, text and HTML files (no OCR: a
  scanned page reads as empty text with a warning) and converts Markdown or HTML to PDF or Word and CSV to Excel and
  back; **Extract** asks a model for the fields of a JSON Schema with a confidence for each, and fields under a
  threshold wait in Needs you for a person to check them; **Generate document** writes PDF, Word and PowerPoint files
  from a Markdown template (a Markdown image, such as a chart drawn by the Chart block, is embedded as a picture) and
  Excel workbooks from rows of the state; **Knowledge** indexes a folder of documents
  (full-text search, plus the provider's embeddings when it has them) and answers questions with the passages found;
  **Database** runs one statement with named parameters on SQLite, PostgreSQL, SQL Server or MySQL, only reading
  unless the step is marked `changesData`, with passwords kept as vault names.
- **App home screen**: the Pack wizard's assistant builds a home screen for a packaged app from a plain description
  (it reads the flow's last run); the app opens on it, and the Studio is one link away.
- **Ease of use**: "What do you want to automate?" (AI authoring), templates (news monitor, study notes from a PDF,
  review of local code changes), a no-code rule builder for conditions, and "Explain this flow".
- **`flow pack`**: turns a flow into a Windows app, as an installer or a portable `.exe`, with a name, an icon, a tray
  menu, start with Windows and notifications. Keys never travel inside the package; the app asks for them on first run.
- **Control**: gates, budgets, checkpoints, replay and idempotent effects; a provider catalog (from Models.dev) and an
  encrypted local vault for API keys and other secrets; native OpenAI-compatible, OpenAI Responses, Anthropic and
  Google APIs, and optional use of the OpenCode logins, models and sessions.

## Install for development

Flow needs Node.js 24 or later.

```powershell
npm install
npm run build
npm link --workspace flow-studio-cli
npm link --workspace flow-studio-opencode
flow --version
```

`flow pack` also needs the tray host template, built once with Rust: `npm run build:host`.

## First commands

```powershell
flow template news-monitor                  # a flow from a template (flow templates lists them)
flow validate news-monitor.graph.json
flow providers login openrouter             # or: flow providers, flow models openrouter --search gpt
flow serve news-monitor.graph.json          # the Studio and the local API
flow run news-monitor.graph.json --simulate # asks for missing declared inputs in the terminal
flow tui news-monitor.graph.json
```

Schedules, dialogs, secrets and packaging:

```powershell
flow schedule list                          # schedules, next runs and history; schedule next|enable|disable
flow triggers list --json                   # every trigger kind; triggers add|enable|disable|remove|test|url
flow triggers url orders order-hook         # the local webhook address and the header that carries the token
flow tunnel start                           # expose the webhook listener through ngrok; tunnel status|stop
flow daemon install --autostart             # the background service, started with Windows
flow daemon status                          # also: daemon pause|resume|log|uninstall
flow runs --status waiting --json           # the runs list; flow inbox --json lists what waits for a person
flow answer <runId> --action approve --data '{"channel":["Podcast"]}' --json   # answer a waiting dialog from a script
flow template save notes.graph.json --name "Study notes"   # then: template export <id>, template import <zip|https link>
flow template inspect <id|zip> --json     # what a template runs, calls and brings; flow template delete <id> removes one
flow secrets set TELEGRAM_BOT               # the value is read from standard input, never from the command line
flow presets save chapter-1 notes.graph.json --input '{"pdf":"books/chapter-1.pdf"}'
flow pack news-monitor.graph.json --name "News Monitor" --icon newspaper --portable
```

Documents, data, tools and screens:

```powershell
flow documents read invoices/march.pdf --json          # text, pages, tables or rows of a document
flow documents convert notes.md --to pdf               # also html to pdf or docx, xlsx to csv, csv to xlsx
flow documents generate --format xlsx --sheets @sheets.json --data @rows.json --target out/sales.xlsx
flow knowledge index manuals --folder docs/manuals     # then: flow knowledge ask manuals "How do I reset it?"
flow database query --engine sqlite --connection '{"file":"data/sales.sqlite"}' --statement "select count(*) as n from orders" --json
flow tools list --json                                 # every tool an agent may list in agentTools
flow panels <runId> --json                             # the panels a run showed
flow screens keep <runId> <useId>                      # keep a generated screen as a step of the flow
flow pack home-screen news-monitor.graph.json --message "Today's news as a table" --model openai/gpt-5-mini > home.json
flow pack news-monitor.graph.json --name "News Monitor" --home-screen home.json --portable
```

Telegram notifications and answers use a bot of your own: store its token with `flow secrets set` and set the chat id
in the Studio or with `POST /api/settings/channels` (`{ "telegram": { "botSecret": "TELEGRAM_BOT", "chatId": "..." } }`). MCP servers of a workspace live in
`.flow-studio/mcp.json`; the Studio's Connectors screen adds catalog entries after you confirm the command they run.

Flow works on its own with `--source flow`. When OpenCode is available, its catalog and login methods are merged
automatically, or chosen with `--source opencode`.

See the [CLI reference](flow-studio-cli/README.md) and the
[OpenCode plugin guide](flow-studio-opencode-controller/README.md).

## Packages

- `flow-studio-cli` (`flow-studio-cli/`): CLI, TUI, local API, schedule daemon and `flow pack`.
- `flow-studio-web` (`flow-studio-web/`): the Studio (React, React Flow), served by `flow serve`.
- `flow-studio-shared` (`flow-studio-shared/`): types, validation, authoring, messages and the shared engine.
- `flow-studio-opencode` (`flow-studio-opencode-controller/`): plugin and controller for OpenCode.
- `flow-studio-host/`: the Tauri tray host that `flow pack` turns into an app.
- `flow-studio-orca-plugin/`: the Orca plugin that opens the Studio in an Orca tab (not an npm workspace; Orca loads it
  as written).

## Tests

```powershell
npm test
orca plugin test flow-studio-orca-plugin   # the Orca plugin's tests, run by Orca's own test runner
```

`flow-studio-cli/test/news-monitor.e2e.test.js` is the end-to-end proof: the news-monitor template runs simulated under
the daemon with a fake clock, against a fake RSS server and a fake Telegram Bot API; one run is answered on Telegram and
one through the API, the chart and notifications are checked, seen items are filtered, and the packed portable app
passes its self-test. `flow-studio-cli/test/template-to-inbox.e2e.test.js` proves template sharing end to end: a flow
with a dialog is saved as a template and exported in one workspace and user library, imported and used in another, run
through `flow serve`, found waiting in the inbox, answered with a typed value and found finished in the runs list.
`flow-studio-cli/test/webhook-chain.e2e.test.js` proves triggers and error handling together: a signed webhook starts a
flow whose flaky HTTP step is retried and whose failing step is routed to a recovery step, the run is listed with its
webhook origin, and its end starts a second flow through a run trigger.
`flow-studio-cli/test/invoice-flow.e2e.test.js` proves the document and data blocks together: an invoice PDF dropped
in a watched folder is read, its fields are extracted by a model, the uncertain one is checked in the inbox, the
invoice is written to an Excel workbook and inserted into SQLite, and an agent shows it in a generated panel. The
Studio is tested with Vitest (`npm test --workspace flow-studio-web`) and Playwright (`npx playwright test` inside
`flow-studio-web`).

The provider catalog snapshot is renewed with:

```powershell
npm run catalog:update --workspace flow-studio-cli
```

## Português (Brasil)

O Flow executa grafos de agentes de IA na sua própria máquina. Um fluxo é um arquivo GraphSpec (`"format": "flow"`) que
você monta no Studio, com a criação por IA ou a partir de um modelo, e executa à mão, pelo terminal ou por agendamento.
Ele vem como um CLI autônomo (`flow`) com TUI, API HTTP local e o Studio web, além de um plugin para o OpenCode.
Nem o OpenCode nem o Codex são necessários para configurar providers e modelos.

- **Studio**: lista de fluxos do workspace (tipo de entrada, gatilho, última e próxima execução), editor com paleta
  agrupada e inspetor por bloco, execução com estado ao vivo no canvas, aba Gatilhos e assistente de empacotamento. Três
  telas acompanham o trabalho: **Execuções** (todas as execuções do workspace, com contagens, filtros por status, fluxo,
  origem e período, busca, Repetir e Cancelar), **Precisa de você** (todo diálogo e gate esperando uma pessoa, os com
  prazo primeiro, respondidos ali mesmo; o menu mostra quantos esperam) e **Templates** (templates incluídos e pessoais,
  com prévia, uso, exportação e importação). Um fluxo começa pela caixa de IA, por um template ou por **Novo fluxo em
  branco** (Início → Fim, montado bloco a bloco); um rascunho é salvo num arquivo novo, nunca por cima de um fluxo.
- **Dentro do Orca**: o plugin do Orca em `flow-studio-orca-plugin/` abre o Studio numa aba do navegador do Orca (item
  **Flow** da barra de status, ou "Flow: Open Studio"), com o visual **Orca** (cores, cantos e fonte do Orca). O visual
  também está em Configurações, ou em `?skin=orca`.
- **Idioma**: o Studio e o servidor falam inglês e português do Brasil. O Studio usa o idioma escolhido em
  Configurações (na primeira vez, o do sistema) e o envia em cada requisição
  (`Accept-Language`); o servidor responde nele, e uma execução mantém o idioma com que começou, inclusive depois de
  retomada. O CLI, o daemon e o Telegram usam o idioma do sistema, ou `FLOW_LOCALE=en|pt-BR`.
- **Templates compartilháveis**: qualquer fluxo vira um template pessoal (Salvar como template no editor, ou
  `flow template save`), guardado na biblioteca do usuário (`templates/` no diretório de configuração do Flow). Um
  template viaja como um único arquivo zip por qualquer repositório ou conversa: Exportar, depois Importar de um arquivo,
  de um arquivo solto na tela ou de um link `https`. A importação é inerte: nada é executado, nenhum conector é
  registrado e nada é escrito em um workspace; um template importado mostra o que contém (comandos, hosts, conectores,
  nomes de segredos, arquivos, agendamento) e só é usado depois que essa inspeção é confirmada.
- **Um marcador de formato**: todo arquivo que o Flow escreve diz o que é com um campo `format` sem versão: `flow`
  (grafos), `flow-run`, `flow-run-summary`, `flow-memory`, `flow-provider-catalog`, `flow-model-profiles` e
  `flow-template`. Um arquivo com outro marcador é ignorado pelas listagens e recusado pela operação que precisa dele,
  com uma mensagem; não há conversão de formatos anteriores, então o histórico de execuções gravado pela 1.x não é lido.
- **Execução manual ou agendada**: um clique, caixa de prompt ou formulário gerado dos campos da Entrada, com presets
  salvos; agendamentos (a cada N minutos, de hora em hora, diário, dias úteis, semanal, mensal ou cron, com janela de
  horário e fuso) executados pelo `flow daemon`, um serviço em segundo plano por usuário que inicia com o Windows.
- **Gatilhos**: além de agendamentos, um fluxo começa por um webhook, um arquivo colocado numa pasta, o fim de uma
  execução de outro fluxo, um e-mail novo, um commit novo num branch git, o logon do usuário ou um comando do Telegram
  (`/run <comando>`). O daemon cuida de todos os tipos; o evento chega à execução como `input.event`, e a tela
  Execuções mostra a origem. Webhooks chegam em `http://127.0.0.1:4785/hooks/<id do workspace>/<id do grafo>/<id do
  gatilho>`, no receptor do daemon em loopback, e são conferidos com um token ou uma assinatura HMAC-SHA256 cuja chave é
  um segredo do cofre nomeado pelo gatilho. O id do workspace vem do caminho da pasta, então **mover a pasta de um
  workspace muda os endereços dos seus webhooks**. O cartão **Receber da internet** da aba Gatilhos (ou `flow tunnel`)
  expõe só esse receptor pelo ngrok, com o agente do ngrok instalado ou o SDK do ngrok e um `NGROK_AUTHTOKEN` salvo no
  cofre.
- **Tratamento de erros**: cada nó pode ter um `onError` (repetir algumas vezes com espera fixa ou exponencial, depois
  parar, continuar com uma saída padrão ou ir para outro nó com o erro no estado), e cada fluxo um `onFailure`
  (notificar, mandar e-mail ou iniciar outro fluxo com a execução que falhou em `input.event`). A tela da execução marca
  as etapas repetidas, continuadas e desviadas.
- **Tarefas de IA**: um grupo da paleta com etapas de agente prontas (Resumir, Traduzir, Classificar, Escrever e
  executar código, Navegar na web, Processar mídia); as três últimas precisam de um runner Codex ou OpenCode.
- **Blocos novos**: requisição HTTP, RSS, Dados (coleções mantidas entre execuções), Gráfico (SVG, PNG e HTML),
  Notificar (Windows, Telegram, e-mail) e conectores MCP de um catálogo selecionado.
- **Diálogos declarados no fluxo**: etapas de Formulário e Revisão, respondidas no Studio, na janela do app empacotado,
  no Telegram ou no terminal; vale a primeira resposta, e toda resposta fica registrada. Duas regras valem para toda
  entrada com valores predefinidos: uma entrada de múltipla escolha tem o seu próprio controle de selecionar tudo (marca
  ou desmarca todas as opções e se desliga quando uma opção é desmarcada), e uma entrada de escolha também aceita um
  valor digitado pela pessoa (no Telegram, "Outro…"), a menos que o autor desligue isso na entrada
  (`acceptTypedValue: false`). A resposta lista os valores digitados em `typed`, para que as etapas seguintes os
  distingam dos listados.
- **Diálogos e painéis com a cara do Studio**: diálogos e painéis são telas do catálogo aberto do jgenui, desenhadas
  pelo seu renderizador em um único tema feito das cores do próprio Studio, então se parecem com o Studio e seguem o
  modo claro ou escuro dele; um app empacotado leva o mesmo tema e segue o modo do sistema. Não há tema a escolher. Todo
  ChoicePicker de um diálogo declara o seu `variant`: `mutuallyExclusive` para uma opção ou `multipleSelection` para
  várias (um ChoicePicker sem ele é recusado). Uma etapa **Painel** mostra uma tela de tabela, gráfico ou indicadores
  feita a partir do estado, sem esperar; uma etapa Painel posterior com o mesmo id a atualiza. Os painéis aparecem na
  aba Painéis da execução e na janela de painel de um app empacotado.
- **Chamada de ferramentas**: etapas de agente nos providers do próprio Flow (compatível com OpenAI, OpenAI Responses,
  Anthropic e Google) chamam ferramentas de forma nativa, num ciclo que devolve os resultados até o modelo responder
  (no máximo 20 chamadas por etapa por padrão, `maxToolCalls`). Um agente lista as suas ferramentas (`agentTools`):
  blocos que têm forma de ferramenta (HTTP, Dados, Gráfico, Notificar, Documentos, Extrair, Gerar documento,
  Conhecimento, Banco de dados), as ferramentas dos conectores MCP do workspace, e `ask_person` e `show_panel`. Uma
  ferramenta executa o mesmo código e as mesmas verificações de permissão do seu bloco; uma ferramenta que altera algo
  precisa de `tool:mutate` além da permissão do bloco e nunca é repetida automaticamente. Etapas Codex e OpenCode
  mantêm as próprias ferramentas.
- **Telas geradas**: com a permissão `ui:generate`, um agente pode perguntar a uma pessoa por um formulário que ele
  monta (`ask_person`, que espera em Precisa de você como um diálogo declarado) ou mostrar um painel que ele monta
  (`show_panel`). O Flow valida toda tela gerada contra o catálogo antes que alguém a veja, e uma execução pode gerar
  até 5 telas (`budget.maxGeneratedScreens`). Uma tela gerada que valha a pena vira uma etapa declarada do fluxo com um
  clique (Manter esta tela) ou com `flow screens keep`.
- **Blocos de documentos e dados**: **Documentos** lê arquivos PDF, Word, Excel, CSV, Markdown, texto e HTML (sem OCR:
  uma página escaneada vira texto vazio com um aviso) e converte Markdown ou HTML em PDF ou Word e CSV em Excel e
  vice-versa; **Extrair** pede a um modelo os campos de um JSON Schema com a confiança de cada um, e os campos abaixo de
  um limite esperam em Precisa de você para uma pessoa conferir; **Gerar documento** escreve arquivos PDF, Word e
  PowerPoint a partir de um modelo Markdown (uma imagem Markdown, como um gráfico desenhado pelo bloco Gráfico, entra
  como figura) e planilhas Excel a partir de linhas do estado; **Conhecimento** indexa
  uma pasta de documentos (busca de texto completo, mais os embeddings do provider quando ele os tem) e responde
  perguntas com os trechos encontrados; **Banco de dados** executa um comando com parâmetros nomeados no SQLite,
  PostgreSQL, SQL Server ou MySQL, só lendo a menos que a etapa seja marcada `changesData`, com senhas guardadas como
  nomes do cofre.
- **Tela inicial do app**: o assistente do empacotamento monta uma tela inicial para o app empacotado a partir de uma
  descrição simples (ela lê a última execução do fluxo); o app abre nela, e o Studio fica a um link de distância.
- **Facilidade**: "O que você quer automatizar?" (criação por IA), modelos (monitor de notícias, notas de estudo de um
  PDF, revisão de mudanças locais de código), construtor de regras sem código e "Explicar este fluxo".
- **`flow pack`**: transforma um fluxo em um app Windows (instalador ou `.exe` portátil) com nome, ícone, menu na
  bandeja, início com o Windows e notificações. As chaves nunca vão dentro do pacote; o app as pede na primeira execução.
- **Controle**: gates, orçamentos, checkpoints, replay e efeitos idempotentes; catálogo de providers (do Models.dev) e
  cofre local criptografado para chaves de API e outros segredos; APIs nativas compatíveis com OpenAI, OpenAI Responses,
  Anthropic e Google, e uso opcional dos logins, modelos e sessões do OpenCode.

Pacotes: `flow-studio-cli` (`flow-studio-cli/`: CLI, TUI, API local, daemon de agendamento e `flow pack`),
`flow-studio-web` (`flow-studio-web/`: o Studio), `flow-studio-shared` (`flow-studio-shared/`: tipos,
validação, criação por IA, mensagens e o motor), `flow-studio-opencode` (`flow-studio-opencode-controller/`: plugin
para o OpenCode), `flow-studio-host/` (o host Tauri de bandeja que o `flow pack` transforma em app) e
`flow-studio-orca-plugin/` (o plugin do Orca que abre o Studio numa aba do Orca; os testes dele rodam com
`orca plugin test flow-studio-orca-plugin`).

Instalação para desenvolvimento (Node.js 24 ou superior):

```powershell
npm install
npm run build
npm link --workspace flow-studio-cli
npm link --workspace flow-studio-opencode
flow --version
```

Primeiros comandos:

```powershell
flow template news-monitor
flow serve news-monitor.graph.json
flow run news-monitor.graph.json --simulate
flow daemon install --autostart
flow secrets set TELEGRAM_BOT
flow pack news-monitor.graph.json --name "Monitor de Notícias" --icon newspaper --portable
```

Agendamentos, diálogos, segredos e presets: `flow schedule list|next|enable|disable` mostra e liga os agendamentos de
um grafo; `flow triggers list|add|enable|disable|remove|test|url` cuida de todos os tipos de gatilho (`url` mostra o
endereço local de um webhook e o cabeçalho do token); `flow tunnel status|start|stop [--way agent|sdk]` expõe o
receptor de webhooks pelo ngrok; `flow runs [--json]` lista as execuções e `flow inbox [--json]` o que espera uma pessoa;
`flow answer <runId> --action <id> [--data <json|@arquivo>] [--json]` responde a um diálogo pendente por script;
`flow template save <grafo> --name <nome>`, `flow template export <id> [arquivo]`,
`flow template import <arquivo|link https>`, `flow template inspect <id|arquivo>` e `flow template delete <id>` salvam,
exportam, importam, inspecionam e apagam templates; `flow secrets set <nome>` guarda
uma chave no cofre do Flow (o valor vem da entrada padrão); `flow presets save <nome> <grafo> --input <json>` guarda
uma entrada reutilizável. O Telegram usa um bot seu: guarde o token com `flow secrets set` e defina o chat id no Studio.
Os servidores MCP de um workspace ficam em `.flow-studio/mcp.json`; a tela Conectores adiciona itens do catálogo
depois que você confirma o comando que eles executam. Referência completa: [CLI](flow-studio-cli/README.md).

Documentos, dados, ferramentas e telas: `flow documents read <caminho>`, `flow documents convert <caminho> --to
<pdf|docx|csv|xlsx>` e `flow documents generate --format <pdf|docx|xlsx|pptx>` leem, convertem e geram documentos;
`flow knowledge index <nome> --folder <pasta>` e `flow knowledge ask <nome> <pergunta>` indexam uma pasta e respondem
perguntas sobre ela; `flow database query --engine <sqlite|postgres|sqlserver|mysql> --connection <json> --statement
<sql> [--changes-data]` executa um comando; `flow tools list` mostra as ferramentas que um agente pode listar;
`flow panels <runId>` mostra os painéis de uma execução; `flow screens keep <runId> <useId>` mantém uma tela gerada
como etapa do fluxo; `flow pack home-screen <grafo> --message <texto> --model <provider/modelo>` monta a tela inicial
que `flow pack --home-screen <arquivo>` coloca no app. Todos aceitam `--json`.

Os comandos são os mesmos em qualquer idioma; mensagens do CLI seguem o idioma do sistema (ou `FLOW_LOCALE=pt-BR`) e o
Studio usa o idioma escolhido em Configurações (na primeira vez, o do sistema). Testes: `npm test`; `flow-studio-cli/test/template-to-inbox.e2e.test.js` prova o
compartilhamento de templates de ponta a ponta, até a resposta digitada e a lista de execuções;
`flow-studio-cli/test/webhook-chain.e2e.test.js` prova gatilhos e tratamento de erros juntos: um webhook assinado
inicia um fluxo cuja etapa HTTP instável é repetida e cuja etapa com falha é desviada para uma etapa de recuperação, e o
fim dele inicia um segundo fluxo por um gatilho de execução;
`flow-studio-cli/test/invoice-flow.e2e.test.js` prova juntos os blocos de documentos e dados: um PDF de nota colocado
numa pasta observada é lido, os seus campos são extraídos por um modelo, o campo incerto é conferido na caixa de
entrada, a nota é escrita numa planilha Excel e inserida no SQLite, e um agente a mostra num painel gerado.
