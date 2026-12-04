'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { registeredMessages } = require('../../flow-studio-shared/lib');
const { FEATURES, HOST_FEATURES, createBlockServices, createFeatureContext } = require('../lib/features/index');
const { createLaunchBuilder } = require('../lib/launch');

const HOST = '127.0.0.1';
const PACKAGE_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');
const EXAMPLE_GRAPH = path.resolve(PACKAGE_ROOT, '..', 'examples', 'primeiro-flow', 'flow.graph.json');
const FAKE_SECRET = 'fake-secret-value-for-tests-only';
/** The run-2 features every later slice fills, listed after on-failure (slice G0). */
const RUN2_FEATURES = ['tools', 'panel', 'screens', 'documents', 'knowledge', 'database'];

test('FEATURES lists the plan features once, each with a key-parity bundle', () => {
    assert.deepEqual(FEATURES.map(feature => feature.id), ['input', 'http-rss', 'data', 'chart', 'notify', 'mcp', 'schedule', 'triggers', 'dialog', 'templates', 'pack', 'runs', 'inbox', 'on-failure',
        ...RUN2_FEATURES]);
    assert.equal(new Set(HOST_FEATURES.map(feature => feature.id)).size, HOST_FEATURES.length);
    const messages = registeredMessages();
    for (const feature of FEATURES) {
        assert.ok(messages[feature.id], `messages of ${feature.id} are registered`);
        assert.deepEqual(Object.keys(messages[feature.id]['pt-BR']).sort(), Object.keys(messages[feature.id].en).sort());
    }
});

test('each run-2 feature stub carries a notReady message in both languages', () => {
    const messages = registeredMessages();
    for (const id of RUN2_FEATURES) {
        const feature = FEATURES.find(item => item.id === id);
        if (feature.commands || feature.routes || feature.services) continue; // filled by its slice
        assert.ok(feature.messages.en.notReady && feature.messages['pt-BR'].notReady, id);
        assert.equal(messages[id].en.notReady, feature.messages.en.notReady);
        assert.notEqual(feature.messages['pt-BR'].notReady, feature.messages.en.notReady, `${id} is translated`);
    }
});

test('createBlockServices merges the services of every feature and the launch builder passes them to runs', async () => {
    const ctx = createFeatureContext(os.tmpdir(), {});
    const delivered = createBlockServices(ctx);
    assert.ok(delivered.http, 'the http-rss feature gives the HTTP service');
    assert.ok(delivered.notify, 'the notify feature gives the notify service');
    const http = { request: async () => ({ status: 200, headers: {} }) };
    const notify = { send: async () => [] };
    const httpFeature = FEATURES.find(feature => feature.id === 'http-rss');
    const notifyFeature = FEATURES.find(feature => feature.id === 'notify');
    httpFeature.services = () => ({ http });
    notifyFeature.services = () => ({ notify, http: { request: async () => ({ status: 500, headers: {} }) } });
    try {
        const services = createBlockServices(ctx);
        assert.equal(services.http, http, 'the first feature that gives a service keeps it');
        assert.equal(services.notify, notify);

        const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-launch-test-'));
        try {
            const graphPath = path.join(workspace, 'flow.graph.json');
            const graph = JSON.parse(await fs.readFile(EXAMPLE_GRAPH, 'utf8'));
            const launch = createLaunchBuilder({ workspaceRoot: workspace, graphPath, options: { simulate: true } });
            const options = await launch.build(graph, { input: { goal: 'x' }, maxSteps: 7 });
            assert.equal(options.services.http, http);
            assert.equal(options.simulationMode, true);
            assert.equal(options.maxSteps, 7);
            assert.deepEqual(options.input, { goal: 'x' });
            assert.equal(options.workspaceRoot, workspace);
            assert.ok(options.memoryAdapter && options.providerAdapters);
        } finally {
            await fs.rm(workspace, { recursive: true, force: true });
        }
    } finally {
        delete httpFeature.services;
        delete notifyFeature.services;
    }
});

test('the example graph runs as before through flow run', { timeout: 60_000 }, async () => {
    const result = await runCli(['run', EXAMPLE_GRAPH, '--simulate'], { cwd: path.dirname(EXAMPLE_GRAPH) });
    assert.equal(result.code, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.ok(['completed', 'waiting'].includes(payload.status), payload.error);
});

test('stub feature commands answer instead of "unknown command"', { timeout: 60_000 }, async () => {
    const result = await runCli(['pack'], { cwd: os.tmpdir() });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Usage: flow pack/);
    assert.doesNotMatch(result.stderr, /desconhecido/);
    const unknown = await runCli(['no-such-command'], { cwd: os.tmpdir() });
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown command/);
});

test('secrets: flow secrets set, then the server reports presence without the value', { timeout: 120_000 }, async t => {
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-secrets-config-'));
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-secrets-workspace-'));
    const env = { FLOW_CONFIG_DIR: configDir };
    let server;
    t.after(async () => {
        await server?.stop();
        await fs.rm(configDir, { recursive: true, force: true });
        await fs.rm(workspace, { recursive: true, force: true });
    });

    const set = await runCli(['secrets', 'set', 'telegram-token'], { cwd: workspace, env, stdin: `${FAKE_SECRET}\n` });
    assert.equal(set.code, 0, set.stderr);
    assert.match(set.stdout, /telegram-token/);
    assert.doesNotMatch(set.stdout + set.stderr, new RegExp(FAKE_SECRET));

    const vaultFiles = await fs.readdir(configDir);
    assert.ok(vaultFiles.includes('secrets.vault.json'));
    for (const file of vaultFiles) assert.doesNotMatch(await fs.readFile(path.join(configDir, file), 'utf8'), new RegExp(FAKE_SECRET), `${file} holds no plain value`);

    const list = await runCli(['secrets', 'list'], { cwd: workspace, env });
    assert.equal(list.code, 0, list.stderr);
    assert.equal(list.stdout.trim(), 'telegram-token');

    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(simpleGraph('seams')), 'utf8');
    server = await startCliServer({ workspace, graphPath, env });

    const secrets = await request(server, '/api/secrets');
    assert.equal(secrets.status, 200);
    const text = await secrets.text();
    assert.doesNotMatch(text, new RegExp(FAKE_SECRET));
    assert.deepEqual(JSON.parse(text).secrets, [{ name: 'telegram-token', present: true }]);

    const asked = await (await request(server, '/api/secrets?names=telegram-token,smtp-password')).json();
    assert.deepEqual(asked.secrets, [{ name: 'telegram-token', present: true }, { name: 'smtp-password', present: false }]);

    const written = await request(server, '/api/secrets/smtp-password', { method: 'POST', json: { value: 'another-fake-value' } });
    assert.equal(written.status, 200, await written.clone().text());
    assert.doesNotMatch(await written.text(), /another-fake-value/);
    const rejected = await request(server, '/api/secrets/bad%20name', { method: 'POST', json: { value: 'x' } });
    assert.equal(rejected.status, 400);
    const empty = await request(server, '/api/secrets/empty', { method: 'POST', json: {} });
    assert.equal(empty.status, 400);
    const removed = await request(server, '/api/secrets/smtp-password', { method: 'DELETE' });
    assert.equal(removed.status, 200);

    const unauthenticated = await request(server, '/api/secrets', { auth: false });
    assert.equal(unauthenticated.status, 401, 'feature routes run after the token check');

    const schedule = await request(server, '/api/schedule');
    assert.equal(schedule.status, 200, 'the schedule feature (E8) answers its route');
    assert.equal((await schedule.json()).ok, true);
    const answer = await request(server, '/api/runs/abc123/answer', { method: 'POST', json: { action: 'approve', data: {} } });
    assert.equal(answer.status, 404, 'the dialog feature (E9) answers its route: no such run');
    const missing = await request(server, '/api/no-such-route');
    assert.equal(missing.status, 404);

    const providers = await runCli(['secrets', 'delete', 'telegram-token'], { cwd: workspace, env });
    assert.equal(providers.code, 0, providers.stderr);
    assert.deepEqual((await (await request(server, '/api/secrets')).json()).secrets, []);
});

function simpleGraph(id) {
    return {
        format: 'flow',
        id,
        name: id,
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 10_000 }
    };
}

function childEnv(extra = {}) {
    return { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', ...extra };
}

async function runCli(args, { cwd, env = {}, stdin } = {}) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.stdin.end(stdin ?? '');
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

async function startCliServer({ workspace, graphPath, env }) {
    const port = await reservePort();
    const token = `seams-${process.pid}-${Date.now()}`;
    const child = spawn(process.execPath, [CLI_ENTRY, 'serve', graphPath, '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate'], {
        cwd: workspace, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    const server = { baseUrl: `http://${HOST}:${port}`, token, stop: () => stopChild(child) };
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`CLI exited with ${child.exitCode}: ${output}`);
        try {
            if ((await request(server, '/api/health', { timeoutMs: 1000 })).status === 200) return server;
        } catch { /* not ready yet */ }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    await stopChild(child);
    throw new Error(`CLI did not become ready: ${output}`);
}

async function request(server, pathname, options = {}) {
    const headers = new Headers();
    if (options.auth !== false) headers.set('x-flow-studio-token', server.token);
    let body;
    if (options.json !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(options.json);
    }
    return fetch(`${server.baseUrl}${pathname}`, { method: options.method || 'GET', headers, body, signal: AbortSignal.timeout(options.timeoutMs || 10_000) });
}

async function reservePort() {
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, HOST, resolve); });
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

async function stopChild(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
