/**
 * Theme: `?theme=` first, then the system preference; the host IDE can switch it at any time with a
 * `flow-studio-theme` message from the parent window, `{ type: 'flow-studio-theme', theme, tokens }`, whose tokens are
 * CSS custom properties applied to the document (same contract as the current Studio).
 *
 * Skin: the look on top of the mode, `flow` (default) or `orca` (Orca's palette, corners and font, so the Studio opened
 * in an Orca tab looks like part of Orca). `?skin=` first, then the one this tab used last (sessionStorage, so in-app
 * navigation and reloads keep it), then `flow`. It sits on `<html data-skin>`; `data-theme` stays the mode.
 */
export type Theme = 'dark' | 'light';
export type Skin = 'flow' | 'orca';

export const SKINS: readonly Skin[] = ['flow', 'orca'];
const SKIN_STORAGE_KEY = 'flow-studio-skin';

const isSkin = (value: unknown): value is Skin => value === 'flow' || value === 'orca';

export function initialTheme(search = window.location.search): Theme {
    const requested = new URLSearchParams(search).get('theme');
    if (requested === 'dark' || requested === 'light') return requested;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(theme: string): void {
    document.documentElement.dataset.theme = theme || 'dark';
}

export function initialSkin(search = window.location.search): Skin {
    const requested = new URLSearchParams(search).get('skin');
    if (isSkin(requested)) return requested;
    try {
        const stored = sessionStorage.getItem(SKIN_STORAGE_KEY);
        if (isSkin(stored)) return stored;
    } catch {
        // storage unavailable: the default below
    }
    return 'flow';
}

export function currentSkin(): Skin {
    const skin = document.documentElement.dataset.skin;
    return isSkin(skin) ? skin : 'flow';
}

export function applySkin(skin: Skin): void {
    document.documentElement.dataset.skin = skin;
    try {
        sessionStorage.setItem(SKIN_STORAGE_KEY, skin);
    } catch {
        // storage unavailable: the skin lasts until the page reloads
    }
}

/** Applies the initial theme and skin and listens to the host's theme messages; returns the cleanup. */
export function installTheme(): () => void {
    applyTheme(initialTheme());
    applySkin(initialSkin());
    const onMessage = (event: MessageEvent) => {
        if (event.source !== window.parent) return;
        if (event.data?.type !== 'flow-studio-theme') return;
        applyTheme(event.data.theme || 'dark');
        for (const [key, value] of Object.entries(event.data.tokens || {})) {
            if (typeof value === 'string') document.documentElement.style.setProperty(key, value);
        }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
}
