# Product map: flow

One row per folder (and relevant subfolder) of this repository. Keep it portable: no absolute paths, disks or local-only folders.

| Path | What lives there |
|---|---|
| `package.json`, `package-lock.json`, `tsconfig.base.json` | npm workspace root, pinned dependencies, shared compiler options |
| `flow-studio-shared/` | engine package `flow-studio-shared`, used by the CLI and the plugin |
| `flow-studio-shared/src/` | GraphSpec types (`types.ts`), runner and validator (`engine.ts`), graph schema and AI authoring (`authoring.ts`), message registry (`i18n.ts`), Entry input, schedule and rule helpers |
| `flow-studio-shared/src/blocks/` | one handler module per added node type (http, rss, store, chart, notify, dialog, mcp) and `BLOCK_HANDLERS` in `index.ts` |
| `flow-studio-shared/test/` | engine tests (`node --test` on `lib/`) |
| `flow-studio-cli/` | the `flow` CLI package `flow-studio-cli` |
| `flow-studio-cli/src/` | command switch and local server (`cli.ts`), launch-options builder (`launch.ts`), vault secrets (`secrets.ts`), runs (`run-manager.ts`, `run-store.ts`), TUI, providers |
| `flow-studio-cli/src/features/` | one folder per CLI feature (commands, routes, block services, hooks) and `FEATURES` in `index.ts` |
| `flow-studio-web/` | the Studio `flow-studio-web` (Vite, React 19); its `dist/` build is copied to `flow-studio-cli/lib/web` by the CLI build (which fails without it) and served by `flow serve` at `/` |
| `flow-studio-web/src/` | shell, router and screen table (`app/`), typed API client (`api/`), design tokens, icons and base widgets (`design/`), message catalogs per screen in English and pt-BR (`i18n/`), one folder per screen (`screens/`) |
| `flow-studio-web/tests/` | unit tests (`unit/`, Vitest) and Playwright specs against `flow serve --simulate` (`e2e/`, harness in `e2e/fixtures.ts`) |
| `flow-studio-host/` | the Windows tray host (Tauri v2, Rust): the template executable `flow pack` turns into an app by appending a manifest and payload; built with `cargo build --release --manifest-path flow-studio-host/src-tauri/Cargo.toml` into `src-tauri/target/release/flow-host.exe` |
| `flow-studio-host/src-tauri/src/` | package reader (`package.rs`, `manifest.rs`), runtime modes (`runtime.rs`), install mode and Windows registrations (`install.rs`, `registrations.rs`), tray, notifications, windows and runtime supervision (`host.rs`, `tray.rs`, `toast.rs`, `supervisor.rs`), host bridge (`bridge.rs`), test hooks and `--self-test` |
| `flow-studio-host/ui/`, `flow-studio-host/locales/` | first-run secrets wizard page; host message catalogs in English and pt-BR |
| `flow-studio-host/tests/` | `hooks-check.mjs` (drives the built template through its test hooks with fake packaged apps and `stub-runtime.cjs`) |
| `flow-studio-cli/scripts/` | scripts the CLI package needs (provider catalog update) |
| `flow-studio-cli/test/` | CLI, server and integration tests |
| `flow-studio-opencode-controller/` | OpenCode plugin `flow-studio-opencode` (source in `src/`, tests in `test/`) |
| `flow-studio-orca-plugin/` | Orca plugin `flow-studio`: opens the Studio in an Orca browser tab (`orca-plugin.json`, worker and tests in `src/`); not an npm workspace, Orca transpiles it and `orca plugin test .` runs its tests |
| `vendor/jgenui/` | the six open jgenui package archives (core, catalog, text, kit, react, generator) the packages depend on with `file:` paths; `README.md` says their source and how to update them |
| `examples/` | example graphs (`primeiro-flow/flow.graph.json`) |

## Allowed Markdown files
- `README.md`
- `CHANGELOG.md` (root only): what each approved delivery changed and why
- `CODING-STANDARDS.md` (root only): the rules a review checks in this code
- `AGENTS.md` (root, and folders with their own rules, up to the second level)
- `WORKSPACE.md` (root only)
- `flow-studio-cli/test/fixtures/documents/notes.md` and `flow-studio-cli/test/fixtures/knowledge/handbook.md`: input
  documents of the Documents and Knowledge block tests

AI working artifacts live outside this repository, in the container's `_work/` folder.
