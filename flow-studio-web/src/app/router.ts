import { useSyncExternalStore } from 'react';
import { SCREEN_ROUTES, type ScreenRoute } from './routes';

/** Query parameters that follow every navigation (session token and theme requested by the host). */
const STICKY_PARAMS = ['token', 'theme'];

export interface RouteMatch {
    route: ScreenRoute;
    params: Record<string, string>;
    query: URLSearchParams;
}

export function matchRoute(pathname: string, search = ''): RouteMatch | undefined {
    const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    for (const route of SCREEN_ROUTES) {
        const names: string[] = [];
        const pattern = new RegExp(`^${route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => { names.push(name); return '([^/]+)'; })}$`);
        const found = pattern.exec(clean);
        if (found) {
            return {
                route,
                params: Object.fromEntries(names.map((name, index) => [name, decodeURIComponent(found[index + 1])])),
                query: new URLSearchParams(search)
            };
        }
    }
    return undefined;
}

/** Builds an in-app href that keeps the sticky query parameters of the current page. */
export function href(target: string): string {
    const url = new URL(target, window.location.origin);
    const current = new URLSearchParams(window.location.search);
    for (const name of STICKY_PARAMS) {
        const value = current.get(name);
        if (value && !url.searchParams.has(name)) url.searchParams.set(name, value);
    }
    return `${url.pathname}${url.search}${url.hash}`;
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
window.addEventListener('popstate', notify);

export function navigate(target: string, options: { replace?: boolean } = {}): void {
    const next = href(target);
    if (options.replace) history.replaceState(null, '', next);
    else history.pushState(null, '', next);
    notify();
}

function snapshot(): string {
    return `${window.location.pathname}${window.location.search}`;
}

/** The current location; re-renders on navigation. */
export function useLocation(): { pathname: string; search: string } {
    const current = useSyncExternalStore(
        listener => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        snapshot
    );
    const url = new URL(current, window.location.origin);
    return { pathname: url.pathname, search: url.search };
}
