// The `studio` theme (ADR-0003): every --jgenui-* token the kit declares is set on [data-jgenui] from a Studio token,
// with no :root rule, so jgenui follows the Studio's tokens in both modes and the Studio's own screens keep their look.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { initialSkin } from '../../src/app/theme';

// Read raw from disk: vitest hands CSS imports over empty.
const raw = (file: string | URL) => readFileSync(file, 'utf8');
const kitTokens = raw(createRequire(import.meta.url).resolve('@jgenui/kit/styles/tokens.css'));
const studioTheme = raw(new URL('../../src/dialog/studio-theme.css', import.meta.url));
const studioTokens = raw(new URL('../../src/design/tokens.css', import.meta.url));

const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const declared = (css: string, prefix: string) => new Set([...withoutComments(css).matchAll(new RegExp(`(${prefix}[a-z0-9-]+)\\s*:`, 'g'))].map(match => match[1]));

describe('studio-theme.css', () => {
    const theme = withoutComments(studioTheme);
    const declarations = new Map([...theme.matchAll(/(--jgenui-[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
    const studio = declared(studioTokens, '--');

    it('is one unlayered rule on [data-jgenui], with no :root rule', () => {
        expect(theme).not.toMatch(/:root/);
        expect(theme).not.toMatch(/@layer/);
        expect([...theme.matchAll(/([^{}]+)\{/g)].map(match => match[1].trim())).toEqual(['[data-jgenui]']);
    });

    it('sets every token of the kit from a var() of a Studio token', () => {
        const kit = declared(kitTokens, '--jgenui-');
        expect(kit.size).toBeGreaterThan(30);
        for (const token of kit) {
            const value = declarations.get(token);
            expect(value, token).toBeDefined();
            const used = [...value!.matchAll(/var\((--[a-z0-9-]+)\)/g)].map(match => match[1]);
            expect(used.length, `${token}: ${value}`).toBeGreaterThan(0);
            for (const name of used) expect(studio.has(name), `${token} reads ${name}`).toBe(true);
        }
    });

    it('maps the named tokens as the architecture decided', () => {
        expect(declarations.get('--jgenui-background')).toBe('var(--panel)');
        expect(declarations.get('--jgenui-foreground')).toBe('var(--tx)');
        expect(declarations.get('--jgenui-primary')).toBe('var(--primary-from)');
        expect(declarations.get('--jgenui-primary-foreground')).toBe('var(--on-primary)');
        expect(declarations.get('--jgenui-border')).toBe('var(--line2)');
        expect(declarations.get('--jgenui-input')).toBe('var(--line2)');
        expect(declarations.get('--jgenui-ring')).toBe('var(--focus)');
        expect(declarations.get('--jgenui-radius')).toBe('var(--radius)');
        expect(declarations.get('--jgenui-font')).toBe('var(--font-sans)');
        expect(declarations.get('--jgenui-font-mono')).toBe('var(--font-mono)');
    });
});

describe('Orca skin in tokens.css', () => {
    const css = withoutComments(studioTokens);
    const block = (selector: string) => {
        const start = css.indexOf(`${selector} {`);
        return start < 0 ? '' : css.slice(start, css.indexOf('}', start));
    };
    const flowDark = declared(block(":root,\n:root[data-theme='dark']"), '--');

    it('has a shared block and one per mode, overriding only tokens the Flow look declares', () => {
        for (const selector of [":root[data-skin='orca']", ":root[data-skin='orca'][data-theme='dark']", ":root[data-skin='orca'][data-theme='light']"]) {
            const tokens = declared(block(selector), '--');
            expect(tokens.size, selector).toBeGreaterThan(4);
            for (const token of tokens) expect(flowDark.has(token), `${selector}: ${token}`).toBe(true);
        }
    });

    it('takes Orca\'s neutral surfaces and corners', () => {
        expect(block(":root[data-skin='orca']")).toMatch(/--radius-lg: 10px;[\s\S]*--font-sans: Geist/);
        expect(block(":root[data-skin='orca'][data-theme='dark']")).toMatch(/--bg: #0a0a0a;[\s\S]*--panel: #171717;/);
        expect(block(":root[data-skin='orca'][data-theme='light']")).toMatch(/--bg: #ffffff;[\s\S]*--on-primary: #fafafa;/);
    });
});

describe('skin of the page (app/theme.ts)', () => {
    it('takes ?skin= first, ignores an unknown skin and falls back to flow', () => {
        expect(initialSkin('?token=t&skin=orca')).toBe('orca');
        expect(initialSkin('?skin=flow')).toBe('flow');
        expect(initialSkin('?skin=neon')).toBe('flow');
        expect(initialSkin('')).toBe('flow');
    });
});
