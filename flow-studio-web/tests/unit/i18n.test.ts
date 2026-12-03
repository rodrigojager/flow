import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const catalogs = fileURLToPath(new URL('../../src/i18n/', import.meta.url));
const LOCALES = ['en', 'pt-BR'];

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, value] of Object.entries(tree)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (typeof value === 'string') out.set(path, value);
        else for (const [inner, text] of flatten(value, path)) out.set(inner, text);
    }
    return out;
}

function load(locale: string): Map<string, string> {
    const all = new Map<string, string>();
    for (const file of readdirSync(join(catalogs, locale)).filter(name => name.endsWith('.json'))) {
        const tree = JSON.parse(readFileSync(join(catalogs, locale, file), 'utf-8')) as Tree;
        for (const [key, text] of flatten(tree, file.slice(0, -'.json'.length))) all.set(key, text);
    }
    return all;
}

/** Top-level ICU argument names (`{name}`, `{count, plural, ...}`). */
function argumentsOf(text: string): string[] {
    return [...text.matchAll(/\{\s*([a-zA-Z_][\w]*)\s*(?:[,}])/g)].map(match => match[1]).sort();
}

describe('message catalogs', () => {
    const bundles = Object.fromEntries(LOCALES.map(locale => [locale, load(locale)]));

    it('have the same bundle files in every locale', () => {
        const files = LOCALES.map(locale => readdirSync(join(catalogs, locale)).sort());
        for (const list of files) expect(list).toEqual(files[0]);
    });

    it('have every key in English and pt-BR', () => {
        const english = [...bundles.en.keys()].sort();
        const portuguese = [...bundles['pt-BR'].keys()].sort();
        expect(portuguese.filter(key => !bundles.en.has(key))).toEqual([]);
        expect(english.filter(key => !bundles['pt-BR'].has(key))).toEqual([]);
    });

    it('use the same placeholders in both languages and no empty message', () => {
        for (const [key, text] of bundles.en) {
            expect(text.trim(), key).not.toBe('');
            expect(argumentsOf(bundles['pt-BR'].get(key) ?? ''), key).toEqual(argumentsOf(text));
        }
    });
});
