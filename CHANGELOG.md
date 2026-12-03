# Changelog: flow

What each delivery changed and why, newest first. One entry per approved delivery, not per commit.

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
