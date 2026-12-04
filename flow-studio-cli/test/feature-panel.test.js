'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { HOST_TOKEN_HEADER } = require('../lib/features/notify/windows');
const { createLaunchBuilder } = require('../lib/launch');
const { FlowStudioRunManager } = require('../lib/run-manager');
const { FlowStudioFileRunStore } = require('../lib/run-store');

const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const HOST_TOKEN = 'panel-host-token-for-tests';

const SURFACE = { components: [{ id: 'root', component: 'DataTable', title: 'Orders', data: 'orders' }] };
const GRAPH = {
    format: 'flow',
    id: 'panels-two',
    name: 'Two panels',
    start: 'start',
    nodes: [
        { id: 'start', type: 'input', label: 'Start', next: 'sales' },
        { id: 'sales', type: 'panel', label: 'Sales', panel: { id: 'sales', title: 'Sales', surface: SURFACE, data: { orders: 'orders' } }, next: 'stock' },
        { id: 'stock', type: 'panel', label: 'Stock', panel: { id: 'stock', title: 'Stock', surface: SURFACE, data: { orders: 'orders' } }, next: 'salesAgain' },
        { id: 'salesAgain', type: 'panel', label: 'Sales again', panel: { id: 'sales', title: 'Sales (final)', surface: SURFACE, data: { orders: 'orders' } }, next: 'studioOnly' },
        { id: 'studioOnly', type: 'panel', label: 'Studio only', panel: { id: 'quiet', title: 'Quiet', surface: SURFACE, data: { orders: 'orders' }, channels: ['studio'] }, next: 'end' },
        { id: 'end', type: 'end', label: 'End' }
    ],
    edges: []
};

/** A host bridge that records every request and answers 204. */
async function startFakeHost() {
    const requests = [];
    const server = http.createServer((request, response) => {
        let body = '';
        request.on('data', chunk => { body += String(chunk); });
        request.on('end', () => {
            requests.push({ url: request.url, token: request.headers[HOST_TOKEN_HEADER], body: body ? JSON.parse(body) : undefined });
            response.writeHead(204).end();
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { requests, endpoint: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function runCli(args, { cwd, env }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
        cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_NOTIFY_TOAST: '0', ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.stdin.end('');
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

test('a run with two panel ids posts one /panel-open per id, and flow panels prints both', async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-panel-'));
    const host = await startFakeHost();
    t.after(async () => {
        await host.close();
        await fs.rm(workspace, { recursive: true, force: true });
    });
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(GRAPH, null, 2));
    const env = { FLOW_HOST_ENDPOINT: host.endpoint, FLOW_HOST_TOKEN: HOST_TOKEN, FLOW_CONFIG_DIR: path.join(workspace, '.config') };
    const input = { orders: [{ item: 'pen', amount: 2 }, { item: 'ink', amount: 5 }] };

    const saved = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
    Object.assign(process.env, env);
    t.after(() => { for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : process.env[name] = value; });
    const store = new FlowStudioFileRunStore(path.join(workspace, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const launch = createLaunchBuilder({ workspaceRoot: workspace, graphPath, options: {} });
    const started = await manager.start(await launch.build(GRAPH, { input }));
    const finished = await manager.wait(started.id);
    assert.equal(finished.status, 'completed', finished.error);

    const opened = host.requests.filter(request => request.url === '/panel-open');
    assert.equal(host.requests.length, opened.length, JSON.stringify(host.requests));
    assert.deepEqual(opened.map(request => request.body.panelId), ['sales', 'stock']);
    assert.ok(opened.every(request => request.token === HOST_TOKEN));
    const runId = started.id;
    assert.ok(opened.every(request => request.body.runId === runId));
    assert.deepEqual(opened.map(request => request.body.title), ['Sales', 'Stock']);

    const listed = await runCli(['panels', runId, '--workspace', workspace, '--json'], { cwd: workspace, env });
    assert.equal(listed.code, 0, listed.stdout + listed.stderr);
    const payload = JSON.parse(listed.stdout);
    assert.equal(payload.runId, runId);
    assert.deepEqual(payload.panels.map(panel => [panel.panelId, panel.title]), [['quiet', 'Quiet'], ['sales', 'Sales (final)'], ['stock', 'Stock']]);
    assert.deepEqual(payload.panels[1].run.data.orders.rows, input.orders);

    const text = await runCli(['panels', runId, '--workspace', workspace], { cwd: workspace, env });
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /sales {2}"Sales \(final\)"/);

    const missing = await runCli(['panels', 'run-does-not-exist', '--workspace', workspace, '--json'], { cwd: workspace, env });
    assert.notEqual(missing.code, 0);
});
