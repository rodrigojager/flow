'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setLocale } = require('../../flow-studio-shared/lib');
const { createInputFeature, resolveRunInput, FlowInputValidationError } = require('../lib/features/input/index');
const { listWorkspaceGraphs } = require('../lib/features/input/graphs');
const { listPresets, savePreset, deletePreset, presetFilePath } = require('../lib/features/input/presets');

const HOST = '127.0.0.1';
const PACKAGE_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');

setLocale('en');

const FORM_SCHEMA = {
    type: 'object',
    required: ['topic', 'count'],
    properties: {
        topic: { type: 'string', title: 'Topic' },
        count: { type: 'integer', minimum: 1, default: 2 },
        when: { type: 'string', format: 'date' }
    }
};

function graph(id, schema, extra = {}) {
    return {
        version: 'flow-studio/v2',
        id,
        name: `Graph ${id}`,
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'end', ...(schema ? { input: { schema } } : {}) },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 10_000 },
        ...extra
    };
}

const refuseToAsk = async () => { throw new Error('must not prompt'); };

test('resolveRunInput: no schema keeps --input as is; defaults are filled; complete input never prompts', async () => {
    const raw = { goal: 'x', nested: { a: 1 } };
    assert.equal(await resolveRunInput(graph('plain'), raw, { interactive: true }, refuseToAsk), raw);
    assert.deepEqual(await resolveRunInput(graph('form', FORM_SCHEMA), { topic: 'news' }, { interactive: true }, refuseToAsk), { topic: 'news', count: 2 });
});

test('resolveRunInput: a missing field fails per field when not interactive and is asked when interactive', async () => {
    await assert.rejects(resolveRunInput(graph('form', FORM_SCHEMA), { when: 'yesterday' }, { interactive: false }, refuseToAsk), error => {
        assert.ok(error instanceof FlowInputValidationError);
        assert.deepEqual(error.errors.map(item => [item.field, item.code]).sort(), [['topic', 'required'], ['when', 'format']]);
        return true;
    });
    const asked = [];
    const feature = createInputFeature(async (fields, hints) => {
        asked.push(...fields.map(field => [field.name, hints[field.name]]));
        return { topic: 'asked topic', when: '2026-12-02' };
    });
    const resolved = await feature.resolveRunInput(graph('form', FORM_SCHEMA), { when: 'yesterday' }, { interactive: true }, {});
    assert.deepEqual(resolved, { when: '2026-12-02', count: 2, topic: 'asked topic' });
    assert.deepEqual(asked, [['topic', 'This field is required.'], ['when', 'Expected a date value.']]);
});

test('presets round-trip in .flow-studio/presets/<graphId>.json', async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-presets-'));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    assert.deepEqual(await listPresets(workspace, 'news'), []);
    const saved = await savePreset(workspace, 'news', 'morning', { topic: 'tech' });
    assert.equal(presetFilePath(workspace, 'news'), path.join(workspace, '.flow-studio', 'presets', 'news.json'));
    const replaced = await savePreset(workspace, 'news', 'morning', { topic: 'science' });
    assert.equal(replaced.createdAt, saved.createdAt);
    assert.deepEqual((await listPresets(workspace, 'news')).map(preset => [preset.name, preset.values]), [['morning', { topic: 'science' }]]);
    assert.equal(await deletePreset(workspace, 'news', 'morning'), true);
    assert.equal(await deletePreset(workspace, 'news', 'morning'), false);
    assert.throws(() => presetFilePath(workspace, '../escape'));
});

test('listWorkspaceGraphs scans graph files, skips node_modules and .flow-studio, and reports the last run', async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-graphs-'));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    await writeJson(path.join(workspace, 'flow.graph.json'), graph('main'));
    await writeJson(path.join(workspace, 'flows', 'digest.graph.json'), graph('digest', FORM_SCHEMA, { triggers: [{ id: 't1', kind: 'schedule', enabled: true, schedule: { every: '1h', tz: 'UTC' }, overlap: 'skip', catchUp: 'once', mode: 'real' }] }));
    await writeJson(path.join(workspace, 'node_modules', 'x', 'flow.graph.json'), graph('ignored-a'));
    await writeJson(path.join(workspace, '.flow-studio', 'y.graph.json'), graph('ignored-b'));
    await fs.writeFile(path.join(workspace, 'broken.graph.json'), '{', 'utf8');
    const runs = [
        { id: 'r1', graph: { id: 'main' }, status: 'failed', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' },
        { id: 'r2', graph: { id: 'main' }, status: 'completed', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:01.000Z' }
    ];
    const listed = await listWorkspaceGraphs(workspace, runs);
    assert.deepEqual(listed.map(item => [item.path, item.id, item.inputKind]), [['flow.graph.json', 'main', 'one-click'], ['flows/digest.graph.json', 'digest', 'form']]);
    assert.deepEqual(listed[0].lastRun, { id: 'r2', status: 'completed', at: '2026-01-02T00:00:01.000Z' });
    assert.equal(listed[1].lastRun, null);
    assert.equal(listed[1].triggers.length, 1);
    assert.ok(listed[1].nextRun === null || typeof listed[1].nextRun === 'string');
    for (const item of listed) assert.deepEqual(Object.keys(item).sort(), ['id', 'inputKind', 'lastRun', 'name', 'nextRun', 'path', 'triggers']);
});

test('server: GET /api/graphs, presets routes and per-field input errors on POST /api/runs', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-input-server-'));
    let server;
    t.after(async () => {
        await server?.stop();
        await fs.rm(workspace, { recursive: true, force: true });
    });
    const formGraph = graph('form', FORM_SCHEMA);
    const graphPath = path.join(workspace, 'flow.graph.json');
    await writeJson(graphPath, formGraph);
    server = await startCliServer({ workspace, graphPath });

    const graphs = await (await request(server, '/api/graphs')).json();
    assert.deepEqual(graphs.graphs.map(item => [item.path, item.id, item.inputKind]), [['flow.graph.json', 'form', 'form']]);

    const rejected = await request(server, '/api/runs', { method: 'POST', json: { graph: formGraph, input: { count: 0 } } });
    assert.equal(rejected.status, 400);
    const payload = await rejected.json();
    assert.deepEqual(payload.errors.map(item => [item.field, item.code]).sort(), [['count', 'minimum'], ['topic', 'required']]);

    const accepted = await request(server, '/api/runs', { method: 'POST', json: { graph: formGraph, input: { topic: 'ok' } } });
    assert.equal(accepted.status, 202, await accepted.clone().text());

    const badPreset = await request(server, '/api/presets/form', { method: 'POST', json: { name: 'bad', values: { count: 3 } } });
    assert.equal(badPreset.status, 400);
    assert.equal((await badPreset.json()).errors[0].field, 'topic');
    const saved = await request(server, '/api/presets/form', { method: 'POST', json: { name: 'daily', values: { topic: 'daily news' } } });
    assert.equal(saved.status, 200, await saved.clone().text());
    const listed = await (await request(server, '/api/presets/form')).json();
    assert.deepEqual(listed.presets.map(preset => [preset.name, preset.values]), [['daily', { topic: 'daily news' }]]);
    assert.equal((await request(server, '/api/presets/form?name=daily', { method: 'DELETE' })).status, 200);
    assert.equal((await request(server, '/api/presets/form?name=daily', { method: 'DELETE' })).status, 404);
    assert.equal((await request(server, '/api/presets/bad%20id')).status, 400);
    assert.equal((await request(server, '/api/graphs', { auth: false })).status, 401);
});

test('flow presets save|list|delete and flow run --input @preset.json without prompting', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-input-cli-'));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await writeJson(graphPath, graph('form', FORM_SCHEMA));

    const save = await runCli(['presets', 'save', 'daily', '--input', '{"topic":"daily"}'], { cwd: workspace });
    assert.equal(save.code, 0, save.stderr);
    assert.match(save.stdout, /Preset "daily" saved for form/);
    const list = await runCli(['presets', 'list', '--json'], { cwd: workspace });
    assert.equal(list.code, 0, list.stderr);
    assert.deepEqual(JSON.parse(list.stdout).presets.map(preset => preset.name), ['daily']);
    const invalid = await runCli(['presets', 'save', 'broken', '--input', '{"count":1}'], { cwd: workspace });
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /topic: This field is required/);

    const presetFile = path.join(workspace, 'preset.json');
    await writeJson(presetFile, { topic: 'from file' });
    const run = await runCli(['run', graphPath, '--simulate', '--input', `@${presetFile}`], { cwd: workspace, stdin: '' });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).status, 'completed');
    assert.doesNotMatch(run.stdout + run.stderr, /Topic/, 'no question was asked');

    const missing = await runCli(['run', graphPath, '--simulate'], { cwd: workspace });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /topic: This field is required/);

    const removed = await runCli(['presets', 'delete', 'daily', 'form'], { cwd: workspace });
    assert.equal(removed.code, 0, removed.stderr);
    assert.match(removed.stdout, /deleted/);
});

async function writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value), 'utf8');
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

async function startCliServer({ workspace, graphPath }) {
    const port = await reservePort();
    const token = `input-${process.pid}-${Date.now()}`;
    const child = spawn(process.execPath, [CLI_ENTRY, 'serve', graphPath, '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate'], {
        cwd: workspace, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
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
