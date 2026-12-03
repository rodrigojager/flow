# flow

## Purpose
This is the product repository of `flow`: only what the project needs to build, run, test and ship.

## Architecture
An npm workspace in TypeScript: `flow-studio-shared` is the engine (GraphSpec v2 types, runner, validator, block registry, message registry), used by the `flow` CLI in `flow-studio-cli` (commands, TUI, local HTTP server, CLI features that provide the block services) and by the OpenCode/CyberVinci plugin in `flow-studio-opencode-controller`. New node types are handler modules in `flow-studio-shared/src/blocks/` listed in `BLOCK_HANDLERS`; their IO goes through services that CLI features give (`flow-studio-cli/src/features/`, listed in `FEATURES`), never through the engine itself.

## Conventions
- TypeScript (strict null checks, CommonJS) compiled with `tsc -b`; tests run with `node --test` on the compiled `lib/`; no formatter or linter beyond the type checker.
- Build with `node node_modules/typescript/bin/tsc -b flow-studio-cli/tsconfig.json` (it builds the shared package too) and test with `node --test --test-concurrency=1 <files>` from this folder.
- Code, identifiers, comments and source strings are in English. Every user-facing string is a message key registered with `registerMessages` next to its code, with English and pt-BR bundles.
- A new block registers its handler in `flow-studio-shared/src/blocks/index.ts`; a new CLI command or route belongs to a feature in `flow-studio-cli/src/features/`, not to a new branch in `cli.ts`.
- Secrets live in the Flow vault (`flow secrets`); handlers pass secret names and services resolve them. Never write a secret value into code, tests, logs, state, events or artifacts.
- The coding standards are in `CODING-STANDARDS.md` (names, organization, reuse). Read it before naming or placing new code. Reviews check changes against it.
- Configuration comes from environment variables; `.env.example` lists the names, real values live outside this repository.
- `README.md` says what the product does. `CHANGELOG.md` gets one entry per approved delivery, saying what changed and why, so commit messages stay short.

## Forbidden
- Creating new top-level folders without being asked.
- Creating `.md` files other than `README.md`, `CHANGELOG.md` and `CODING-STANDARDS.md` (root only), `AGENTS.md` (root and folders with their own rules) and `WORKSPACE.md` (root only).
- Saving AI working artifacts here (plans, ADR drafts, mocks, logs, handoffs, helper scripts, `.scratch/`). They live in the container's work folder.
- Versioned copies of files (`_v2`, `_final`, `_old`, `_copy`, `.bak`).

See `WORKSPACE.md` for where everything lives.
