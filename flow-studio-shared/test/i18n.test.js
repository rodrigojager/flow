'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cliRoot = path.resolve(__dirname, '../../flow-studio-cli');
// The CLI resolves the shared package through the workspace link; use the same instance so every bundle lands in one registry.
const shared = require(require.resolve('@cybervinci/flow-shared', { paths: [cliRoot] }));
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

test('a validation error follows FLOW_LOCALE', () => {
    const script = [
        `const { validateFlowStudioGraph, FLOW_STUDIO_SCHEMA_VERSION } = require(${JSON.stringify(path.resolve(__dirname, '../lib'))});`,
        `const result = validateFlowStudioGraph({ version: FLOW_STUDIO_SCHEMA_VERSION, id: 'g', name: 'g', start: 'missing', nodes: [{ id: 'a', type: 'end', label: 'A' }], edges: [] });`,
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
