/**
 * First-use access to the open jgenui packages the engine needs (ADR-0016). No module reached at start imports
 * `@jgenui/*` except with `import type`; code calls these functions where it first needs a package.
 */
let core: typeof import('@jgenui/core') | undefined;
let catalog: typeof import('@jgenui/catalog') | undefined;

/** `@jgenui/core`: recipe envelope, catalog contract, `validateRecipe`, `validateAnswer`. */
export function jgenuiCore(): typeof import('@jgenui/core') {
    if (!core) core = require('@jgenui/core') as typeof import('@jgenui/core');
    return core;
}

/** `@jgenui/catalog`: the base catalog (`baseCatalog`, `jgenui-base@0.1.0`). */
export function jgenuiCatalog(): typeof import('@jgenui/catalog') {
    if (!catalog) catalog = require('@jgenui/catalog') as typeof import('@jgenui/catalog');
    return catalog;
}
