'use strict';

/**
 * End-to-end proof of Flow 2.0 (AC-E1-1): a flow with a dialog choice input is saved as a template in workspace A
 * with user library A and exported as a zip; in workspace B with a fresh user library B the zip is imported (inert),
 * used with `--inspected` and run simulated through `flow serve`. The waiting dialog appears in `GET /api/inbox` and
 * `flow inbox --json`, is answered by `flow answer --data` with a typed value, and the finished run appears in
 * `GET /api/run-summaries` and `flow runs --json`, with the typed value in its result.
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

const CLI_ENTRY = path.resolve(__dirname, '../lib/index.js');
const TEMPLATE_NAME = 'Channel review';

function channelReviewGraph() {
    return {
        format: 'flow',
        id: 'channel-review',
        name: TEMPLATE_NAME,
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'review' },
            {
                id: 'review', type: 'dialog', label: 'Pick a channel',
                dialog: {
                    title: 'Where should it go?',
                    surface: {
                        components: [
                            { id: 'root', component: 'Column', children: ['channel'] },
                            {
                                id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
                                options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }]
                            }
                        ],
                        dataModel: { channel: [] }
                    },
                    actions: [{ id: 'approve', label: 'Approve', style: 'primary', next: 'done' }],
                    channels: ['studio', 'cli'],
                    outputPath: 'review.answer'
                }
            },
            { id: 'done', type: 'end', label: 'Done' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 60_000 }
    };
}

/** Cleanups run last-in first-out: the server stops before its workspace is removed. */
function deferrer(t) {
    const tasks = [];
    t.after(async () => {
        for (const task of tasks.reverse()) await Promise.resolve().then(task).catch(() => undefined);
    });
    return task => tasks.push(task);
}

async function tempDir(defer, prefix) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    defer(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return dir;
}

/** Runs the real `flow` process and answers `{ code, stdout, stderr }`. */
async function flow(args, { cwd, configDir }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
        cwd,
        env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: configDir },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

async function flowJson(args, options) {
    const result = await flow([...args, '--json'], options);
    assert.equal(result.code, 0, `flow ${args.join(' ')} failed: ${result.stderr}`);
    return JSON.parse(result.stdout);
}

async function until(description, probe, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        last = await probe();
        if (last) return last;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${description}`);
}

test('a dialog flow travels as a template from one workspace and library to another, waits in the inbox, takes a typed answer and lands in the runs list', { timeout: 180_000 }, async t => {
    const defer = deferrer(t);
    // Workspace A with user library A: save the flow as a template and export it.
    const workspaceA = await tempDir(defer, 'flow-e2e-a-');
    const libraryA = await tempDir(defer, 'flow-e2e-library-a-');
    await fs.writeFile(path.join(workspaceA, 'review.graph.json'), JSON.stringify(channelReviewGraph(), null, 2), 'utf8');
    const saved = await flowJson(['template', 'save', 'review.graph.json', '--name', TEMPLATE_NAME, '--description', 'Ask where a draft goes', '--workspace', workspaceA], { cwd: workspaceA, configDir: libraryA });
    assert.equal(saved.name, TEMPLATE_NAME);
    assert.equal(saved.origin, 'saved');
    assert.ok(existsSync(path.join(libraryA, 'templates', saved.id)), 'the template is in library A');
    const exported = await flowJson(['template', 'export', saved.id, 'channel-review.zip', '--workspace', workspaceA], { cwd: workspaceA, configDir: libraryA });
    assert.equal(exported.ok, true);
    assert.ok(exported.bytes > 0);

    // Workspace B with a fresh user library B: import the zip (inert), then use it with --inspected.
    const workspaceB = await tempDir(defer, 'flow-e2e-b-');
    const libraryB = await tempDir(defer, 'flow-e2e-library-b-');
    const zipB = path.join(workspaceB, 'channel-review.zip');
    await fs.copyFile(exported.file, zipB);
    const filesBefore = await fs.readdir(workspaceB);
    const imported = await flowJson(['template', 'import', zipB, '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    assert.equal(imported.template.origin, 'imported');
    assert.equal(imported.template.inspected, false);
    assert.deepEqual(await fs.readdir(workspaceB), filesBefore, 'the import writes nothing into the workspace');
    const id = imported.template.id;
    const refused = await flow(['template', id, 'flow.graph.json', '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    assert.notEqual(refused.code, 0, 'an imported template is refused before its inspection is confirmed');
    const used = await flowJson(['template', id, 'flow.graph.json', '--inspected', '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    assert.equal(used.ok, true);
    const graph = JSON.parse(await fs.readFile(used.file, 'utf8'));
    assert.equal(graph.format, 'flow');
    assert.ok(graph.nodes.some(node => node.type === 'dialog'), 'the dialog travelled with the template');

    // Run it simulated through a server in workspace B.
    const server = await startCliServer({ workspace: workspaceB, graphPath: used.file, env: { FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: libraryB }, extraArgs: ['--simulate'] });
    defer(() => stopCliServer(server));
    const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph, input: {} } });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run.id;
    await until('the run to wait for its dialog', async () => {
        const { body } = await cliRequest(server, `/api/runs/${runId}`);
        assert.notEqual(body.run.status, 'failed', body.run.error);
        return body.run.status === 'waiting';
    });

    // The waiting dialog is in the inbox route and in flow inbox --json.
    const inbox = await cliRequest(server, '/api/inbox');
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    const item = inbox.body.items.find(entry => entry.runId === runId);
    assert.ok(item, 'the waiting dialog is in GET /api/inbox');
    assert.deepEqual({ kind: item.kind, stepId: item.stepId, title: item.title, flowName: item.flowName }, { kind: 'form', stepId: 'review', title: 'Where should it go?', flowName: TEMPLATE_NAME });
    const inboxCommand = await flowJson(['inbox', '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    assert.deepEqual(inboxCommand, inbox.body, 'flow inbox --json agrees with the route');

    // Answer it with a typed value, a channel that is not one of the listed options.
    const answered = await flowJson(['answer', runId, '--action', 'approve', '--data', JSON.stringify({ channel: ['Podcast'] }), '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    assert.equal(answered.status, 'completed');
    assert.deepEqual(answered.answer.typed, { channel: ['Podcast'] });

    // The finished run is in the runs route and in flow runs --json, with the typed value in its result.
    const summaries = await until('the completed run in GET /api/run-summaries', async () => {
        const { status, body } = await cliRequest(server, '/api/run-summaries');
        assert.equal(status, 200, JSON.stringify(body));
        return body.runs.find(run => run.runId === runId && run.status === 'completed') ? body : undefined;
    });
    assert.equal(summaries.runs.find(run => run.runId === runId).flowName, TEMPLATE_NAME);
    const runsCommand = await flowJson(['runs', '--workspace', workspaceB], { cwd: workspaceB, configDir: libraryB });
    const listed = runsCommand.runs.find(run => run.runId === runId);
    assert.equal(listed?.status, 'completed', 'flow runs --json lists the completed run');
    const finished = await cliRequest(server, `/api/runs/${runId}`);
    assert.equal(finished.body.run.status, 'completed');
    assert.deepEqual(finished.body.run.result.finalContext.review.answer.typed, { channel: ['Podcast'] });
    assert.deepEqual(finished.body.run.result.finalContext.review.answer.data, { channel: ['Podcast'] });

    const after = await cliRequest(server, '/api/inbox');
    assert.equal(after.body.items.some(entry => entry.runId === runId), false, 'the answered dialog left the inbox');
});
