'use strict';

// The request language (ADR-0004): every message a request produces is in the language of its
// Accept-Language header, runs keep the language they started with, and CLI output keeps the process language.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

const CLI_ENTRY = path.resolve(__dirname, '../lib/index.js');
const STUDIO = { 'x-flow-client': 'studio' };

const START_MISSING = { en: 'The start node "missing" does not exist.', 'pt-BR': 'O nó inicial "missing" não existe.' };
const RUN_COMPLETED = { en: 'Flow completed.', 'pt-BR': 'Fluxo concluído.' };

function invalidGraph() {
    return { format: 'flow', id: 'invalid', name: 'Invalid', start: 'missing', nodes: [{ id: 'end', type: 'end', label: 'End' }], edges: [] };
}

function endGraph(id) {
    return { format: 'flow', id, name: id, start: 'end', nodes: [{ id: 'end', type: 'end', label: 'End' }], edges: [], budget: { maxSteps: 5, maxDurationMs: 10_000 } };
}

function gateGraph(id) {
    return {
        format: 'flow', id, name: id, start: 'approval',
        nodes: [
            {
                id: 'approval', type: 'gate', label: 'Approval', gate: { kind: 'human', prompt: 'Approve?' },
                gateDecisions: [{ id: 'approve', label: 'Approve', decision: 'continue', toNodeId: 'end' }, { id: 'reject', label: 'Reject', decision: 'fail' }]
            },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 10_000 }
    };
}

function startMissingMessage(validation) {
    const issue = (validation.errors || []).find(item => item.code === 'graph.start.unknown');
    assert.ok(issue, JSON.stringify(validation));
    return issue.message;
}

async function finishedRun(server, runId) {
    const deadline = Date.now() + 15_000;
    for (;;) {
        const { status, body } = await cliRequest(server, `/api/runs/${runId}`);
        assert.equal(status, 200, JSON.stringify(body));
        if (body.run.status !== 'running') return body.run;
        if (Date.now() > deadline) throw new Error(`run ${runId} did not finish`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

function completedMessage(record) {
    const event = record.events.find(item => item.kind === 'run.completed');
    assert.ok(event, JSON.stringify(record.events.map(item => item.kind)));
    return event.message;
}

async function withServer(locale, body) {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-request-language-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, `${JSON.stringify(endGraph('default'), null, 2)}\n`, 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: locale, LANG: '', LC_ALL: '' }, extraArgs: ['--simulate'] });
    try {
        await body(server);
    } finally {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true });
    }
}

test('AC-L1-1: validation texts follow Accept-Language, else the server language', async () => {
    await withServer('pt-BR', async server => {
        const english = await cliRequest(server, '/api/validate', { method: 'POST', body: { graph: invalidGraph() }, headers: { 'accept-language': 'en' } });
        assert.equal(startMissingMessage(english.body), START_MISSING.en);
        const none = await cliRequest(server, '/api/validate', { method: 'POST', body: { graph: invalidGraph() } });
        assert.equal(startMissingMessage(none.body), START_MISSING['pt-BR']);
        const unsupported = await cliRequest(server, '/api/validate', { method: 'POST', body: { graph: invalidGraph() }, headers: { 'accept-language': 'fr' } });
        assert.equal(startMissingMessage(unsupported.body), START_MISSING['pt-BR']);
        const routeMissing = await cliRequest(server, '/api/nothing-here', { headers: { 'accept-language': 'en' } });
        assert.equal(routeMissing.status, 404);
        assert.match(routeMissing.body.error, /\/api\/nothing-here/);
    });
    await withServer('en', async server => {
        const portuguese = await cliRequest(server, '/api/validate', { method: 'POST', body: { graph: invalidGraph() }, headers: { 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8' } });
        assert.equal(startMissingMessage(portuguese.body), START_MISSING['pt-BR']);
        const none = await cliRequest(server, '/api/validate', { method: 'POST', body: { graph: invalidGraph() } });
        assert.equal(startMissingMessage(none.body), START_MISSING.en);
    });
});

test('AC-L1-2: overlapping requests each answer in their own language', async () => {
    await withServer('en', async server => {
        const languages = Array.from({ length: 24 }, (_unused, index) => (index % 2 ? 'pt-BR' : 'en'));
        const answers = await Promise.all(languages.map(language => cliRequest(server, '/api/validate', {
            method: 'POST', body: { graph: invalidGraph() }, headers: { 'accept-language': language }
        })));
        answers.forEach((answer, index) => assert.equal(startMissingMessage(answer.body), START_MISSING[languages[index]], `request ${index} (${languages[index]})`));
    });
});

test('AC-L1-3: a run keeps the language it started with, and its origin', async () => {
    await withServer('pt-BR', async server => {
        const english = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph: endGraph('english'), simulate: true }, headers: { 'accept-language': 'en' } });
        assert.equal(english.status, 202, JSON.stringify(english.body));
        assert.equal(english.body.run.locale, 'en');
        assert.deepEqual(english.body.run.trigger, { kind: 'api' });
        const englishRun = await finishedRun(server, english.body.run.id);
        assert.equal(englishRun.status, 'completed', englishRun.error);
        assert.equal(completedMessage(englishRun), RUN_COMPLETED.en);

        const studio = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph: endGraph('studio'), simulate: true }, headers: STUDIO });
        assert.equal(studio.status, 202, JSON.stringify(studio.body));
        assert.equal(studio.body.run.locale, 'pt-BR');
        assert.equal(studio.body.run.trigger, undefined);
        assert.equal(completedMessage(await finishedRun(server, studio.body.run.id)), RUN_COMPLETED['pt-BR']);

        const synchronous = await cliRequest(server, '/api/run', { method: 'POST', body: { graph: endGraph('sync'), simulate: true } });
        assert.equal(synchronous.status, 200, JSON.stringify(synchronous.body));
        assert.deepEqual(synchronous.body.run.trigger, { kind: 'api' });
        assert.equal(synchronous.body.run.locale, 'pt-BR');
        const synchronousStudio = await cliRequest(server, '/api/run', { method: 'POST', body: { graph: endGraph('sync-studio'), simulate: true }, headers: STUDIO });
        assert.equal(synchronousStudio.body.run.trigger, undefined);
    });
});

test('a resumed run keeps its language whatever the resuming request asks for', async () => {
    await withServer('pt-BR', async server => {
        const waiting = await cliRequest(server, '/api/run', { method: 'POST', body: { graph: gateGraph('resume-language'), simulate: true }, headers: { 'accept-language': 'en', ...STUDIO } });
        assert.equal(waiting.status, 200, JSON.stringify(waiting.body));
        assert.equal(waiting.body.run.status, 'waiting');
        const resumed = await cliRequest(server, `/api/runs/${waiting.body.run.id}/resume`, {
            method: 'POST',
            body: { checkpointId: waiting.body.result.waiting.checkpointId, gate: { action: 'continue', decisionId: 'approve', message: 'ok' } },
            headers: { 'accept-language': 'pt-BR', ...STUDIO }
        });
        assert.equal(resumed.status, 202, JSON.stringify(resumed.body));
        const record = await finishedRun(server, waiting.body.run.id);
        assert.equal(record.status, 'completed', record.error);
        assert.equal(record.locale, 'en');
        assert.equal(completedMessage(record), RUN_COMPLETED.en);
    });
});

test('AC-L1-3: a run started by the daemon stores texts in the daemon language', { timeout: 120_000 }, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-request-language-daemon-'));
    const configDir = path.join(root, 'config');
    const workspace = path.join(root, 'workspace');
    const clockFile = path.join(configDir, 'clock.txt');
    await fs.mkdir(configDir, { recursive: true });
    await fs.mkdir(workspace, { recursive: true });
    const env = { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'pt-BR', FLOW_CONFIG_DIR: configDir, FLOW_TEST_HOOKS: '1', FLOW_NOTIFY_TOAST: '0' };
    const scheduled = {
        ...endGraph('daemon-language'),
        triggers: [{ id: 'every-30', kind: 'schedule', enabled: true, schedule: { every: '30m', tz: 'UTC' }, overlap: 'skip', catchUp: 'once', mode: 'simulate' }]
    };
    await fs.writeFile(path.join(workspace, 'daemon.graph.json'), `${JSON.stringify(scheduled, null, 2)}\n`, 'utf8');
    let daemon;
    try {
        const registered = spawnSync(process.execPath, [CLI_ENTRY, 'daemon', 'register', workspace], { cwd: workspace, env, encoding: 'utf8' });
        assert.equal(registered.status, 0, registered.stderr);
        await fs.writeFile(clockFile, '2026-12-02T08:59:30.000Z', 'utf8');
        daemon = spawn(process.execPath, [CLI_ENTRY, 'daemon', 'run', '--clock', clockFile], { cwd: workspace, env, stdio: 'ignore', windowsHide: true });
        const runsDir = path.join(workspace, '.flow-studio', 'runs');
        const status = async () => {
            const info = JSON.parse(await fs.readFile(path.join(configDir, 'daemon-control.json'), 'utf8'));
            const response = await fetch(`${info.endpoint}/status`, { headers: { 'x-flow-daemon-token': info.token }, signal: AbortSignal.timeout(5000) });
            return response.json();
        };
        await until('first tick', async () => (await status()).lastTickAt === '2026-12-02T08:59:30.000Z');
        await fs.writeFile(clockFile, '2026-12-02T09:00:10.000Z', 'utf8');
        const record = await until('scheduled run completed', async () => {
            for (const name of (await fs.readdir(runsDir)).filter(entry => entry.endsWith('.json'))) {
                const candidate = JSON.parse(await fs.readFile(path.join(runsDir, name), 'utf8'));
                if (candidate.status === 'completed') return candidate;
            }
            return undefined;
        });
        assert.equal(record.trigger.kind, 'schedule');
        assert.equal(record.locale, 'pt-BR');
        assert.equal(completedMessage(record), RUN_COMPLETED['pt-BR']);
    } finally {
        if (daemon && daemon.exitCode === null) {
            const exited = once(daemon, 'exit');
            daemon.kill('SIGTERM');
            await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
        }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
});

async function until(description, probe, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        try {
            const value = await probe();
            if (value) return value;
        } catch (error) {
            last = error;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${description}${last ? `: ${last.message}` : ''}`);
}

test('CLI help stays in the process language and keeps the template and answer lines', () => {
    const expected = {
        en: ['Usage:', '  flow templates [--json]', '  flow template <template-id> [file]', '  flow answer <runId> --action <id> [--data <json|@file>] [--set path=value ...]'],
        'pt-BR': ['Uso:', '  flow templates [--json]', '  flow template <id-do-template> [arquivo]', '  flow answer <runId> --action <id> [--data <json|@arquivo>] [--set caminho=valor ...]']
    };
    for (const [language, lines] of Object.entries(expected)) {
        const result = spawnSync(process.execPath, [CLI_ENTRY], { encoding: 'utf8', env: { ...process.env, FLOW_LOCALE: language, FORCE_COLOR: '0' } });
        for (const line of lines) assert.ok(result.stdout.includes(line), `${language} help misses "${line}":\n${result.stdout}`);
        assert.ok(!result.stdout.includes('flow pack <graph.json> --name "<App name>" [--icon'), 'the detailed pack usage stays out of the general help');
    }
});
