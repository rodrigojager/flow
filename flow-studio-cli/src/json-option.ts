import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from 'flow-studio-shared';

/**
 * A command-line JSON value given inline or as `@file` (relative to the current folder). A bad value throws the message
 * `invalidKey` with `{option}` and `{detail}`, so each command names the option in its own words.
 */
export async function parseJsonOption(option: string, raw: string, invalidKey: string): Promise<unknown> {
    try {
        return JSON.parse(raw.startsWith('@') ? await readFile(path.resolve(raw.slice(1)), 'utf8') : raw) as unknown;
    } catch (error) {
        throw new Error(t(invalidKey, { option, detail: error instanceof Error ? error.message : String(error) }));
    }
}
