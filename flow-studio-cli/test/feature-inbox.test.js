'use strict';

// The inbox (slice A2): `GET /api/inbox` and `flow inbox` list every dialog and gate waiting in the workspace,
// read from the run summaries; answering uses the existing answer and resume routes.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { inboxItems } = require('../lib/features/inbox/index');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

const CLI_ENTRY = path.resolve(__dirname, '../lib/index.js');
const GATE_TIMEOUT_MS = 3_600_000;

function dialogGraph(id, name, dialog) {
    return {
        format: 'flow', id, name, start: 'ask',
        nodes: [
            { id: 'ask', type: 'dialog', label: `${name} step`, dialog: {
                surface: { components: [{ id: 'root', component: 'Column', children: ['note'] }, { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } }], dataModel: { note: '' } },
                actions: [{ id: 'ok', label: 'OK', next: 'end' }],
                channels: ['studio'],
                outputPath: 'answer',
                ...dialog
            } },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 10, maxDurationMs: 60_000 }
    };
}

function gateGraph() {
    return {
        format: 'flow', id: 'approvals', name: 'Approvals', start: 'approval',
        nodes: [
            { id: 'approval', type: 'gate', label: 'Approve spending', gate: { kind: 'human', prompt: 'Approve?', timeoutMs: GATE_TIMEOUT_MS }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 10, maxDurationMs: 60_000 }
    };
}

function summary(runId, waiting, status = 'waiting') {
    return { format: 'flow-run-summary', runId, flowId: 'f', flowName: 'F', status, origin: { kind: 'manual' }, startedAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', durationMs: 0, stepsDone: 0, stepsTotal: 1, costUsd: 0, tokens: 0, ...(waiting ? { waiting } : {}) };
}

test('inboxItems keeps the waiting summaries, due ones first by due time, then the oldest first', () => {
    const item = (since, dueAt) => ({ kind: 'form', title: 'T', stepId: 's', stepLabel: 'S', since, ...(dueAt ? { dueAt } : {}) });
    const items = inboxItems([
        summary('run-new', item('2026-11-01T10:05:00.000Z')),
        summary('run-done', undefined, 'completed'),
        summary('run-due-late', item('2026-11-01T10:00:00.000Z', '2026-11-01T12:00:00.000Z')),
        summary('run-old', item('2026-11-01T10:01:00.000Z')),
        summary('run-due-soon', item('2026-11-01T10:06:00.000Z', '2026-11-01T11:00:00.000Z')),
        summary('run-no-person')
    ]);
    assert.deepEqual(items.map(entry => entry.runId), ['run-due-soon', 'run-due-late', 'run-old', 'run-new']);
    assert.deepEqual(items[0], { runId: 'run-due-soon', stepId: 's', kind: 'form', title: 'T', flowId: 'f', flowName: 'F', stepLabel: 'S', since: '2026-11-01T10:06:00.000Z', dueAt: '2026-11-01T11:00:00.000Z' });
    assert.equal('dueAt' in items[2], false);
});

test('GET /api/inbox lists a waiting form, review and gate; answering removes them; flow inbox --json agrees', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-inbox-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(gateGraph()), 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: 'en' }, extraArgs: ['--simulate'] });
    t.after(async () => {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true });
    });

    const waitForStatus = async (runId, status) => {
        const deadline = Date.now() + 20_000;
        for (;;) {
            const { body } = await cliRequest(server, `/api/runs/${runId}`);
            assert.notEqual(body.run.status, 'failed', body.run.error);
            if (body.run.status === status) return body.run;
            if (Date.now() > deadline) throw new Error(`run ${runId} did not reach ${status}: ${body.run.status}`);
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    };
    const startDialog = async graph => {
        const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph, input: { draft: '# Draft' } } });
        assert.equal(started.status, 202, JSON.stringify(started.body));
        return waitForStatus(started.body.run.id, 'waiting');
    };

    const form = await startDialog(dialogGraph('intake', 'Intake', { title: 'Fill the intake form' }));
    const review = await startDialog(dialogGraph('drafts', 'Drafts', { title: 'Read the draft', show: [{ kind: 'markdown', from: 'draft' }] }));
    const gateStarted = await cliRequest(server, '/api/run', { method: 'POST', body: { graph: gateGraph() } });
    assert.equal(gateStarted.status, 200, JSON.stringify(gateStarted.body));
    assert.equal(gateStarted.body.result.status, 'waiting');
    const gateId = gateStarted.body.run.id;

    // A record that cannot be read does not fail the listing.
    await fs.writeFile(path.join(workspace, '.flow-studio', 'runs', 'run-broken-0001.json'), '{ not json', 'utf8');

    const listed = await cliRequest(server, '/api/inbox');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.equal(listed.body.ok, true);
    assert.equal(listed.body.total, 3);
    const [gateItem, formItem, reviewItem] = listed.body.items;
    assert.deepEqual(listed.body.items.map(item => [item.runId, item.kind]), [[gateId, 'gate'], [form.id, 'form'], [review.id, 'review']], 'the gate with a due time first, then the oldest');
    assert.deepEqual(Object.keys(gateItem).sort(), ['dueAt', 'flowId', 'flowName', 'kind', 'runId', 'since', 'stepId', 'stepLabel', 'title']);
    assert.equal(gateItem.stepId, 'approval');
    assert.equal(gateItem.stepLabel, 'Approve spending');
    assert.equal(gateItem.flowName, 'Approvals');
    assert.equal(Date.parse(gateItem.dueAt) - Date.parse(gateItem.since), GATE_TIMEOUT_MS);
    assert.deepEqual(
        { stepId: formItem.stepId, title: formItem.title, flowId: formItem.flowId, flowName: formItem.flowName, stepLabel: formItem.stepLabel },
        { stepId: 'ask', title: 'Fill the intake form', flowId: 'intake', flowName: 'Intake', stepLabel: 'Intake step' }
    );
    assert.equal(reviewItem.title, 'Read the draft');
    assert.ok(Date.parse(formItem.since) <= Date.parse(reviewItem.since));
    assert.equal('dueAt' in formItem, false);

    const summaries = await cliRequest(server, '/api/run-summaries?status=waiting');
    assert.deepEqual(summaries.body.runs.map(run => run.runId).sort(), listed.body.items.map(item => item.runId).sort(), 'the inbox and the runs list agree');

    const fromCommand = await runCli(['inbox', '--json', '--workspace', workspace], workspace);
    assert.equal(fromCommand.code, 0, fromCommand.stderr);
    assert.deepEqual(JSON.parse(fromCommand.stdout), listed.body, 'flow inbox --json prints the same answer without a server');

    const answered = await cliRequest(server, `/api/runs/${form.id}/answer`, { method: 'POST', body: { action: 'ok', data: { note: 'done' } } });
    assert.equal(answered.status, 202, JSON.stringify(answered.body));
    await waitForStatus(form.id, 'completed');
    const resumed = await cliRequest(server, `/api/runs/${gateId}/resume`, { method: 'POST', body: { checkpointId: gateStarted.body.result.waiting.checkpointId, gate: { decisionId: 'continue' } } });
    assert.equal(resumed.status, 202, JSON.stringify(resumed.body));
    await waitForStatus(gateId, 'completed');

    const after = await cliRequest(server, '/api/inbox');
    assert.deepEqual(after.body.items.map(item => item.runId), [review.id], 'the answered form and the decided gate are gone');
    assert.equal(after.body.total, 1);

    const text = await runCli(['inbox', '--workspace', workspace], workspace);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /1 waiting for you\./);
    assert.match(text.stdout, /Review {2}Read the draft/);
});

async function runCli(args, cwd) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
        cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}
