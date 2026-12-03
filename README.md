# Flow

Flow runs graphs of AI agents on your own machine. A flow is a GraphSpec file (`flow-studio/v2`) that you build in the
Studio, with AI authoring or from a template, and run by hand, from the terminal or on a schedule. It ships as a
standalone CLI (`flow`) with a TUI, a local HTTP API and the Studio web app, plus a plugin for CyberVinci and OpenCode.
Neither CyberVinci nor OpenCode is needed to configure providers and models.

[Português (Brasil)](#português-brasil)

## Highlights

- **Studio**: a Flows home with every flow of the workspace (input kind, trigger, last and next run), an editor with a
  grouped palette and per-block inspectors, a run view with live state on the canvas, a Triggers tab and a Pack wizard.
  In English and Brazilian Portuguese, following the system language.
- **Runs by hand or on a schedule**: one click, a prompt box or a form generated from the Entry fields, with saved
  presets; schedules (every N minutes, hourly, daily, weekdays, weekly, monthly or cron, with a time window and time
  zone) run by `flow daemon`, a per-user background service that starts with Windows.
- **Blocks**: the 19 original blocks (agents, routers, gates, parallel work, memory and more) plus HTTP request, RSS,
  Data (collections kept between runs), Chart (SVG, PNG and HTML), Notify (Windows, Telegram, e-mail) and MCP tool
  connectors from a curated catalog.
- **Dialogs declared in the flow**: Form and Review steps with buttons, choices, text, numbers, dates and files, and
  viewers for text, images, tables, charts, diffs and PDFs. A person answers in the Studio, in a packaged app's window,
  on Telegram or in the terminal; the first answer wins and every answer is audited.
- **Ease of use**: "What do you want to automate?" (AI authoring), templates (news monitor, study notes from a PDF,
  review of local code changes), a no-code rule builder for conditions, and "Explain this flow".
- **`flow pack`**: turns a flow into a Windows app, as an installer or a portable `.exe`, with a name, an icon, a tray
  menu, start with Windows and notifications. Keys never travel inside the package; the app asks for them on first run.
- **Control**: gates, budgets, checkpoints, replay and idempotent effects; a provider catalog (from Models.dev) and an
  encrypted local vault for API keys and other secrets; native OpenAI-compatible, OpenAI Responses, Anthropic and
  Google APIs, and optional use of the CyberVinci/OpenCode logins, models and sessions.

## Install for development

Flow needs Node.js 24 or later.

```powershell
npm install
npm run build
npm link --workspace @cybervinci/flow
npm link --workspace @cybervinci/flow-plugin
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
flow schedule list                          # triggers, next runs and history; schedule next|enable|disable
flow daemon install --autostart             # the background service, started with Windows
flow daemon status                          # also: daemon pause|resume|log|uninstall
flow answer <runId> --action approve        # answer a waiting dialog from a script
flow secrets set TELEGRAM_BOT               # the value is read from standard input, never from the command line
flow presets save chapter-1 notes.graph.json --input '{"pdf":"books/chapter-1.pdf"}'
flow pack news-monitor.graph.json --name "News Monitor" --icon newspaper --portable
```

Telegram notifications and answers use a bot of your own: store its token with `flow secrets set` and set the chat id
in the Studio or with `POST /api/settings/channels` (`{ "telegram": { "botSecret": "TELEGRAM_BOT", "chatId": "..." } }`). MCP servers of a workspace live in
`.flow-studio/mcp.json`; the Studio's Connectors screen adds catalog entries after you confirm the command they run.

Flow works on its own with `--source flow`. When CyberVinci or OpenCode is available, their catalogs and login methods
can be merged automatically or chosen with `--source cybervinci` and `--source opencode`.

See the [CLI reference](flow-studio-cli/README.md) and the
[CyberVinci/OpenCode plugin guide](flow-studio-opencode-controller/README.md).

## Packages

- `@cybervinci/flow` (`flow-studio-cli/`): CLI, TUI, local API, schedule daemon and `flow pack`.
- `@cybervinci/flow-studio-web` (`flow-studio-web/`): the Studio (React, React Flow), served by `flow serve`.
- `@cybervinci/flow-shared` (`flow-studio-shared/`): types, validation, authoring, messages and the shared engine.
- `@cybervinci/flow-plugin` (`flow-studio-opencode-controller/`): plugin and controller for CyberVinci/OpenCode.
- `flow-studio-host/`: the Tauri tray host that `flow pack` turns into an app.

## Tests

```powershell
npm test
```

`flow-studio-cli/test/news-monitor.e2e.test.js` is the end-to-end proof: the news-monitor template runs simulated under
the daemon with a fake clock, against a fake RSS server and a fake Telegram Bot API; one run is answered on Telegram and
one through the API, the chart and notifications are checked, seen items are filtered, and the packed portable app
passes its self-test. The Studio is tested with Playwright (`npm test --workspace @cybervinci/flow-studio-web`).

The provider catalog snapshot is renewed with:

```powershell
npm run catalog:update --workspace @cybervinci/flow
```

## Português (Brasil)

O Flow executa grafos de agentes de IA na sua própria máquina. Um fluxo é um arquivo GraphSpec (`flow-studio/v2`) que
você monta no Studio, com a criação por IA ou a partir de um modelo, e executa à mão, pelo terminal ou por agendamento.
Ele vem como um CLI autônomo (`flow`) com TUI, API HTTP local e o Studio web, além de um plugin para CyberVinci e
OpenCode. Nenhum dos dois é necessário para configurar providers e modelos.

- **Studio**: lista de fluxos do workspace (tipo de entrada, gatilho, última e próxima execução), editor com paleta
  agrupada e inspetor por bloco, execução com estado ao vivo no canvas, aba Gatilhos e assistente de empacotamento. Em
  inglês e português do Brasil, conforme o idioma do sistema.
- **Execução manual ou agendada**: um clique, caixa de prompt ou formulário gerado dos campos da Entrada, com presets
  salvos; agendamentos (a cada N minutos, de hora em hora, diário, dias úteis, semanal, mensal ou cron, com janela de
  horário e fuso) executados pelo `flow daemon`, um serviço em segundo plano por usuário que inicia com o Windows.
- **Blocos novos**: requisição HTTP, RSS, Dados (coleções mantidas entre execuções), Gráfico (SVG, PNG e HTML),
  Notificar (Windows, Telegram, e-mail) e conectores MCP de um catálogo selecionado.
- **Diálogos declarados no fluxo**: etapas de Formulário e Revisão, respondidas no Studio, na janela do app empacotado,
  no Telegram ou no terminal; vale a primeira resposta, e toda resposta fica registrada.
- **Facilidade**: "O que você quer automatizar?" (criação por IA), modelos (monitor de notícias, notas de estudo de um
  PDF, revisão de mudanças locais de código), construtor de regras sem código e "Explicar este fluxo".
- **`flow pack`**: transforma um fluxo em um app Windows (instalador ou `.exe` portátil) com nome, ícone, menu na
  bandeja, início com o Windows e notificações. As chaves nunca vão dentro do pacote; o app as pede na primeira execução.
- **Controle**: gates, orçamentos, checkpoints, replay e efeitos idempotentes; catálogo de providers (do Models.dev) e
  cofre local criptografado para chaves de API e outros segredos; APIs nativas compatíveis com OpenAI, OpenAI Responses,
  Anthropic e Google, e uso opcional dos logins, modelos e sessões do CyberVinci/OpenCode.

Pacotes: `@cybervinci/flow` (`flow-studio-cli/`: CLI, TUI, API local, daemon de agendamento e `flow pack`),
`@cybervinci/flow-studio-web` (`flow-studio-web/`: o Studio), `@cybervinci/flow-shared` (`flow-studio-shared/`: tipos,
validação, criação por IA, mensagens e o motor), `@cybervinci/flow-plugin` (`flow-studio-opencode-controller/`: plugin
para CyberVinci/OpenCode) e `flow-studio-host/` (o host Tauri de bandeja que o `flow pack` transforma em app).

Instalação para desenvolvimento (Node.js 24 ou superior):

```powershell
npm install
npm run build
npm link --workspace @cybervinci/flow
npm link --workspace @cybervinci/flow-plugin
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

Agendamentos, diálogos, segredos e presets: `flow schedule list|next|enable|disable` mostra e liga os gatilhos de um
grafo; `flow answer <runId> --action <id>` responde a um diálogo pendente por script; `flow secrets set <nome>` guarda
uma chave no cofre do Flow (o valor vem da entrada padrão); `flow presets save <nome> <grafo> --input <json>` guarda
uma entrada reutilizável. O Telegram usa um bot seu: guarde o token com `flow secrets set` e defina o chat id no Studio.
Os servidores MCP de um workspace ficam em `.flow-studio/mcp.json`; a tela Conectores adiciona itens do catálogo
depois que você confirma o comando que eles executam. Referência completa: [CLI](flow-studio-cli/README.md).

Os comandos são os mesmos em qualquer idioma; mensagens e telas seguem o idioma do sistema (ou `FLOW_LOCALE=pt-BR`).
Testes: `npm test`.
