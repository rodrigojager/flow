'use strict';

/**
 * End-to-end proof of Flow 2.1: a real daemon on a fake clock (webhook port 0) and a fake web server. Flow A has a
 * webhook trigger; its first HTTP step reads `/api/flaky`, which fails twice and is retried by `onError.retry.times: 2`;
 * its second HTTP step reads `/api/missing`, whose 404 is routed by `onError: { then: 'goto', goto: 'recover' }` to the
 * `recover` step. Flow B has a run trigger on A for `completed`. A signed request to A's webhook starts A; A's events,
 * its row in `flow runs --json` and the one run of B it starts are checked.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const {
    PACKAGE_ROOT,
    childEnv,
    daemonStatus,
    runCli,
    setClock,
    startDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile,
    writeJson
} = require('./helpers/daemon');
const { startFakeWeb } = require('./helpers/fake-web');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

/** Fake value: it reaches only the daemon's loopback listener of this test. */
const HOOK_TOKEN = 'x1-e2e-hook-token-not-a-secret';
const T0 = '2026-12-02T10:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function flowA(web) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'orders', name: 'Orders', start: 'entry',
        permissions: { allow: ['tool:network'], networkHosts: [web.host] },
        nodes: [
            { id: 'entry', type: 'input', label: 'Entry', next: 'flaky' },
            {
                id: 'flaky', type: 'http', label: 'Flaky', next: 'missing',
                onError: { retry: { times: 2, delayMs: 10 } },
                http: { method: 'GET', url: `${web.base}/api/flaky`, responseAs: 'json', outputPath: 'flaky' }
            },
            {
                id: 'missing', type: 'http', label: 'Missing', next: 'end',
                onError: { then: 'goto', goto: 'recover' },
                http: { method: 'GET', url: `${web.base}/api/missing`, responseAs: 'json', outputPath: 'missing' }
            },
            { id: 'recover', type: 'transform', label: 'Recover', condition: '({ recovered: error.nodeId })', next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 60_000 },
        triggers: [{ id: 'order-hook', kind: 'webhook', enabled: true, overlap: 'queue', mode: 'real', webhook: { secret: 'ORDERS_HOOK', check: 'token' } }]
    };
}

const flowB = {
    format: FLOW_GRAPH_FORMAT, id: 'after-orders', name: 'After orders', start: 'entry',
    nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
    edges: [],
    budget: { maxSteps: 20, maxDurationMs: 60_000 },
    triggers: [{ id: 'after-a', kind: 'run', enabled: true, overlap: 'queue', mode: 'simulate', run: { graph: 'orders', statuses: ['completed'] } }]
};

test('a webhook starts flow A, whose retried and routed errors complete it, and its end starts flow B', { timeout: 300_000 }, async t => {
    const configDir = await tempDir(t, 'flow-x1-config-');
    const workspace = await tempDir(t, 'flow-x1-ws-');
    const web = await startFakeWeb();
    t.after(() => web.close());
    web.failuresLeft = 2;

    const env = childEnv(configDir, { X1_HOOK_TOKEN: HOOK_TOKEN });
    const cli = args => runCli(args, { cwd: workspace, env });
    await writeJson(path.join(workspace, 'orders.graph.json'), flowA(web));
    await writeJson(path.join(workspace, 'after-orders.graph.json'), flowB);
    const stored = await cli(['secrets', 'set', 'ORDERS_HOOK', '--value-env', 'X1_HOOK_TOKEN']);
    assert.equal(stored.code, 0, stored.stderr);
    await writeDaemonSettingsFile(configDir);
    const registered = await cli(['daemon', 'register', workspace]);
    assert.equal(registered.code, 0, registered.stderr);

    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });
    const status = await tickedAt(T0);
    assert.equal(status.modules.webhook.state, 'on', JSON.stringify(status.modules.webhook));

    // `flow triggers url` gives the local address of A's webhook; the request carries the right token.
    const url = await cli(['triggers', 'url', 'orders', 'order-hook', '--json']);
    assert.equal(url.code, 0, url.stderr);
    const localUrl = JSON.parse(url.stdout).localUrl;
    assert.match(localUrl, new RegExp(`^http://127\\.0\\.0\\.1:${status.modules.webhook.port}/hooks/`));
    const response = await fetch(localUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Flow-Token': HOOK_TOKEN },
        body: JSON.stringify({ order: 42 }),
        signal: AbortSignal.timeout(15_000)
    });
    const accepted = await response.json();
    assert.equal(response.status, 202, JSON.stringify(accepted));
    const runA = accepted.runId;

    const runFile = runId => path.join(workspace, '.flow-studio', 'runs', `${runId}.json`);
    const settled = runId => until(`run ${runId} settled`, async () => {
        const record = JSON.parse(await fs.readFile(runFile(runId), 'utf8'));
        return record.status === 'running' || record.status === 'waiting' ? undefined : record;
    });

    // A: two retries on /api/flaky, the 404 of /api/missing routed to `recover`, then completed.
    const recordA = await settled(runA);
    assert.equal(recordA.status, 'completed', recordA.error);
    assert.deepEqual(recordA.input.event.body, { order: 42 });
    assert.equal(web.requests.filter(request => request.path === '/api/flaky').length, 3);
    const retries = recordA.events.filter(event => event.kind === 'node.retry');
    assert.equal(retries.length, 2);
    assert.ok(retries.every(event => event.nodeId === 'flaky'), JSON.stringify(retries));
    const handled = recordA.events.filter(event => event.kind === 'node.handled');
    assert.equal(handled.length, 1, JSON.stringify(handled));
    assert.equal(handled[0].nodeId, 'missing');
    assert.equal(handled[0].detail.then, 'goto');
    assert.equal(handled[0].detail.goto, 'recover');
    assert.equal(recordA.result.finalContext.recovered, 'missing');
    assert.doesNotMatch(JSON.stringify(recordA), new RegExp(HOOK_TOKEN), 'the token is nowhere in the run');

    // A's row in `flow runs --json`: origin webhook with its trigger id.
    const listed = await cli(['runs', '--json', '--origin', 'webhook']);
    assert.equal(listed.code, 0, listed.stderr);
    const rowA = JSON.parse(listed.stdout).runs.find(run => run.runId === runA);
    assert.ok(rowA, listed.stdout);
    assert.equal(rowA.status, 'completed');
    assert.equal(rowA.origin.kind, 'webhook');
    assert.equal(rowA.origin.name, 'order-hook');

    // B: the next tick sees A's end and starts B once, with A's run id in input.event.
    await setClock(clockFile, at(30));
    const current = await until('B started', async () => {
        const next = await daemonStatus(daemon);
        const history = next.triggers.find(item => item.triggerId === 'after-a')?.history || [];
        return next.lastTickAt === at(30) && history.length > 0 ? next : undefined;
    });
    const historyB = current.triggers.find(item => item.triggerId === 'after-a').history;
    assert.deepEqual(historyB.map(entry => entry.decision), ['ran']);
    const recordB = await settled(historyB[0].runId);
    assert.equal(recordB.status, 'completed', recordB.error);
    assert.equal(recordB.input.event.runId, runA);
    assert.equal(recordB.input.event.graphId, 'orders');
    assert.equal(recordB.input.event.status, 'completed');
    assert.deepEqual(recordB.trigger.kind, 'run');

    // A later tick starts nothing more.
    await setClock(clockFile, at(60));
    const later = await tickedAt(at(60));
    assert.equal(later.triggers.find(item => item.triggerId === 'after-a').history.length, 1);
    const bRuns = JSON.parse((await cli(['runs', '--json', '--origin', 'run'])).stdout).runs.filter(run => run.flowId === 'after-orders');
    assert.equal(bRuns.length, 1);
});
