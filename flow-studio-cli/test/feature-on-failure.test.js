'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { setLocale, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
const { FEATURES } = require('../lib/features/index');
const { writeChannelSettings } = require('../lib/features/notify/index');
const { createLaunchBuilder } = require('../lib/launch');
const { FlowStudioRunManager } = require('../lib/run-manager');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { startFakeTelegram } = require('./helpers/fake-telegram');

setLocale('en');

const FAKE_BOT_TOKEN = '123456:fake-bot-token-not-a-secret';
const CHAT_ID = '1001';
const entrypoint = path.resolve(__dirname, '../lib/index.js');

/** A flow whose only step fails (an unknown name in a Transform), with the given `onFailure`. */
function failingGraph(onFailure, id = 'nightly-report') {
    return {
        format: 'flow', id, name: 'Nightly report', start: 'start', onFailure,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'prepare' },
            { id: 'prepare', type: 'transform', label: 'Prepare', condition: '({ prepared: 1 })', next: 'boom' },
            { id: 'boom', type: 'transform', label: 'Boom', condition: '({ value: notDefined.value })', next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** The flow started on failure: it copies the failed run's id from `input.event` into its state. */
const incidentGraph = {
    format: 'flow', id: 'incident', name: 'Incident', start: 'start',
    nodes: [
        { id: 'start', type: 'input', label: 'Start', next: 'note' },
        { id: 'note', type: 'transform', label: 'Note', condition: '({ noted: true })', next: 'end' },
        { id: 'end', type: 'end', label: 'End' }
    ],
    edges: []
};

async function workspace(t, graph) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-on-failure-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const graphPath = path.join(root, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(graph, null, 2));
    await fs.writeFile(path.join(root, 'incident.graph.json'), JSON.stringify(incidentGraph, null, 2));
    return { root, graphPath };
}

async function server(t, root, graphPath) {
    const store = new FlowStudioFileRunStore(path.join(root, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const launch = createLaunchBuilder({ workspaceRoot: root, graphPath, options: {} });
    // The vault of the test is in memory: only the fake bot token is in it.
    const secrets = new Map([['TELEGRAM_BOT', FAKE_BOT_TOKEN]]);
    launch.feature.secrets = { get: async name => secrets.get(name), set: async (name, value) => { secrets.set(name, value); } };
    return { store, manager, launch };
}

test('the on-failure feature is registered and the graphs validate', () => {
    assert.ok(FEATURES.some(feature => feature.id === 'on-failure' && typeof feature.onRunFinished === 'function'));
    assert.deepEqual(validateFlowStudioGraph(failingGraph({ notify: ['telegram'], startFlow: 'incident' })).errors, []);
});

test('a failed run notifies through the Bot API and starts the named flow with its id, error and state', async t => {
    const graph = failingGraph({ notify: ['telegram'], startFlow: 'incident' });
    const { root, graphPath } = await workspace(t, graph);
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    await writeChannelSettings(root, { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } });
    const { store, manager, launch } = await server(t, root, graphPath);

    const started = await manager.start(await launch.build(graph, { input: {} }));
    const failed = await manager.wait(started.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /notDefined/);

    const sent = telegram.calls('sendMessage');
    assert.equal(sent.length, 1);
    assert.match(sent[0].params.text, /Nightly report/);
    assert.match(sent[0].params.text, /notDefined/);

    const saved = await store.get(failed.id);
    assert.equal(saved.status, 'failed', 'the actions never change the failed run');
    const actions = saved.events.filter(event => event.kind === 'run.onFailure');
    assert.deepEqual(actions.map(event => [event.detail.action, event.detail.ok]), [['notify', true], ['startFlow', true]]);
    const incidentId = actions[1].detail.runId;
    const incident = await manager.wait(incidentId);
    assert.equal(incident.status, 'completed', incident.error);
    assert.equal(incident.graph.id, 'incident');
    assert.deepEqual(incident.trigger, { kind: 'failure', sourceRunId: failed.id, summary: `Nightly report failed: ${failed.error}` });
    assert.equal(incident.input.event.runId, failed.id);
    assert.equal(incident.input.event.graphId, 'nightly-report');
    assert.equal(incident.input.event.error, failed.error);
    assert.equal(incident.input.event.state.prepared, 1);
});

test('a completed run does nothing', async t => {
    const graph = { ...failingGraph({ notify: ['telegram'], startFlow: 'incident' }), id: 'fine' };
    graph.nodes = graph.nodes.filter(node => node.id !== 'boom').map(node => node.id === 'prepare' ? { ...node, next: 'end' } : node);
    const { root, graphPath } = await workspace(t, graph);
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    await writeChannelSettings(root, { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } });
    const { store, manager, launch } = await server(t, root, graphPath);
    const started = await manager.start(await launch.build(graph, { input: {} }));
    const done = await manager.wait(started.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(telegram.calls('sendMessage').length, 0);
    assert.equal((await store.get(done.id)).events.filter(event => event.kind === 'run.onFailure').length, 0);
    assert.equal((await store.list(50)).length, 1, 'no other run was started');
});

test('a missing flow is reported as a failed action and the run stays failed', async t => {
    const graph = failingGraph({ startFlow: 'does-not-exist' });
    const { root, graphPath } = await workspace(t, graph);
    const { store, manager, launch } = await server(t, root, graphPath);
    const started = await manager.start(await launch.build(graph, { input: {} }));
    const failed = await manager.wait(started.id);
    const saved = await store.get(failed.id);
    assert.equal(saved.status, 'failed');
    const [action] = saved.events.filter(event => event.kind === 'run.onFailure');
    assert.equal(action.detail.ok, false);
    assert.match(action.detail.error, /does-not-exist/);
});

test('flow run starts the named flow after a failed run and prints the action', async t => {
    const graph = failingGraph({ startFlow: 'incident' });
    const { root, graphPath } = await workspace(t, graph);
    const run = spawnSync(process.execPath, [entrypoint, 'run', graphPath], {
        cwd: root, encoding: 'utf8', env: { ...process.env, FLOW_LOCALE: 'en', LANG: 'en_US.UTF-8' }, timeout: 60_000
    });
    const result = JSON.parse(run.stdout);
    assert.equal(result.status, 'failed', run.stderr);
    const action = result.events.find(event => event.kind === 'run.onFailure');
    assert.equal(action.detail.action, 'startFlow');
    assert.equal(action.detail.ok, true, JSON.stringify(action.detail));
    const store = new FlowStudioFileRunStore(path.join(root, '.flow-studio', 'runs'));
    await store.initialize();
    const incident = await store.get(action.detail.runId);
    assert.equal(incident.status, 'completed', incident.error);
    assert.equal(incident.trigger.kind, 'failure');
    assert.equal(incident.trigger.sourceRunId, result.runId);
    assert.equal(incident.input.event.runId, result.runId);
    assert.match(incident.input.event.error, /notDefined/);
});
