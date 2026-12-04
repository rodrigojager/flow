/**
 * First-use access to the open jgenui packages the CLI needs besides the shared ones (ADR-0016). No module reached at
 * start imports `@jgenui/*` except with `import type`; `@jgenui/generator` is a heavy module (FLOW_HEAVY_MODULES).
 */
let text: typeof import('@jgenui/text') | undefined;
let generator: typeof import('@jgenui/generator') | undefined;

/** `@jgenui/text`: scripts, Telegram and terminal formatters, reply parsing. */
export function jgenuiText(): typeof import('@jgenui/text') {
    if (!text) text = require('@jgenui/text') as typeof import('@jgenui/text');
    return text;
}

/** `@jgenui/generator`: model interface, replay model, prompt, generate and repair; loads a model SDK (about 0.5 s). */
export function jgenuiGenerator(): typeof import('@jgenui/generator') {
    if (!generator) generator = require('@jgenui/generator') as typeof import('@jgenui/generator');
    return generator;
}
