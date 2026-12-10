process.env.FLOW_LOCALE = 'pt-BR';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const packageJson = require('../package.json');

const entrypoint = path.resolve(__dirname, '../lib/index.js');

const runFlow = (args, locale) => spawnSync(process.execPath, [entrypoint, ...args], {
    encoding: 'utf8',
    env: locale ? { ...process.env, FLOW_LOCALE: locale } : process.env
});

test('the public package exposes only the short flow executable', () => {
    assert.deepEqual(packageJson.bin, { flow: 'lib/index.js' });
});

test('the public CLI identifies itself as flow and prints only short commands', () => {
    const version = runFlow(['--version']);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), `flow ${packageJson.version}`);

    const help = runFlow(['--help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /flow template/);
    assert.match(help.stdout, /flow serve/);
    assert.doesNotMatch(help.stdout, /flow-studio (?:template|serve|run|author|tui)/);
});

test('CLI messages follow FLOW_LOCALE while commands stay the same', () => {
    const englishHelp = runFlow(['--help'], 'en');
    assert.equal(englishHelp.status, 0, englishHelp.stderr);
    assert.match(englishHelp.stdout, /^Usage:$/m);
    assert.match(englishHelp.stdout, /flow validate <file>/);

    const portugueseHelp = runFlow(['--help'], 'pt-BR');
    assert.equal(portugueseHelp.status, 0, portugueseHelp.stderr);
    assert.match(portugueseHelp.stdout, /^Uso:$/m);
    assert.match(portugueseHelp.stdout, /flow validate <arquivo>/);

    const english = runFlow(['no-such-command'], 'en');
    assert.equal(english.status, 1);
    assert.equal(english.stderr.trim(), '[flow] Unknown command: no-such-command');

    const portuguese = runFlow(['no-such-command'], 'pt-BR');
    assert.equal(portuguese.status, 1);
    assert.equal(portuguese.stderr.trim(), '[flow] Comando desconhecido: no-such-command');
});
