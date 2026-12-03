'use strict';

// The runs list (slice A1): run summaries written beside the run store, the `GET /api/run-summaries` route and
// `flow runs`, which answers the same page without a server.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { summarizeRun, queryRunSummaries } = require('../lib/run-summary');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

const CLI_ENTRY = path.resolve(__dirname, '../lib/index.js');
const STUDIO = { 'x-flow-client': 'studio' };

function graph(id, name = id) {
    return {
        format: 'flow', id, name, start: 'ask',
        nodes: [
            { id: 'ask', type: 'dialog', label: 'Ask', dialog: { title: 'Fill the form', surface: { components: [] }, actions: [{ id: 'ok', label: 'OK' }], channels: ['studio'], outputPath: 'answer' } },
            { id: 'review', type: 'dialog', label: 'Review step', dialog: { title: 'Read the draft', show: [{ kind: 'markdown', from: 'draft' }], surface: { components: [] }, actions: [{ id: 'ok', label: 'OK' }], channels: ['studio'], outputPath: 'review' } },
            { id: 'approval', type: 'gate', label: 'Approval', gate: { kind: 'human', timeoutMs: 60_000 } },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

function record(id, overrides = {}) {
    const createdAt = overrides.createdAt || '2026-11-01T10:00:00.000Z';
    return {
        format: 'flow-run',
        id,
        graph: graph(overrides.flowId || 'news', overrides.flowName || 'News digest'),
        input: {},
        status: 'completed',
        createdAt,
        updatedAt: overrides.updatedAt || '2026-11-01T10:00:05.000Z',
        events: [{ kind: 'run.started', at: createdAt, message: 'started' }],
        checkpoints: [],
        effects: [],
        result: {
            runId: id, graphId: 'news', status: overrides.status || 'completed', startedAt: createdAt,
            finishedAt: '2026-11-01T10:00:04.000Z', visited: ['ask', 'review', 'ask'], artifacts: [], finalContext: {},
            events: [], checkpoints: [], effects: [], usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.25, durationMs: 4000 }
        },
        ...overrides.extra
    };
}

async function tempWorkspace(prefix) {
    return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeRecordFile(root, value) {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, `${value.id}.json`), JSON.stringify(value), 'utf-8');
}

test('summarizeRun gives the list fields for every kind of run and no events or graph body', () => {
    const form = record('run-form-0001', { status: 'waiting', extra: {
        status: 'waiting', result: { ...record('x-run-form').result, status: 'waiting', finishedAt: undefined, visited: ['ask'],
            waiting: { nodeId: 'ask', kind: 'dialog', checkpointId: 'cp-1', detail: { dialog: { title: 'Resolved title for Ana' }, openedAt: '2026-11-01T10:00:02.000Z', dueAt: '2026-11-01T11:00:00.000Z' } } }
    } });
    const summary = summarizeRun(form);
    assert.deepEqual(summary, {
        format: 'flow-run-summary', runId: 'run-form-0001', flowId: 'news', flowName: 'News digest', status: 'waiting',
        origin: { kind: 'manual' }, startedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:05.000Z',
        durationMs: 5000, stepsDone: 1, stepsTotal: 4, costUsd: 0.25, tokens: 120,
        waiting: { kind: 'form', title: 'Resolved title for Ana', stepId: 'ask', stepLabel: 'Ask', since: '2026-11-01T10:00:02.000Z', dueAt: '2026-11-01T11:00:00.000Z' }
    });
    assert.equal('events' in summary || 'graph' in summary || 'checkpoints' in summary, false);

    const review = summarizeRun(record('run-review-01', { extra: {
        status: 'waiting', result: { ...record('x').result, status: 'waiting', waiting: { nodeId: 'review', kind: 'dialog', checkpointId: 'cp-2' } },
        checkpoints: [{ id: 'cp-2', createdAt: '2026-11-01T10:00:03.000Z', visited: ['ask'] }]
    } }));
    assert.deepEqual(review.waiting, { kind: 'review', title: 'Read the draft', stepId: 'review', stepLabel: 'Review step', since: '2026-11-01T10:00:03.000Z' });

    const gate = summarizeRun(record('run-gate-0001', { extra: {
        status: 'waiting', result: { ...record('x').result, status: 'waiting', waiting: { nodeId: 'approval', kind: 'gate', checkpointId: 'cp-3', detail: { interaction: {} } } },
        checkpoints: [{ id: 'cp-3', createdAt: '2026-11-01T10:00:01.000Z', visited: [] }]
    } }));
    assert.deepEqual(gate.waiting, { kind: 'gate', title: 'Approval', stepId: 'approval', stepLabel: 'Approval', since: '2026-11-01T10:00:01.000Z', dueAt: '2026-11-01T10:01:01.000Z' });

    const timedWait = summarizeRun(record('run-wait-0001', { extra: {
        status: 'waiting', result: { ...record('x').result, status: 'waiting', waiting: { nodeId: 'end', kind: 'wait', checkpointId: 'cp-4' } }
    } }));
    assert.equal(timedWait.waiting, undefined, 'a timed wait does not wait for a person');

    const failed = summarizeRun(record('run-failed-01', { extra: { status: 'failed', error: '\n  Provider refused the request.\n    at stack line 1\n    at stack line 2' } }));
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error, 'Provider refused the request.');
    assert.equal(failed.durationMs, 4000, 'finishedAt ends the duration');

    const scheduled = summarizeRun(record('run-sched-001', { extra: { trigger: { kind: 'schedule', triggerId: 'every-morning', scheduledFor: '2026-11-01T10:00:00.000Z' } } }));
    assert.deepEqual(scheduled.origin, { kind: 'schedule', name: 'every-morning' });
    assert.deepEqual(summarizeRun(record('run-api-00001', { extra: { trigger: { kind: 'api' } } })).origin, { kind: 'api' });
    assert.deepEqual(summarizeRun(record('run-manual-01', { extra: { trigger: { kind: 'manual' } } })).origin, { kind: 'manual' });
    for (const kind of ['webhook', 'folder', 'run', 'email', 'git', 'logon', 'telegram', 'failure']) {
        const origin = summarizeRun(record(`run-${kind}-0001`, { extra: { trigger: { kind, triggerId: `${kind}-1`, summary: `a ${kind} event` } } })).origin;
        assert.deepEqual(origin, { kind, name: `${kind}-1`, event: `a ${kind} event` }, `origin of a ${kind} run`);
    }
    assert.deepEqual(summarizeRun(record('run-test-0001', { extra: { trigger: { kind: 'webhook', triggerId: 'hook', summary: 'sample', test: true } } })).origin,
        { kind: 'webhook', name: 'hook', event: 'sample', test: true });
    assert.deepEqual(summarizeRun(record('run-nosum-001', { extra: { trigger: { kind: 'folder', triggerId: 'drop' } } })).origin, { kind: 'folder', name: 'drop' },
        'an origin carries an event only when the record has a summary');

    const running = summarizeRun(record('run-running-1', { extra: { status: 'running', result: undefined, checkpoints: [{ id: 'c', createdAt: '2026-11-01T10:00:01.000Z', visited: ['ask', 'review'] }] } }));
    assert.equal(running.stepsDone, 2);
    assert.equal(running.costUsd, 0);
    assert.equal(running.tokens, 0);
});

function summaries() {
    const rows = [];
    const statuses = ['running', 'waiting', 'completed', 'failed', 'cancelled'];
    for (let index = 0; index < 30; index += 1) {
        const minute = String(index).padStart(2, '0');
        const extra = { status: statuses[index % 5] };
        if (index % 3 === 1) extra.trigger = { kind: 'schedule', triggerId: 'daily' };
        if (index % 3 === 2) extra.trigger = { kind: 'api' };
        rows.push(summarizeRun(record(`run-${minute}-aaaa`, {
            createdAt: `2026-11-0${index < 15 ? 1 : 2}T10:${minute}:00.000Z`,
            flowId: index % 2 ? 'news' : 'invoices', flowName: index % 2 ? 'News digest' : 'Invoices', extra
        })));
    }
    // Two runs started at the same time are ordered by run id.
    rows.push(summarizeRun(record('run-29-bbbb', { createdAt: '2026-11-02T10:29:00.000Z', extra: { status: 'failed' } })));
    return rows;
}

test('queryRunSummaries sorts, filters, searches, pages and counts', () => {
    const rows = summaries();
    const all = queryRunSummaries(rows, {});
    assert.equal(all.total, 31);
    assert.equal(all.runs.length, 31);
    assert.deepEqual(all.runs.slice(0, 2).map(run => run.runId), ['run-29-bbbb', 'run-29-aaaa']);
    assert.deepEqual(all.counts, { running: 6, waiting: 6, completed: 6, failed: 7, cancelled: 6 });

    const failed = queryRunSummaries(rows, { status: ['failed'] });
    assert.equal(failed.total, 7);
    assert.ok(failed.runs.every(run => run.status === 'failed'));
    assert.deepEqual(failed.counts, all.counts, 'counts ignore the status filter');

    const news = queryRunSummaries(rows, { flowId: 'news', origin: 'schedule' });
    assert.ok(news.runs.length > 0 && news.runs.every(run => run.flowId === 'news' && run.origin.kind === 'schedule'));
    assert.equal(Object.values(news.counts).reduce((sum, count) => sum + count, 0), news.total);

    const period = queryRunSummaries(rows, { from: '2026-11-02T00:00:00.000Z', to: '2026-11-02T10:20:00.000Z' });
    assert.deepEqual(period.runs.map(run => run.runId).reverse(), ['run-15-aaaa', 'run-16-aaaa', 'run-17-aaaa', 'run-18-aaaa', 'run-19-aaaa', 'run-20-aaaa']);

    assert.equal(queryRunSummaries(rows, { text: 'INVOICES' }).total, 15);
    assert.deepEqual(queryRunSummaries(rows, { text: '07-AA' }).runs.map(run => run.runId), ['run-07-aaaa']);

    const seen = [];
    let cursor;
    do {
        const page = queryRunSummaries(rows, { limit: 7, cursor });
        assert.ok(page.runs.length <= 7);
        assert.equal(page.total, 31);
        seen.push(...page.runs.map(run => run.runId));
        cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, all.runs.map(run => run.runId), 'paging with the cursor visits every row once, in order');

    assert.equal(queryRunSummaries(rows, { limit: 0 }).runs.length, 1, 'the limit is at least 1');
    const many = Array.from({ length: 260 }, (_, index) => ({ ...rows[0], runId: `run-many-${String(index).padStart(4, '0')}` }));
    assert.equal(queryRunSummaries(many, { limit: 1000 }).runs.length, 200, 'the limit is at most 200');
    assert.equal(queryRunSummaries(many, {}).runs.length, 50, 'the default page is 50');
    assert.throws(() => queryRunSummaries(rows, { cursor: 'not-a-cursor' }), /cursor/i);
});

test('the store writes a summary on save, summarizes old records, skips other formats and follows retention', async () => {
    const root = path.join(await tempWorkspace('flow-runs-store-'), 'runs');
    try {
        const store = new FlowStudioFileRunStore(root, { files: 3 });
        await store.save(record('run-saved-0001'));
        const written = JSON.parse(await fs.readFile(path.join(root, 'summaries', 'run-saved-0001.json'), 'utf-8'));
        assert.equal(written.format, 'flow-run-summary');
        assert.equal(written.runId, 'run-saved-0001');
        assert.equal((await store.list()).length, 1, 'the record listing does not see the summaries folder');

        await writeRecordFile(root, record('run-legacy-001'));
        await writeRecordFile(root, { ...record('run-other-0001'), format: 'flow-run-v0' });
        await fs.writeFile(path.join(root, 'summaries', 'run-gone-00001.json'), JSON.stringify(summarizeRun(record('run-gone-00001'))));
        await fs.writeFile(path.join(root, 'summaries', 'run-saved-0001.json'), JSON.stringify({ ...written, format: 'flow-run-summary-old' }));
        const listed = await store.listSummaries();
        assert.deepEqual(listed.map(item => item.runId).sort(), ['run-legacy-001', 'run-saved-0001']);
        assert.equal(JSON.parse(await fs.readFile(path.join(root, 'summaries', 'run-legacy-001.json'), 'utf-8')).format, 'flow-run-summary');
        assert.equal(JSON.parse(await fs.readFile(path.join(root, 'summaries', 'run-saved-0001.json'), 'utf-8')).format, 'flow-run-summary', 'a summary with another marker is rewritten');
        await assert.rejects(fs.access(path.join(root, 'summaries', 'run-gone-00001.json')), 'a summary without a record is deleted');
        await assert.rejects(fs.access(path.join(root, 'summaries', 'run-other-0001.json')), 'a record with another marker is not summarized');

        await fs.rm(path.join(root, 'run-other-0001.json'));
        await new Promise(resolve => setTimeout(resolve, 20));
        await store.save(record('run-newest-001'));
        await store.save(record('run-newest-002'));
        const remaining = (await fs.readdir(root)).filter(name => name.endsWith('.json')).sort();
        const summaryFiles = (await fs.readdir(path.join(root, 'summaries'))).sort();
        assert.equal(remaining.length, 3);
        assert.deepEqual(summaryFiles, remaining, 'retention removes a record and its summary together');
    } finally {
        await fs.rm(path.dirname(root), { recursive: true, force: true });
    }
});

test('flow runs --json without a server prints the same page as GET /api/run-summaries', async () => {
    const workspace = await tempWorkspace('flow-runs-cli-');
    const root = path.join(workspace, '.flow-studio', 'runs');
    try {
        const graphPath = path.join(workspace, 'flow.graph.json');
        await fs.writeFile(graphPath, JSON.stringify({ format: 'flow', id: 'end', name: 'End', start: 'end', nodes: [{ id: 'end', type: 'end', label: 'End' }], edges: [] }));
        await writeRecordFile(root, record('run-cli-ok-0001', { createdAt: '2026-11-01T09:00:00.000Z' }));
        await writeRecordFile(root, record('run-cli-fail-001', { createdAt: '2026-11-01T09:01:00.000Z', extra: { status: 'failed', error: 'Boom\nstack' } }));
        await writeRecordFile(root, record('run-cli-fail-002', { createdAt: '2026-11-01T09:02:00.000Z', extra: { status: 'failed', error: 'Second failure' } }));

        const child = spawn(process.execPath, [CLI_ENTRY, 'runs', '--json', '--status', 'failed', '--workspace', workspace], {
            cwd: workspace, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += String(chunk); });
        child.stderr.on('data', chunk => { stderr += String(chunk); });
        const [code] = await once(child, 'exit');
        assert.equal(code, 0, stderr);
        const fromCommand = JSON.parse(stdout);
        assert.deepEqual(fromCommand.runs.map(run => run.runId), ['run-cli-fail-002', 'run-cli-fail-001']);
        assert.equal(fromCommand.runs[1].error, 'Boom');
        assert.deepEqual(fromCommand.counts, { running: 0, waiting: 0, completed: 1, failed: 2, cancelled: 0 });

        // Every trigger kind is an origin: `--origin webhook` lists the webhook run, and the text row shows kind, name and event.
        await writeRecordFile(root, record('run-cli-hook-001', { createdAt: '2026-11-01T09:03:00.000Z', extra: { trigger: { kind: 'webhook', triggerId: 'orders', summary: 'POST order 42' } } }));
        const runFlow = async args => {
            const flow = spawn(process.execPath, [CLI_ENTRY, 'runs', ...args, '--workspace', workspace], { cwd: workspace, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
            let out = '';
            flow.stdout.on('data', chunk => { out += String(chunk); });
            const [exit] = await once(flow, 'exit');
            return { exit, out };
        };
        const webhookRuns = await runFlow(['--json', '--origin', 'webhook']);
        assert.equal(webhookRuns.exit, 0);
        assert.deepEqual(JSON.parse(webhookRuns.out).runs.map(run => [run.runId, run.origin]), [['run-cli-hook-001', { kind: 'webhook', name: 'orders', event: 'POST order 42' }]]);
        const webhookText = await runFlow(['--origin', 'webhook']);
        assert.match(webhookText.out, /Webhook orders: POST order 42/);
        assert.notEqual((await runFlow(['--origin', 'pigeon'])).exit, 0, 'an unknown origin is refused');
        await fs.rm(path.join(root, 'run-cli-hook-001.json'));

        const server = await startCliServer({ workspace, graphPath, extraArgs: ['--simulate'] });
        try {
            const fromRoute = await cliRequest(server, '/api/run-summaries?status=failed');
            assert.equal(fromRoute.status, 200, JSON.stringify(fromRoute.body));
            assert.deepEqual(fromRoute.body, fromCommand);
            const invalid = await cliRequest(server, '/api/run-summaries?status=bogus');
            assert.equal(invalid.status, 400);
            assert.equal(invalid.body.ok, false);

            // A run started on the server writes its summary when it is saved.
            const started = await cliRequest(server, '/api/run', { method: 'POST', body: { graph: { format: 'flow', id: 'live', name: 'Live flow', start: 'end', nodes: [{ id: 'end', type: 'end', label: 'End' }], edges: [] }, simulate: true }, headers: STUDIO });
            assert.equal(started.status, 200, JSON.stringify(started.body));
            const live = await cliRequest(server, '/api/run-summaries?q=live%20FLOW');
            assert.deepEqual(live.body.runs.map(run => [run.runId, run.status, run.origin.kind]), [[started.body.run.id, 'completed', 'manual']]);
            const full = await cliRequest(server, '/api/runs');
            assert.ok(full.body.runs.every(run => Array.isArray(run.events) && run.graph), 'GET /api/runs keeps full records');
        } finally {
            await stopCliServer(server);
        }
    } finally {
        await fs.rm(workspace, { recursive: true, force: true });
    }
});

test('flow runs --workspace <other folder> --json lists the other folder\'s runs', async () => {
    const current = await tempWorkspace('flow-runs-here-');
    const other = await tempWorkspace('flow-runs-other-');
    try {
        await writeRecordFile(path.join(current, '.flow-studio', 'runs'), record('run-here-00001'));
        await writeRecordFile(path.join(other, '.flow-studio', 'runs'), record('run-other-0001'));
        const child = spawn(process.execPath, [CLI_ENTRY, 'runs', '--workspace', other, '--json'], {
            cwd: current, env: { ...process.env, FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += String(chunk); });
        child.stderr.on('data', chunk => { stderr += String(chunk); });
        const [code] = await once(child, 'exit');
        assert.equal(code, 0, stderr);
        assert.deepEqual(JSON.parse(stdout).runs.map(run => run.runId), ['run-other-0001']);
    } finally {
        await fs.rm(current, { recursive: true, force: true });
        await fs.rm(other, { recursive: true, force: true });
    }
});

test('listing 2,000 runs and querying a page of 50 takes under 3 seconds', async () => {
    const root = path.join(await tempWorkspace('flow-runs-volume-'), 'runs');
    try {
        await fs.mkdir(path.join(root, 'summaries'), { recursive: true });
        const statuses = ['completed', 'failed', 'cancelled', 'waiting', 'running'];
        for (let batch = 0; batch < 2000; batch += 200) {
            await Promise.all(Array.from({ length: 200 }, async (_, offset) => {
                const index = batch + offset;
                const value = record(`run-volume-${String(index).padStart(5, '0')}`, {
                    createdAt: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
                    extra: { status: statuses[index % 5] }
                });
                await fs.writeFile(path.join(root, `${value.id}.json`), JSON.stringify(value));
                await fs.writeFile(path.join(root, 'summaries', `${value.id}.json`), JSON.stringify(summarizeRun(value)));
            }));
        }
        const store = new FlowStudioFileRunStore(root, { files: 5000 });
        const started = process.hrtime.bigint();
        const page = queryRunSummaries(await store.listSummaries(), { limit: 50, status: ['failed', 'completed'] });
        const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
        console.log(`AC-A1-4: listSummaries + queryRunSummaries over 2000 runs: ${elapsedMs.toFixed(0)} ms`);
        assert.equal(page.runs.length, 50);
        assert.equal(page.total, 800);
        assert.ok(elapsedMs < 3000, `took ${elapsedMs} ms`);
    } finally {
        await fs.rm(path.dirname(root), { recursive: true, force: true });
    }
});
