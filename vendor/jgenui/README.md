# jgenui archives

The six open (MIT) jgenui packages Flow depends on, as npm archives: `@jgenui/core`, `@jgenui/catalog`,
`@jgenui/text`, `@jgenui/kit`, `@jgenui/react` and `@jgenui/generator`, versions 0.5.0 (generator), 0.4.0 (kit, catalog, react) and 0.3.0 (core, text).

- Source: the jgenui repository at commit 670d59f, built with `pnpm pack:open`, which writes
  `jgenui-<name>-<version>.tgz` into its `packs/` folder.
- Consumers: `flow-studio-shared` (core, catalog), `flow-studio-cli` (core, catalog, text, generator) and
  `flow-studio-web` (core, catalog, kit, react), each with a `file:../vendor/jgenui/jgenui-<name>-<version>.tgz`
  dependency at an exact version.

## Updating

1. Replace the archives here with the new version's six archives (delete the old ones; keep one version only).
2. Change the `file:` paths in the three `package.json` files to the new file names.
3. Run `npm install` from the repository folder and commit the archives, the manifests and `package-lock.json` in one
   change.

Only these six open packages are ever vendored; the closed jgenui packages (engine, server, host, elements) never are.
