import { createInterface } from 'node:readline';
import type { Lang, Script, ScriptStep } from '@jgenui/core';
import { dialogRecipe, jgenuiCatalog, locale, t, validateDialogAnswer } from 'flow-studio-shared';
import { jgenuiText } from '../../jgenui';
import type { FlowOpenDialog } from './answer';

const MAX_ROUNDS = 5;
/** Replies refused in a row before the terminal gives up on one step. */
const MAX_ATTEMPTS = 5;

/** Reads one line after printing `prompt`; `undefined` when the input ended. */
export type FlowDialogLineReader = (prompt: string) => Promise<string | undefined>;

let reader: FlowDialogLineReader | undefined;

/** Replaces the terminal's line reader (tests type the replies without a terminal); no argument restores standard input. */
export function setDialogReader(next?: FlowDialogLineReader): void {
    reader = next;
}

/**
 * The dialog's script (jgenui's `buildScript` on its recipe) without its title and message, which the channels show
 * themselves before Flow's viewers. `buildScript` merges the title, the message and the surface's leading texts into
 * one `show` step; only the title and message are cut from it.
 */
export function dialogScript(dialog: FlowOpenDialog['dialog'], lang: Lang): Script {
    const recipe = dialogRecipe(dialog);
    const script = jgenuiText().buildScript(recipe, jgenuiCatalog().baseCatalog, undefined, { lang });
    const header = [recipe.title, ...(recipe.message ? ['', recipe.message] : []), ''].join('\n');
    const [first, ...rest] = script.steps;
    if (first?.kind !== 'show' || !`${first.text}\n`.startsWith(header)) return script;
    const remainder = `${first.text}\n`.slice(header.length).replace(/^\n+/, '').replace(/\n$/, '');
    return { ...script, steps: remainder.trim() ? [{ kind: 'show', text: remainder }, ...rest] : rest };
}

/** Standard input, line by line, with prompts on standard error (standard output carries the run's JSON). */
function standardInput(): { read: FlowDialogLineReader; close(): void } {
    if (reader) return { read: reader, close: () => undefined };
    const lines = createInterface({ input: process.stdin, terminal: false });
    const iterator = lines[Symbol.asyncIterator]();
    return {
        read: async prompt => {
            process.stderr.write(prompt);
            const next = await iterator.next();
            return next.done ? undefined : next.value;
        },
        close: () => lines.close()
    };
}

/**
 * Asks an open dialog in the terminal with jgenui's text channel: the dialog's script (`buildScript`) printed step by
 * step with `formatTerminal`, Flow's viewers after the title and message, replies read with `parseReply` (asked again
 * with the reason when refused) and "Other…" read with `formatTerminalTyped` and `parseTypedValue`. `collectAnswer`
 * builds the answer, checked with the server's own validation; the fields with errors are asked again (up to five
 * rounds). The built-in strings follow the run's language.
 */
export async function askDialogInTerminal(open: FlowOpenDialog, write: (line: string) => void = line => process.stderr.write(`${line}\n`)): Promise<{ action: string; data: Record<string, unknown> }> {
    const text = jgenuiText();
    const options = { lang: locale() };
    const script = dialogScript(open.dialog, options.lang);
    const input = standardInput();
    try {
        write(`\n${open.dialog.title}`);
        if (open.dialog.message) write(open.dialog.message);
        for (const viewer of open.show) {
            if (typeof viewer.text === 'string' && viewer.text) write(`\n${viewer.title ? `${viewer.title}\n` : ''}${viewer.text}`);
            else if (viewer.data !== undefined) write(`\n${viewer.title ? `${viewer.title}\n` : ''}${JSON.stringify(viewer.data, null, 2)}`);
            else write(t('dialog.telegram.onComputer', { what: viewer.title || viewer.kind }));
        }

        const askStep = async (step: ScriptStep): Promise<unknown> => {
            for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
                const line = await input.read(text.formatTerminal(step, options));
                if (line === undefined) throw new Error(t('dialog.terminal.noInput'));
                let reply = text.parseReply(step, line, options);
                // "Other…": the next line is the person's own value.
                while (reply.ok && reply.askTyped) {
                    const own = await input.read(text.formatTerminalTyped(step, options));
                    if (own === undefined) throw new Error(t('dialog.terminal.noInput'));
                    const picked = reply.value;
                    reply = text.parseTypedValue(step, own, picked, options);
                    if (!reply.ok) {
                        write(reply.message);
                        reply = { ok: true, value: picked, askTyped: true };
                    }
                }
                if (reply.ok) return reply.value;
                write(reply.message);
            }
            throw new Error(t('dialog.terminal.tooManyAttempts'));
        };

        const values: Record<string, unknown> = {};
        let action = '';
        let pending = script.steps;
        for (let round = 0; round < MAX_ROUNDS; round += 1) {
            for (const step of pending) {
                if (step.kind === 'ask') values[step.id] = await askStep(step);
                else if (step.kind === 'actions') action = String(await askStep(step));
                else write(text.formatTerminal(step, options));
            }
            const answer = text.collectAnswer(script, values, action);
            const validation = validateDialogAnswer(open.config, answer);
            if (validation.valid) return answer;
            write(t('dialog.terminal.invalid'));
            for (const error of validation.errors) write(`- ${error.message}`);
            const failed = new Set(validation.errors.map(error => error.field.split('/')[0]));
            const asks = script.steps.filter((step): step is Extract<ScriptStep, { kind: 'ask' }> => step.kind === 'ask');
            const again = asks.filter(step => failed.has(step.path.slice(1).split('/')[0]));
            // Asked again, a step offers the value given before as its default.
            for (const step of asks) if (values[step.id] !== undefined) step.default = values[step.id];
            pending = [...(again.length ? again : asks), ...script.steps.filter(step => step.kind === 'actions')];
        }
        throw new Error(t('dialog.terminal.tooManyAttempts'));
    } finally {
        input.close();
    }
}
