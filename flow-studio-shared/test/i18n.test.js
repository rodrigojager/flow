'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cliRoot = path.resolve(__dirname, '../../flow-studio-cli');
// The CLI resolves the shared package through the workspace link; use the same instance so every bundle lands in one registry.
const shared = require(require.resolve('flow-studio-shared', { paths: [cliRoot] }));
const { FEATURES, HOST_FEATURES } = require(path.join(cliRoot, 'lib/features/index.js'));
for (const bundle of ['cli', 'server', 'tui', 'runs']) require(path.join(cliRoot, 'lib/messages', `${bundle}.js`));

const { BLOCK_HANDLERS, FLOW_LOCALES, registeredMessages, setLocale, t } = shared;

function placeholders(message) {
    const unquoted = message.replace(/'[{}][^']*'/g, '');
    return [...unquoted.matchAll(/\{\s*([A-Za-z_]\w*)\s*[,}]/g)].map(match => match[1]).sort();
}

test('every bundle of the engine, blocks, features and CLI is registered', () => {
    assert.ok(BLOCK_HANDLERS.length > 0);
    assert.ok(FEATURES.length > 0);
    const namespaces = Object.keys(registeredMessages());
    for (const namespace of ['engine', 'cli', 'server', 'tui', 'runs']) assert.ok(namespaces.includes(namespace), `missing namespace ${namespace}`);
    for (const feature of HOST_FEATURES) if (feature.messages) assert.ok(namespaces.includes(feature.id), `missing feature bundle ${feature.id}`);
});

test('no bundle misses a key in any language and placeholders match', () => {
    const problems = [];
    for (const [namespace, bundles] of Object.entries(registeredMessages())) {
        const english = bundles.en;
        for (const language of FLOW_LOCALES) {
            for (const key of Object.keys(english)) if (!(key in bundles[language])) problems.push(`${namespace}.${key} missing in ${language}`);
            for (const key of Object.keys(bundles[language])) if (!(key in english)) problems.push(`${namespace}.${key} missing in en`);
        }
        for (const [key, message] of Object.entries(english)) {
            const translated = bundles['pt-BR'][key];
            if (translated !== undefined && placeholders(message).join() !== placeholders(translated).join()) {
                problems.push(`${namespace}.${key} placeholders differ: en ${placeholders(message)} / pt-BR ${placeholders(translated)}`);
            }
        }
    }
    assert.deepEqual(problems, []);
});

test('every message renders in every language', () => {
    const failures = [];
    try {
        for (const language of FLOW_LOCALES) {
            setLocale(language);
            for (const [namespace, bundles] of Object.entries(registeredMessages())) {
                for (const key of Object.keys(bundles[language])) {
                    const params = Object.fromEntries(placeholders(bundles[language][key]).map(name => [name, 'x']));
                    const rendered = t(`${namespace}.${key}`, params);
                    if (rendered === `${namespace}.${key}` || rendered.includes('{x}')) failures.push(`${language} ${namespace}.${key}`);
                }
            }
        }
    } finally {
        setLocale(process.env.FLOW_LOCALE || 'en');
    }
    assert.deepEqual(failures, []);
});

test('withLocale sets the language of t and locale() for its callback only', () => {
    const before = shared.processLocale();
    const otherLanguage = before === 'en' ? 'pt-BR' : 'en';
    const inside = shared.withLocale(otherLanguage, () => ({ current: shared.locale(), process: shared.processLocale(), text: t('engine.event.runCompleted') }));
    assert.equal(inside.current, otherLanguage);
    assert.equal(inside.process, before);
    assert.equal(inside.text, otherLanguage === 'en' ? 'Flow completed.' : 'Fluxo concluído.');
    assert.equal(shared.locale(), before);
    assert.equal(shared.withLocale('pt_BR.UTF-8', () => shared.locale()), 'pt-BR');
    assert.equal(shared.withLocale('fr', () => shared.locale()), 'en');
});

test('nested withLocale calls restore the outer language', () => {
    shared.withLocale('en', () => {
        assert.equal(shared.locale(), 'en');
        shared.withLocale('pt-BR', () => assert.equal(t('engine.event.runCompleted'), 'Fluxo concluído.'));
        assert.equal(t('engine.event.runCompleted'), 'Flow completed.');
    });
});

test('two overlapping async calls keep their own language across awaits', async () => {
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const run = (language, delays) => shared.withLocale(language, async () => {
        const seen = [];
        for (const ms of delays) {
            await pause(ms);
            seen.push(t('engine.event.runCompleted'));
        }
        return seen;
    });
    const [english, portuguese] = await Promise.all([run('en', [5, 1, 8, 2]), run('pt-BR', [1, 7, 2, 6])]);
    assert.deepEqual(english, Array(4).fill('Flow completed.'));
    assert.deepEqual(portuguese, Array(4).fill('Fluxo concluído.'));
});

test('localeFromAcceptLanguage picks the first supported tag by quality and order', () => {
    const { localeFromAcceptLanguage } = shared;
    assert.equal(localeFromAcceptLanguage('pt-BR,pt;q=0.9'), 'pt-BR');
    assert.equal(localeFromAcceptLanguage('fr'), undefined);
    assert.equal(localeFromAcceptLanguage(undefined), undefined);
    assert.equal(localeFromAcceptLanguage(''), undefined);
    assert.equal(localeFromAcceptLanguage('en-US,en;q=0.9'), 'en');
    assert.equal(localeFromAcceptLanguage('fr-FR,pt;q=0.8,en;q=0.5'), 'pt-BR');
    assert.equal(localeFromAcceptLanguage('en;q=0.4, pt-BR;q=0.7'), 'pt-BR');
    assert.equal(localeFromAcceptLanguage('pt;q=0, en'), 'en');
    assert.equal(localeFromAcceptLanguage('*'), undefined);
});

test('a validation error follows FLOW_LOCALE', () => {
    const script = [
        `const { validateFlowStudioGraph, FLOW_GRAPH_FORMAT } = require(${JSON.stringify(path.resolve(__dirname, '../lib'))});`,
        `const result = validateFlowStudioGraph({ format: FLOW_GRAPH_FORMAT, id: 'g', name: 'g', start: 'missing', nodes: [{ id: 'a', type: 'end', label: 'A' }], edges: [] });`,
        `process.stdout.write(result.errors.find(issue => issue.code === 'graph.start.unknown').message);`
    ].join('\n');
    const run = locale => spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, FLOW_LOCALE: locale } });
    const english = run('en');
    const portuguese = run('pt-BR');
    assert.equal(english.status, 0, english.stderr);
    assert.equal(portuguese.status, 0, portuguese.stderr);
    assert.equal(english.stdout, 'The start node "missing" does not exist.');
    assert.equal(portuguese.stdout, 'O nó inicial "missing" não existe.');
});
