# Changelog: flow

What each delivery changed and why, newest first. One entry per approved delivery, not per commit.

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
