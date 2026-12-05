# Flow Studio for Orca

An Orca plugin that opens Flow Studio in an Orca browser tab. Press **Flow** in Orca's status bar, or run
**Flow: Open Studio** from the command palette: the plugin starts `flow serve` for the folder and opens the Studio in a
tab of the focused workspace. Opening again for the same folder reuses its server, also one started before Orca
restarted the plugin; **Flow: Stop Studio** stops every server the plugin started, and disabling the plugin stops them
too. The plugin finds its servers by their command line (each session token starts with `orca-flow-studio-`), so a
server left running when Orca stopped the plugin without warning is reused or stopped later.

When opening fails, the status bar item turns red as **Flow: error**, and its tooltip says why.

The folder is the plugin setting **Flow workspace folder** (Settings, Plugins, Flow Studio) or, when it is empty, the
folder of the focused Orca workspace. Only workspaces on this computer are supported. Like `flow serve`, opening a
folder that has no `flow.graph.json` creates a starter one and a `.flow-studio/` data folder in it. The **Flow command**
setting names the CLI (`flow` by default, or a full path).

The server listens on a free loopback port with a fresh session token for each start. The tab opens with the Studio's
**Orca** look (`skin=orca`); its light or dark mode follows what the tab reports as the system's preference, since
Orca's plugin API does not tell a plugin which mode Orca shows. The Studio's Settings can switch it.

## Requirements

- Orca 1.4.248 or later, with plugins turned on.
- The `flow` CLI on PATH (`npm install -g flow-studio-cli`), or its path in the **Flow command** setting.

## Install

From this folder, `orca plugin install .` (or `orca plugin dev load .` while developing). Orca shows the access the
plugin asks for and needs your approval: its own Node.js worker (to start `flow serve` and run `orca tab create`), read
access to your workspaces (to find the focused workspace's folder), notifications (for errors) and its own settings.

## Develop

- `src/worker.ts`: the commands, the status bar item and the choice of folder.
- `src/studio-launcher.ts`: starting and stopping `flow serve`, and opening the tab through the Orca CLI.

```sh
orca plugin types .                                  # writes .orca/types (not versioned), which tsconfig.json extends
orca plugin validate .
orca plugin test .                                   # src/worker.test.ts, with a launcher that starts no process
node ../node_modules/typescript/bin/tsc -p .         # type check (no build step: Orca transpiles the TypeScript)
orca plugin dev watch .                              # loads this folder into Orca with live reload and logs
```
