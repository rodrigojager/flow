'use strict';

// Every bundle the CLI registers (its own messages and every feature's) has the same keys and the same
// ICU placeholders in English and pt-BR (ADR-0004).

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');

const lib = path.resolve(__dirname, '../lib');
// The CLI's own copy of the shared package, so every bundle lands in the registry read here.
const { FLOW_LOCALES, registeredMessages } = require(require.resolve('flow-studio-shared', { paths: [lib] }));
const { HOST_FEATURES } = require(path.join(lib, 'features/index.js'));
for (const bundle of ['cli', 'server', 'tui', 'runs']) require(path.join(lib, 'messages', `${bundle}.js`));

const CLI_NAMESPACES = ['cli', 'server', 'tui', 'runs', ...HOST_FEATURES.filter(feature => feature.messages).map(feature => feature.id)];

/** The ICU argument names of a message, ignoring quoted literal braces. */
function placeholders(message) {
    const unquoted = message.replace(/'[{}][^']*'/g, '');
    return [...new Set([...unquoted.matchAll(/\{\s*([A-Za-z_]\w*)\s*[,}]/g)].map(match => match[1]))].sort();
}

test('every CLI bundle is registered', () => {
    const registered = Object.keys(registeredMessages());
    for (const namespace of CLI_NAMESPACES) assert.ok(registered.includes(namespace), `missing bundle ${namespace}`);
});

test('every CLI bundle has the same keys and placeholders in English and pt-BR', () => {
    const registered = registeredMessages();
    const problems = [];
    for (const namespace of CLI_NAMESPACES) {
        const bundles = registered[namespace];
        for (const language of FLOW_LOCALES) {
            for (const key of Object.keys(bundles.en)) if (!(key in bundles[language])) problems.push(`${namespace}.${key} missing in ${language}`);
            for (const key of Object.keys(bundles[language])) if (!(key in bundles.en)) problems.push(`${namespace}.${key} missing in en`);
        }
        for (const [key, english] of Object.entries(bundles.en)) {
            const translated = bundles['pt-BR'][key];
            if (translated === undefined) continue;
            if (placeholders(english).join() !== placeholders(translated).join()) {
                problems.push(`${namespace}.${key} placeholders differ: en [${placeholders(english)}] / pt-BR [${placeholders(translated)}]`);
            }
        }
    }
    assert.deepEqual(problems, []);
});
