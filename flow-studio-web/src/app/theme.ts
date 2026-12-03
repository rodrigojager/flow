/**
 * Theme: `?theme=` first, then the system preference; the host IDE can switch it at any time with a
 * `flow-studio-theme` message from the parent window, `{ type: 'flow-studio-theme', theme, tokens }`, whose tokens are
 * CSS custom properties applied to the document (same contract as the current Studio).
 */
export type Theme = 'dark' | 'light';

export function initialTheme(search = window.location.search): Theme {
    const requested = new URLSearchParams(search).get('theme');
    if (requested === 'dark' || requested === 'light') return requested;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyTheme(theme: string): void {
    document.documentElement.dataset.theme = theme || 'dark';
}

/** Applies the initial theme and listens to the host's theme messages; returns the cleanup. */
export function installTheme(): () => void {
    applyTheme(initialTheme());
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
