'use strict';

// Generated screens in the CLI (slice G4): a generated question answered through the server, kept with
// `flow screens keep --json`, and a screen generated with the replay model of test/fixtures/generator/.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setLocale, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
const { FlowScreensService } = require('../lib/features/screens/screens-service');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

setLocale('en');

const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const REPLAY_DIR = path.join(__dirname, 'fixtures', 'generator');

function agentGraph() {
    return {
        format: 'flow', id: 'screens-feature', name: 'Screens feature', start: 'start',
        permissions: { allow: ['runner:invoke', 'tool:read', 'ui:generate'] },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'agent', position: { x: 0, y: 0 } },
            {
                id: 'agent', type: 'agent', label: 'Ask', prompt: 'Ask the person', runner: { providerId: 'openai' },
                agentTools: [{ use: 'ask_person' }], next: 'end', position: { x: 0, y: 200 }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 60_000 }
    };
}

function runCli(args, { cwd, env = {} } = {}) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += String(chunk); });
        child.stderr.on('data', chunk => { stderr += String(chunk); });
        child.on('close', code => resolve({ code, stdout, stderr }));
    });
}

test('a generated question is answered through the server and kept with flow screens keep --json', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-screens-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(agentGraph(), null, 2), 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: 'en' }, extraArgs: ['--simulate'] });
    t.after(async () => {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

    const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph: agentGraph(), input: {} } });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run.id;
    await waitForStatus(runId, 'waiting');

    const inbox = await cliRequest(server, '/api/inbox');
    assert.ok(inbox.body.items.some(item => item.runId === runId && item.title === 'Sample question'), JSON.stringify(inbox.body));
    const open = await cliRequest(server, `/api/runs/${runId}/dialog`);
    assert.equal(open.status, 200, JSON.stringify(open.body));
    assert.equal(open.body.dialog.source.kind, 'tool');
    const useId = open.body.dialog.source.useId;

    const refused = await cliRequest(server, `/api/runs/${runId}/answer`, { method: 'POST', body: { action: 'submit', data: { choice: ['a', 'b'], comment: '' } } });
    assert.equal(refused.status, 422, 'an answer off the question is refused');
    const answered = await cliRequest(server, `/api/runs/${runId}/answer`, { method: 'POST', body: { action: 'submit', data: { choice: ['a'], comment: 'fine' } } });
    assert.equal(answered.status, 202, JSON.stringify(answered.body));
    const done = await waitForStatus(runId, 'completed');
    assert.ok(done.events.some(event => event.kind === 'dialog.answered' && event.nodeId === 'agent'));

    const kept = await runCli(['screens', 'keep', runId, useId, '--json', '--workspace', workspace], { cwd: workspace });
    assert.equal(kept.code, 0, kept.stderr || kept.stdout);
    const answer = JSON.parse(kept.stdout);
    assert.deepEqual(answer, { ok: true, nodeId: 'kept-1', graphPath: 'flow.graph.json' });
    const written = JSON.parse(await fs.readFile(graphPath, 'utf8'));
    const node = written.nodes.find(item => item.id === 'kept-1');
    assert.equal(node.type, 'dialog');
    assert.equal(node.dialog.title, 'Sample question');
    assert.equal(node.dialog.outputPath, 'screens.kept-1');
    assert.equal(written.nodes.find(item => item.id === 'agent').next, 'kept-1');
    assert.equal(node.next, 'end');
    const validation = validateFlowStudioGraph(written);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));

    const missing = await runCli(['screens', 'keep', runId, 'no-such-use', '--json', '--workspace', workspace], { cwd: workspace });
    assert.equal(missing.code, 1);
    assert.equal(JSON.parse(missing.stdout).ok, false);
});

test('POST /api/screens/keep refuses a body without runId and useId', { timeout: 60_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-screens-route-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(agentGraph()), 'utf8');
    const server = await startCliServer({ workspace, graphPath, extraArgs: ['--simulate'] });
    t.after(async () => {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const bad = await cliRequest(server, '/api/screens/keep', { method: 'POST', body: {} });
    assert.equal(bad.status, 400);
    const unknown = await cliRequest(server, '/api/screens/keep', { method: 'POST', body: { runId: 'run-none', useId: 'u' } });
    assert.equal(unknown.status, 404);
});

test('a screen is generated from a description with the replay model, and repair adds the missing variant', async t => {
    const previous = { hooks: process.env.FLOW_TEST_HOOKS, dir: process.env.FLOW_GENERATOR_REPLAY_DIR };
    process.env.FLOW_TEST_HOOKS = '1';
    process.env.FLOW_GENERATOR_REPLAY_DIR = REPLAY_DIR;
    t.after(() => {
        for (const [key, value] of [['FLOW_TEST_HOOKS', previous.hooks], ['FLOW_GENERATOR_REPLAY_DIR', previous.dir]]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const outcome = await new FlowScreensService().generate(
        { kind: 'dialog', description: 'Ask where to publish', binding: { providerId: 'openai', modelId: 'replay' }, runId: 'r' },
        new AbortController().signal
    );
    assert.equal(outcome.ok, true, outcome.message);
    const choice = outcome.recipe.surface.components.find(component => component.component === 'ChoicePicker');
    assert.equal(choice.variant, 'mutuallyExclusive', 'the second recorded answer, after the repair, is the one kept');

    const cli = await runCli(['screens', 'generate', '--kind', 'dialog', '--describe', 'Ask where to publish', '--model', 'openai/replay', '--json'], {
        cwd: os.tmpdir(), env: { FLOW_TEST_HOOKS: '1', FLOW_GENERATOR_REPLAY_DIR: REPLAY_DIR }
    });
    assert.equal(cli.code, 0, cli.stderr || cli.stdout);
    const printed = JSON.parse(cli.stdout);
    assert.equal(printed.ok, true);
    assert.equal(printed.recipe.title, 'Where to publish?');

    const noModel = await new FlowScreensService().generate({ kind: 'dialog', description: 'x', runId: 'r' }, new AbortController().signal);
    assert.equal(noModel.ok, false);
});
