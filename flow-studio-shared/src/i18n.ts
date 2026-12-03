import { createInstance, type i18n as I18nInstance } from 'i18next';
import ICU from 'i18next-icu';
import { AsyncLocalStorage } from 'node:async_hooks';

/** Languages every bundle must provide (ADR-0004: English source, complete pt-BR catalog). */
export const FLOW_LOCALES = ['en', 'pt-BR'] as const;
export type FlowLocale = typeof FLOW_LOCALES[number];

/** One flat bundle per language; values use ICU syntax with `{name}` placeholders. */
export type FlowMessageBundle = Record<string, string>;
export type FlowMessageBundles = Record<FlowLocale, FlowMessageBundle>;

const registry = new Map<string, FlowMessageBundles>();
let instance: I18nInstance | undefined;
let currentLocale: FlowLocale | undefined;
const requestLocale = new AsyncLocalStorage<FlowLocale>();

function engine(): I18nInstance {
    if (instance) return instance;
    const created = createInstance();
    created.use(ICU).init({
        lng: processLocale(),
        fallbackLng: 'en',
        supportedLngs: [...FLOW_LOCALES],
        resources: {},
        initAsync: false,
        keySeparator: false,
        nsSeparator: false,
        returnNull: false
    } as Parameters<I18nInstance['init']>[0]);
    for (const [namespace, bundles] of registry) addBundles(created, namespace, bundles);
    instance = created;
    return created;
}

function addBundles(target: I18nInstance, namespace: string, bundles: FlowMessageBundles): void {
    for (const language of FLOW_LOCALES) target.addResourceBundle(language, namespace, bundles[language] || {}, true, true);
}

/**
 * Registers the messages of one module. Keys are addressed as `<namespace>.<key>`;
 * registering the same namespace again merges the keys.
 */
export function registerMessages(namespace: string, bundles: FlowMessageBundles): void {
    if (!/^[a-zA-Z0-9_-]+$/.test(namespace)) throw new Error(`Invalid message namespace: ${namespace}`);
    const existing = registry.get(namespace);
    const merged = existing
        ? Object.fromEntries(FLOW_LOCALES.map(language => [language, { ...existing[language], ...bundles[language] }])) as FlowMessageBundles
        : { en: { ...bundles.en }, 'pt-BR': { ...bundles['pt-BR'] } };
    registry.set(namespace, merged);
    if (instance) addBundles(instance, namespace, merged);
}

/** Every registered namespace with its bundles, for key-parity checks. */
export function registeredMessages(): Record<string, FlowMessageBundles> {
    return Object.fromEntries([...registry].map(([namespace, bundles]) => [namespace, {
        en: { ...bundles.en }, 'pt-BR': { ...bundles['pt-BR'] }
    }]));
}

/** Translates `<namespace>.<key>`; falls back to English, then to the key itself. */
export function t(key: string, params?: Record<string, unknown>): string {
    const separator = key.indexOf('.');
    if (separator < 1) return key;
    const namespace = key.slice(0, separator);
    const local = key.slice(separator + 1);
    const target = engine();
    if (!target.exists(local, { ns: namespace })) return key;
    return String(target.t(local, { ...(params || {}), lng: locale(), ns: namespace, interpolation: { escapeValue: false } }));
}

/** Sets the process language, used whenever no request language is active. */
export function setLocale(value: string): FlowLocale {
    currentLocale = normalizeLocale(value);
    if (instance) instance.changeLanguage(currentLocale);
    return currentLocale;
}

/** Runs `fn` with `value` as the language of every message it produces, including in its async continuations. */
export function withLocale<T>(value: string, fn: () => T): T {
    return requestLocale.run(normalizeLocale(value), fn);
}

/** The language of the current request or run when one is active, else the process language. */
export function locale(): FlowLocale {
    return requestLocale.getStore() ?? processLocale();
}

/** The process language only (`FLOW_LOCALE`, `LANG`, `LC_ALL` or `setLocale`), ignoring any request language. */
export function processLocale(): FlowLocale {
    currentLocale ??= detectLocale();
    return currentLocale;
}

/** The first supported language of an `Accept-Language` header, by quality then order; undefined when none matches. */
export function localeFromAcceptLanguage(header: string | undefined): FlowLocale | undefined {
    if (!header) return undefined;
    const ranges = header.split(',').map((part, index) => {
        const [tag, ...parameters] = part.trim().split(';');
        const quality = parameters.map(parameter => parameter.trim()).find(parameter => parameter.startsWith('q='));
        const weight = quality ? Number(quality.slice(2)) : 1;
        return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, index };
    }).filter(range => range.tag && range.weight > 0);
    ranges.sort((left, right) => right.weight - left.weight || left.index - right.index);
    for (const range of ranges) {
        const matched = matchLocale(range.tag);
        if (matched) return matched;
    }
    return undefined;
}

/** `FLOW_LOCALE`, then `LANG` and `LC_ALL`, then `Intl`; English when nothing matches. */
export function detectLocale(env: Record<string, string | undefined> = process.env): FlowLocale {
    for (const candidate of [env.FLOW_LOCALE, env.LANG, env.LC_ALL]) {
        const normalized = candidate?.trim() ? matchLocale(candidate) : undefined;
        if (normalized) return normalized;
    }
    return matchLocale(Intl.DateTimeFormat().resolvedOptions().locale) || 'en';
}

function normalizeLocale(value: string): FlowLocale {
    return matchLocale(value) || 'en';
}

function matchLocale(value: string): FlowLocale | undefined {
    const tag = value.split('.')[0].replace('_', '-').toLowerCase();
    if (tag.startsWith('pt')) return 'pt-BR';
    if (tag.startsWith('en') || tag === 'c' || tag === 'posix') return 'en';
    return undefined;
}
