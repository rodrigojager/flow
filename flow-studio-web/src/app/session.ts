import { FlowApiClient } from '../api/client';
import { currentLocale } from '../i18n';

const TOKEN_STORAGE_KEY = 'flow-studio-token';

/**
 * The session token `flow serve` printed in its URL (`/?token=...`). It is read from the URL first and kept in
 * sessionStorage so a reload of a deep link without the query still works in the same tab.
 */
export function readSessionToken(): string {
    const fromUrl = new URLSearchParams(window.location.search).get('token');
    try {
        if (fromUrl) sessionStorage.setItem(TOKEN_STORAGE_KEY, fromUrl);
        return fromUrl || sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
    } catch {
        return fromUrl || '';
    }
}

let client: FlowApiClient | undefined;

/** The API client of this page, bound to the session token and the current language. */
export function api(): FlowApiClient {
    return (client ??= new FlowApiClient({ token: readSessionToken(), locale: currentLocale }));
}
