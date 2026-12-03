import i18next from 'i18next';
import ICU from 'i18next-icu';
import { useSyncExternalStore } from 'react';
import { bundlesByLocale, LOCALES, type Locale } from './catalogs';

export { LOCALES, type Locale } from './catalogs';

/** localStorage key holding the user's chosen locale. */
export const LOCALE_STORAGE_KEY = 'flow-studio-locale';

const i18n = i18next.createInstance();
void i18n.use(ICU).init({
    lng: 'en',
    fallbackLng: 'en',
    supportedLngs: [...LOCALES],
    load: 'currentOnly',
    initAsync: false,
    interpolation: { escapeValue: false },
    returnNull: false,
    resources: Object.fromEntries(LOCALES.map(locale => [locale, { translation: bundlesByLocale[locale] }]))
});

export function isLocale(value: unknown): value is Locale {
    return LOCALES.some(locale => locale === value);
}

/** Picks the first supported locale from browser language tags; English when none matches. */
export function pickLocale(languages: readonly string[]): Locale {
    for (const language of languages) {
        const base = language.toLowerCase().split('-')[0];
        if (base === 'pt') return 'pt-BR';
        if (base === 'en') return 'en';
    }
    return 'en';
}

function storedLocale(): Locale | undefined {
    try {
        const value = localStorage.getItem(LOCALE_STORAGE_KEY);
        return isLocale(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

/** Stored choice, then the browser (or OS) languages, then English. */
export function detectLocale(): Locale {
    return storedLocale() ?? pickLocale(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]);
}

function applyLocale(locale: Locale): void {
    if (typeof document !== 'undefined') document.documentElement.lang = locale;
    void i18n.changeLanguage(locale);
}

export function initializeLocale(): Locale {
    const locale = detectLocale();
    applyLocale(locale);
    return locale;
}

/** Switches the locale and remembers it for this user. */
export function setLocale(locale: Locale): void {
    try {
        localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
        // Storage may be unavailable (private mode); the switch still applies to this page.
    }
    applyLocale(locale);
}

export function currentLocale(): Locale {
    return isLocale(i18n.language) ? i18n.language : 'en';
}

export function t(key: string, params?: Record<string, unknown>): string {
    return i18n.t(key, params ?? {});
}

function subscribe(listener: () => void): () => void {
    i18n.on('languageChanged', listener);
    return () => i18n.off('languageChanged', listener);
}

/** Re-renders the caller when the locale changes and returns the active locale. */
export function useLocale(): Locale {
    return useSyncExternalStore(subscribe, currentLocale, () => 'en');
}
