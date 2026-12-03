'use strict';

// Run-finished trigger (slice K4): an ended run of flow A starts flow B with A's run in `input.event`, only for the
// statuses B watches and only for runs that ended after B's trigger was first seen; A triggering B and B triggering A
// stops after one round with a `skipped` entry whose reason is `loop`; the source never changes A's run record.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { childEnv, daemonStatus, runCli, setClock, startDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

const T0 = '2026-12-02T09:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function graph(id, triggers, maxSteps = 20) {
    return {
        format: FLOW_GRAPH_FORMAT, id, name: id, start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps, maxDurationMs: 60_000 }, triggers
    };
}

const base = { enabled: true, overlap: 'queue', mode: 'simulate' };
/** A disabled schedule, only there so that `flow triggers test` can start the flow. */
const starter = id => ({ id, kind: 'schedule', ...base, enabled: false, overlap: 'skip', schedule: { every: '30m', tz: 'UTC' }, catchUp: 'ignore' });
const runTrigger = (id, run) => ({ id, kind: 'run', ...base, run });

const runFile = (workspace, runId) => path.join(workspace, '.flow-studio', 'runs', `${runId}.json`);
const readRecord = async (workspace, runId) => JSON.parse(await fs.readFile(runFile(workspace, runId), 'utf8'));
const settled = (workspace, runId) => until(`run ${runId} settled`, async () => {
    const record = await readRecord(workspace, runId);
    return record.status === 'running' || record.status === 'waiting' ? undefined : record;
});

test('a run trigger starts its flow once per ended run of the other flow, for the statuses it watches, and stops loops', { timeout: 180_000 }, async t => {
    const configDir = await tempDir(t, 'flow-run-config-');
    const workspace = await tempDir(t, 'flow-run-ws-');
    const write = (name, value) => writeJson(path.join(workspace, `${name}.graph.json`), value);
    await write('a', graph('a', [starter('a-start')]));
    await write('b', graph('b', [runTrigger('after-a', { graph: 'a' })]));
    await write('c', graph('c', [runTrigger('a-failed', { graph: 'a', statuses: ['failed'] })]));
    await write('x', graph('x', [starter('x-start'), runTrigger('after-y', { graph: 'y' })]));
    await write('y', graph('y', [runTrigger('after-x', { graph: 'x' })]));
    await writeDaemonSettingsFile(configDir);
    const env = childEnv(configDir);
    const cli = args => runCli(args, { cwd: workspace, env });
    assert.equal((await cli(['daemon', 'register', workspace])).code, 0);
    const startFlow = async (graphId, triggerId) => {
        const result = await cli(['triggers', 'test', graphId, triggerId, '--json']);
        return JSON.parse(result.stdout);
    };

    // A run of A that ended before B's trigger was first seen starts nothing.
    const old = await startFlow('a', 'a-start');
    assert.equal(old.status, 'completed');

    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const history = (current, triggerId) => current.triggers.find(item => item.triggerId === triggerId).history;
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });
    const historyAt = (iso, triggerId, length) => until(`${length} entries of ${triggerId}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso && history(current, triggerId).length >= length ? current : undefined;
    });
    let current = await tickedAt(T0);
    assert.deepEqual(history(current, 'after-a'), []);
    await setClock(clockFile, at(30));
    current = await tickedAt(at(30));
    assert.deepEqual(history(current, 'after-a'), [], 'the old run of A starts nothing');

    // A completed run of A starts B once, with A's run in input.event; the record of A is left as it was.
    const done = await startFlow('a', 'a-start');
    assert.equal(done.status, 'completed');
    const sourceBefore = await fs.readFile(runFile(workspace, done.runId), 'utf8');
    await setClock(clockFile, at(60));
    current = await historyAt(at(60), 'after-a', 1);
    const ran = history(current, 'after-a');
    const summary = `a completed (run ${done.runId.slice(0, 8)})`;
    assert.deepEqual(ran.map(entry => [entry.decision, entry.event]), [['ran', summary]]);
    assert.deepEqual(history(current, 'a-failed'), []);
    const chained = await settled(workspace, ran[0].runId);
    assert.equal(chained.status, 'completed');
    assert.deepEqual(chained.trigger, { kind: 'run', triggerId: 'after-a', summary });
    const source = await readRecord(workspace, done.runId);
    const event = chained.input.event;
    assert.equal(event.runId, done.runId);
    assert.equal(event.graphId, 'a');
    assert.equal(event.status, 'completed');
    assert.equal(event.error, undefined);
    assert.equal(event.result.finishedAt, source.result.finishedAt);
    assert.equal(typeof event.result.durationMs, 'number');
    assert.equal(typeof event.result.costUsd, 'number');
    assert.deepEqual(event.state, JSON.parse(JSON.stringify(source.result.finalContext)));
    assert.deepEqual(event.chain, ['a']);

    // Later ticks start nothing more.
    await setClock(clockFile, at(90));
    current = await tickedAt(at(90));
    assert.equal(history(current, 'after-a').length, 1);

    // A failed run of A starts nothing for `completed`, and one run for `statuses: ['failed']`.
    await write('a', graph('a', [starter('a-start')], 1));
    const failed = await startFlow('a', 'a-start');
    assert.equal(failed.status, 'failed');
    await setClock(clockFile, at(120));
    current = await historyAt(at(120), 'a-failed', 1);
    const onFailure = history(current, 'a-failed');
    assert.deepEqual(onFailure.map(entry => [entry.decision, entry.event]), [['ran', `a failed (run ${failed.runId.slice(0, 8)})`]]);
    assert.equal(history(current, 'after-a').length, 1, 'a failed run starts nothing for completed');
    const failureRun = await settled(workspace, onFailure[0].runId);
    assert.equal(failureRun.input.event.status, 'failed');
    assert.equal(failureRun.input.event.runId, failed.runId);
    assert.ok(failureRun.input.event.error);

    // X starts Y; Y's end would start X again, which is in the chain: one `skipped` entry with reason `loop`.
    const first = await startFlow('x', 'x-start');
    assert.equal(first.status, 'completed');
    await setClock(clockFile, at(150));
    current = await historyAt(at(150), 'after-x', 1);
    const yRan = history(current, 'after-x');
    assert.deepEqual(yRan.map(entry => entry.decision), ['ran']);
    const yRun = await settled(workspace, yRan[0].runId);
    assert.deepEqual(yRun.input.event.chain, ['x']);
    await setClock(clockFile, at(180));
    current = await historyAt(at(180), 'after-y', 1);
    assert.deepEqual(history(current, 'after-y').map(entry => [entry.decision, entry.reason, entry.runId]), [['skipped', 'loop', undefined]]);
    await setClock(clockFile, at(210));
    current = await tickedAt(at(210));
    assert.equal(history(current, 'after-x').length, 1, 'the loop stops after one round');
    assert.equal(history(current, 'after-y').length, 1);

    // The source only reads run records.
    assert.equal(await fs.readFile(runFile(workspace, done.runId), 'utf8'), sourceBefore);
});
