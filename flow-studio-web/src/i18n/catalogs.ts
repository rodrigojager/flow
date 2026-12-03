/**
 * Message catalogs: one JSON bundle per screen or area, under `en/` (source) and `pt-BR/` (complete translation).
 * A bundle file `<area>.json` is reachable as `t('<area>.<key>')`. Messages use ICU syntax (`{name}`, plural, select).
 * A new screen adds its two files; nothing else needs editing.
 */
export const LOCALES = ['en', 'pt-BR'] as const;
export type Locale = (typeof LOCALES)[number];

export type Catalog = { [key: string]: string | Catalog };

const modules = import.meta.glob<{ default: Catalog }>('./{en,pt-BR}/*.json', { eager: true });

function collect(locale: Locale): Record<string, Catalog> {
    const prefix = `./${locale}/`;
    return Object.fromEntries(
        Object.entries(modules)
            .filter(([file]) => file.startsWith(prefix))
            .map(([file, module]) => [file.slice(prefix.length, -'.json'.length), module.default])
    );
}

export const bundlesByLocale: Record<Locale, Record<string, Catalog>> = {
    en: collect('en'),
    'pt-BR': collect('pt-BR')
};
