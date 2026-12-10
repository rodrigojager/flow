# Changelog: flow

What each delivery changed and why, newest first. One entry per approved delivery, not per commit.

## 2.3.1

### Triggers page columns (2026-12-10)

- **What changed:** the background service card sits right under the flow's card and the trigger history under the
  trigger form, each column stacking on its own; below 900 px the flow's cards come first and the service and history
  last.
- **Why:** the two cards were in a second row of their own, so a tall trigger form left an empty gap between the
  flow card and the background service. The screen capture tool now also checks 1920 px. Triggers e2e 6/6.

## 2.3.0

### Studio layout review of every screen (2026-12-09)

- **What changed:**
  - The canvas draws the transitions held in node fields (`next`, fork branches and join, a loop's body, gate
    decisions), and the auto layout orders blocks by them; flows chained with `next` no longer look like loose blocks.
  - The shipped templates, the example and the starter flow place blocks with room between them (their cards
    overlapped). The first view opens at 85 % on the start block when the whole flow is too big to read; the Triggers
    preview shows the trigger and the start that way instead of shrinking the whole flow.
  - Buttons drawn by jgenui (a dialog's "Approve") keep their own colours: the Studio's button reset no longer
    overrides them, and in the Orca look a primary button's text is readable.
  - Flows and Runs tables fit their box: when narrow they drop the less important columns and the Flows buttons become
    icons, instead of scrolling the page sideways or covering columns.
  - Smaller fixes: segmented controls as wide as their options, readable nav badge and toggle in the light theme,
    profile table rows intact, model cards with aligned buttons and a sticky provider list, editor header on one line,
    minimap above the editor toolbar and hidden on a narrow run canvas, inbox stacked below 1100 px, wrapped JSON in
    dialogs, aligned trigger kind cards, select boxes with an ellipsis, stronger borders in the Orca dark look.
- **Why:** the user found the Triggers page broken in Orca; a capture of every screen in two looks and two widths,
  reviewed screen by screen, found these defects. Suites: shared 709, web unit 95, web e2e 132, cli 424, opencode 64,
  plugin 9.

### Flow Studio inside Orca, and Studio layout fixes (2026-12-05)

- **What changed:**
  - New Orca plugin `flow-studio` (`flow-studio-orca-plugin/`): a **Flow** status bar item and the palette commands
    "Flow: Open Studio" / "Flow: Stop Studio" start one `flow serve` per folder (a setting, else the focused Orca
    workspace) and open the Studio in an Orca browser tab. Servers are found from their command line, so they are
    reused or stopped after Orca restarts the plugin; a failure turns the item red with the reason. A stop refuses any
    token not shaped like the plugin's own, searches with a constant passed through the environment and ends only the
    processes that carry exactly that token, so no input can widen the search to other processes (ADR-0026).
  - New look **Orca** (Settings → Look, or `?skin=orca`): Orca's neutral palette, 10px corners and Geist font, in dark
    and light; the plugin opens the Studio with it.
  - Flows: **New blank flow** opens the editor on Start → End to build block by block. Drafts (AI, template, blank)
    are now saved to a new `<name>.graph.json`; before, saving a draft wrote over the workspace's default flow file.
    `POST /api/graph` takes `create: true` and answers 409 when the file exists, listed or not (a broken file is not
    listed); the editor then tries the next name. Before a draft's first save, the trigger inspector says to save
    instead of linking to the Triggers tab of another flow.
  - Flows table: the name column wraps long paths and Run/Edit stay pinned to the right, so Edit no longer disappears
    in a narrow window.
  - Triggers: the flow preview is larger, laid out with room between blocks and without the minimap
    that covered it; the time zone is a list grouped by region (default: this computer's); more space between fields.
  - Vault and other field grids align by the top, so help text of different lengths no longer shifts the inputs.
  - Canvas fit margins: React Flow 13 reads a numeric `padding` as pixels, so the old `0.2` gave no margin; the editor
    now uses `10%`.
- **Why:** the user opened the Studio inside Orca and found these problems; Orca use asked for the plugin and a look
  that fits Orca. Suites: web unit 93, web e2e 132, plugin 8.

### jgenui generator 0.5.0 (2026-12-04)

- **What changed:** the vendored `@jgenui/generator` is 0.5.0 (jgenui commit 670d59f); the other open packages are
  unchanged. The CLI's dependency, the lock file, the vendor README and the vendor test follow.
- **What Flow gets from it:** `createOpenAICompatibleModel` and `createModel` (OpenAI, Azure OpenAI, DeepSeek and local
  OpenAI-compatible servers behind the same model interface), a system text that stays the same across requests so
  the provider's prompt cache holds, and cached input tokens in the model usage.
- **Why:** to stay on jgenui's current generator; nothing in Flow's code needed a change, and every suite passes
  (shared 709, web 87, cli 423, opencode 64).

### jgenui 0.4.0 (2026-12-04)

- **What changed:**
  - The vendored jgenui open packages come from jgenui commit ecb0de7: kit, catalog, react and generator are 0.4.0;
    core and text stay 0.3.0 (rebuilt: their manifests gained repository metadata, their code is unchanged). The
    `file:` dependencies, the lock file, the vendor README and the vendor test (now one version per package) follow.
  - What Flow gets from it: a full pie for `ChartPanel` kind `pie` (the ring is now kind `donut`) and horizontal bars
    (`barh`); the kit's toolbar, colour picker, swatch strip and choropleth chart; a combobox whose open button has an
    accessible name; the generator's `createReplayModel` takes a `from` offset.
- **Why:** to stay on jgenui's current open packages; nothing in Flow's code needed a change, and every suite passes
  (shared 709, web 87, cli 423, opencode 64, web e2e 130).

### jgenui 0.3.0 (2026-12-04)

- **What changed:**
  - The vendored jgenui open packages are 0.3.0 (jgenui commit e007138): the six archives in `vendor/jgenui/`, the
    `file:` dependencies of the shared, CLI and web packages, the lock file and the vendor test.
  - What Flow gets from it: the kit's own texts (close buttons, the spinner, pagination, the questionnaire's buttons)
    follow the `lang` Flow already passes to `RecipeView`, so screen readers hear Portuguese on pt-BR screens; the
    format functions a recipe calls write in that language (`R$ 1.234,56`); the generator writes a generated screen's
    text in the host's language and binds dialog inputs only with `{ "@path" }`; charts take the theme's chart colours
    and, past the fifth category, colours between them instead of repeating one, with a short value axis and pie
    percentages by default.
- **Why:** jgenui 0.3.0 fixes the English texts of the kit on Portuguese screens and a generator instruction that could
  produce dialogs whose inputs never reached the answer; its other changes are compatible with Flow's use.

## 2.2.0

### jgenui dialogs and panels, generated screens, native tool calling, app home screen, document and data blocks (2026-12-04)

- **What changed:**
  - Dialogs are A2UI surfaces of the jgenui base catalog, drawn by jgenui's `RecipeView` in the Studio's look (one
    `studio` theme following light or dark mode) and played in the terminal and on Telegram from jgenui's script.
    Flow's own dialog component set and checks are gone. The jgenui open packages (core, catalog, react, kit, text,
    generator, 0.2.0) are vendored as archives under `vendor/jgenui/` and installed from there.
  - The Panel block shows a read-only jgenui dashboard during a run (Studio run view, the app window) without pausing.
  - Agent steps on Flow's own providers call tools natively: `agentTools` lists blocks with a tool form (HTTP, Data,
    Chart, Notify, Documents, Extract, Generate document, Knowledge, Database) and workspace MCP tools, with the same
    permissions and effect rules as the block; `maxToolCalls` bounds a step; a tool call never waits for an approval;
    `flow tools list` and the editor's Tools control show what can be listed.
  - Generated screens: with `ui:generate`, an agent may ask the person (`ask_person`) or show a panel (`show_panel`)
    with a surface built only from the catalog, or from a description through jgenui's generator; at most
    `budget.maxGeneratedScreens` per run (5 by default). "Keep this screen" (`flow screens keep`) turns one into a
    Dialog or Panel node of the graph; `flow screens generate` builds one from the command line.
  - The Pack wizard's Home step builds each packaged app's home screen from a plain description (`flow pack
    home-screen`); the app opens on it at `/app` instead of the authoring Studio, and the host self-test checks it.
  - New blocks, also offered as tools: Documents (read PDF, Word, Excel, CSV, PowerPoint, Markdown, text and HTML;
    convert between them; no OCR), Extract (fields of a JSON Schema with a confidence each; low-confidence fields wait
    in Needs you), Generate document (PDF, Word and PowerPoint from a Markdown template with embedded images and
    charts, Excel from rows), Knowledge (a folder indexed on SQLite full-text search, plus embeddings when the provider
    has them) and Database (one statement with named parameters on SQLite, PostgreSQL, SQL Server or MySQL, read-only
    unless `changesData`, passwords as vault names). CLI: `flow documents read|convert|generate`, `flow knowledge
    index|ask`, `flow database query`, all with `--json`. Their heavy libraries load on first use.
  - Review fixes: screens generated from a description count their model usage against the run's and node's cost and
    token limits (failed attempts included) and stop when the run is cancelled; three blocks reuse `shortDigest`, the
    screens command reuses the shared `isRecord`, and the database and documents commands share one JSON option
    parser; the READMEs say that images are embedded in generated documents and that `connection.ssl` does not verify
    the server certificate.
- **Why:** dialogs could only use Flow's small component set and nothing unforeseen could be shown or asked; agent
  steps without an agent CLI could not act; packaged apps opened the authoring Studio; reading, writing and searching
  documents and querying databases needed an agent or an MCP server and cost tokens on every run (ADR-0002, ADR-0003,
  ADR-0008, ADR-0015, ADR-0016, ADR-0017, ADR-0020).
- **Edit an existing graph file:** every dialog ChoicePicker declares `variant`: `"mutuallyExclusive"` for one option
  or `"multipleSelection"` for several. A ChoicePicker without it fails validation and names the component; in 2.1 a
  missing `variant` meant several options, so add `"variant": "multipleSelection"` where that behaviour is wanted.
  Dialogs waiting from 2.1 runs read a missing `variant` as one option: answer or cancel them before upgrading.
  Dialog components outside the jgenui base catalog fail validation.
- **Upgrade step:** run `npm install` from the repository root so the vendored jgenui archives in `vendor/jgenui/` are
  installed (commit them together with `package-lock.json`; the packages are not on the npm registry, so Flow is not
  published there), and rebuild the host (`npm run build:host`) so packaged apps open their home screen.

## 2.1.0

### Event triggers, webhooks through ngrok, error handling and AI tasks (2026-12-03)

- **What changed:**
  - The per-user daemon runs triggers of eight kinds besides schedules: webhook, folder, run of another flow, e-mail
    (IMAP), new git commits, logon and Telegram command. Each has a Test button (`flow triggers test`) that starts a
    run with a sample event; the event becomes `input.event`, and Runs shows the trigger kind as the origin. The
    Triggers tab replaces the Schedules tab and edits every kind; `flow triggers list|add|enable|disable|remove|test|url`
    does the same with `--json`.
  - Webhooks listen on `127.0.0.1` only (port 4785, changeable with `flow daemon settings --webhook-port` or on the
    Studio's background service card), check a token or an HMAC-SHA256 signature against a vault secret named by the
    trigger, and answer 202/401/404/405/413/429/503. `flow tunnel` and the Receive from the internet card expose only
    that listener through ngrok (the installed agent or the SDK with `NGROK_AUTHTOKEN` from the vault) and show each
    webhook's public address. Packaged apps do not offer the tunnel.
  - Error handling: one `onError` per node (retry with fixed or exponential backoff, then stop, continue with an
    output, or go to a node with the error in the state) and one `onFailure` per flow (notify, e-mail, start another
    flow). Cancellation, pauses and run limits are never handled; a node with a mutating effect retries only with an
    idempotency key. A flow started by a failure starts no further flow.
  - AI tasks in the editor palette: Summarize, Translate, Classify (with a router by category), Write and run code,
    Browse the web and Process media; the last three declare `needs`, and validation warns when the runner is neither
    Codex nor OpenCode.
  - Only the daemon polls a Telegram bot it serves; other Flow processes leave that bot to it, and a poll loop that
    dies (another program polling the same bot) starts again after 30 s.
  - Cleanup: one `isRecord` per package, one CLI `print`, one waiting-item type, shared notice and badge styles.
  - Review fixes: the Test samples' summaries follow the run's language; the webhook port is editable in the Studio;
    a packaged app started at sign-in starts its daemon with `--logon`; a graph that still has a removed field is told
    which field and what replaces it; the AI tasks module and strings are named `aiPresets`, apart from run-input
    presets.
- **Why:** flows could only start on a schedule or by hand; failures had no recovery beyond a retry count; common
  agent steps had to be written from scratch (ADR-0017, ADR-0018, ADR-0019).
- **Edit an existing graph file:** a node's `retries` and `retryDelayMs` become `"onError": { "retry": { "times":
  <retries>, "delayMs": <retryDelayMs> } }`; `"continueOnError": true` becomes `"onError": { "then": "continue" }`
  (both together: `{ "retry": { ... }, "then": "continue" }`). A node with a mutating effect that retries also needs an
  idempotency key. A graph that keeps the old fields fails validation and names each one.
- **Upgrade step:** run `flow daemon install --autostart` once, so that the autostart entry starts the daemon with
  `--logon` and logon triggers fire.

## 2.0.0

### One format, the Runs, Needs you and Templates screens, shareable templates (2026-12-03)

- **What changed:**
  - Every Flow file format is unversioned. A graph says `"format": "flow"`, and the only default graph file name is
    `flow.graph.json`. A file with another marker gets one message naming the expected marker; run records,
    checkpoints, memory stores, the provider catalog and model profiles written by 1.75.0 are skipped by listings and
    refused by the operations that need them, never overwritten. The health answer reports the product version and
    the graph format separately.
  - The Studio sends its language in `Accept-Language` on every request, and the server answers validation and API
    messages in it; a run keeps the language of the request that started it, and daemon runs use the daemon's.
  - **Runs** lists every run of the workspace, 50 per page, with server-side filters (status, flow, origin, period,
    search), status counts, and open, replay and cancel actions. `flow runs [--json]` gives the same list.
  - **Needs you** lists every dialog and gate waiting for an answer, sorted by due time then age, answered in place,
    with a counter on the menu entry. `flow inbox [--json]` gives the same list.
  - **Templates**: shipped and personal templates (a per-user library), created from any flow with chosen files,
    presets and connector definitions, exported to one `.flow-template.zip`, imported from a file, a drop or an https
    link, and inspected (commands, hosts, connectors, secrets by name, files) before first use. Import runs and
    installs nothing; hostile archives (paths outside the folder, too many entries, over 20 MB, wrong hashes) are
    refused with their own reason. `flow template save|export|import|inspect|delete|<id>` and `flow templates` do the
    same with `--json`. The pt-BR menu reads "Templates".
  - Dialog inputs: "select all" is a control of the multiple-choice input; a choice input accepts a typed value by
    default (`acceptTypedValue: false` turns it off) and the answer says which values were typed; a slider gains a
    box for the exact number. `flow answer` takes `--data` and prints JSON with `--json`.
  - The CLI loads chart, mail, Telegram, MCP, scraping and feed modules on first use only. The sample flow, the default
    profile descriptions and the AI authoring prompt follow the request language.
  - The discontinued vendor integration left the product (runner, provider, default profile, memory location, texts);
    the shared IDE memory now lives in Flow's own configuration folder. Packages are unscoped: `flow-studio-cli`,
    `flow-studio-shared`, `flow-studio-web`, `flow-studio-opencode`. The IDE web view hooks (theme, open graph) stay.
  - Review fixes: a template never carries or writes `.env` files or anything under `.git/` or `.flow-studio/`, and a
    connector whose environment holds a plain-text value cannot be saved into a template (store it in the vault).
- **Why:** three Studio menu entries were "Coming soon"; version marks named formats nobody else holds; a Studio in
  one language showed server text in another; dialogs could offer contradictory choices; the CLI loaded every heavy
  module at start; and the product still named a runner nobody can use.
- **Edit an existing graph file:** replace `"version": "flow-studio/v2"` with `"format": "flow"`; rename
  `flow-studio.graph.json` to `flow.graph.json`; point model profiles and agent nodes that used the removed runner at
  `codex` or `opencode`, then check the file with `flow validate`. Run history from 1.75.0 is
  not shown; memories kept under the old IDE folder are not moved. Apps packed with 1.x keep a 1.x shared runtime.
- **Decisions:** one unversioned marker per kind of file (ADR-0007), one catalog per surface with the Studio's
  language sent to the server (ADR-0004), dialog input rules inside the A2UI subset (ADR-0003), templates as one
  inspected zip with secrets by name (ADR-0010, ADR-0012), surface priorities (ADR-0013), Codex and OpenCode as the
  only external runners with unscoped packages (ADR-0014). Proposed with this delivery: heavy modules load on first
  use (ADR-0015).
- **See it:** `flow serve --simulate`, open the Studio, then Templates → a shipped template → Use template, run it, and
  answer it in Needs you; or `flow template export news-monitor` and `flow template inspect news-monitor.flow-template.zip --json`.

## 1.75.0

### Scheduled, connected, interactive and packageable flows, with a new Studio (2026-12-02)

- **What changed:**
  - Flows run by themselves: a graph declares triggers (every N minutes, hourly, daily, weekdays, weekly, monthly or
    cron, inside a time window and time zone), and `flow daemon`, a per-user background service that can start with
    Windows, runs them even when the Studio is closed. `flow schedule` lists, toggles and previews them.
  - New blocks: HTTP request, RSS, Data (collections kept between runs), Chart (SVG, PNG, HTML), Notify (Windows,
    Telegram, e-mail) and MCP connectors from a curated catalog.
  - Flows can ask a person: Form and Review dialogs declared by the author, answered in the Studio, the packaged app,
    Telegram or the terminal (`flow answer`); the first answer wins and every answer is recorded.
  - A new Studio (React, served by `flow serve`): flows home with "What do you want to automate?" and templates, an
    editor with a grouped palette and per-block inspector, a live run view, the Triggers tab, Models, Vault, Connectors
    and the Pack wizard, in English and Brazilian Portuguese. The old single-file Studio is removed.
  - `flow pack` turns a flow into a Windows app (installer or portable `.exe`) with its own name, icon, tray menu,
    autostart and notifications; apps can share one Flow runtime per version or carry their own.
  - Secrets live in the Flow vault (`flow secrets`), input presets (`flow presets`), three templates (news monitor,
    study notes from a PDF, review of local code changes), no-code conditions and "Explain this flow".
  - CLI, engine and Studio text follow the system language (or `FLOW_LOCALE`): English source strings with a complete
    pt-BR catalog. Output that was Portuguese only is now English on non-Portuguese systems.
- **Why:** flows could only be started by hand from a terminal or the old Studio, could not reach web APIs, feeds or
  people, and could not run on a computer without Node and the CLI.
- **Decisions:** schedules in the GraphSpec run by a daemon (ADR-0005); a prebuilt Tauri host plus a Node
  single-executable runtime, with the `FLOWPAK1` package layout and per-version shared runtimes (ADR-0006); dialogs as a
  pinned A2UI 0.17.0 subset with server-side checks (ADR-0003); new node types as registered handlers with injected
  services (ADR-0009); GraphSpec stays v2 and grows additively (ADR-0007); secrets in the Flow vault referenced by name
  (ADR-0010); the Data block on the built-in `node:sqlite`, so the CLI declares Node.js 24 or later (ADR-0011). These
  ADRs are proposed and wait for approval.
- **See it:** `flow template news-monitor`, then `flow serve news-monitor.graph.json` and open the Studio; or
  `flow pack news-monitor.graph.json --name "News Monitor" --portable --dry-run`.
- **Commits:** uncommitted on top of `74263cf`.
