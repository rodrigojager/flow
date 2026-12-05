# Coding standards: flow

The rules a review checks in this repository, beyond what the formatter, the linter and the type checker already enforce. A rule written here wins over any general baseline. Keep each rule short: the rule, one example from this code, and how a reviewer checks it.

Few rules are established yet. Where this file says nothing, reviews use the general baseline.

## Names

## Organization

- `flow-studio-orca-plugin/` keeps the style of Orca's plugin templates (2-space indent, no semicolons) and its own
  `tsconfig.json`; the npm packages keep 4 spaces and semicolons. Example: `flow-studio-orca-plugin/src/worker.ts`.
  Check: a change to the plugin does not reformat it to the packages' style, nor the reverse.

## Reuse

## Styles and UI

## Enforced by tooling
