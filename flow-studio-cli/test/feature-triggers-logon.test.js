'use strict';

// Logon trigger (slice K6): a daemon started with `--logon` (as the autostart entry starts it) fires each enabled
// logon trigger once over several ticks; a daemon started without it fires none.

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { childEnv, daemonStatus, runCli, setClock, startDaemon, stopDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

const T0 = '2026-12-02T09:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function graph(triggers) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'at-logon', name: 'At logon', start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers
    };
}

const base = { kind: 'logon', overlap: 'queue', mode: 'simulate' };

test('a daemon started with --logon fires each logon trigger once; one started without it fires none', { timeout: 180_000 }, async t => {
    const configDir = await tempDir(t, 'flow-logon-config-');
    const workspace = await tempDir(t, 'flow-logon-ws-');
    await writeJson(path.join(workspace, 'flow.graph.json'), graph([
        { id: 'hello', enabled: true, ...base },
        { id: 'also', enabled: true, ...base, overlap: 'skip' },
        { id: 'off', enabled: false, ...base }
    ]));
    await writeDaemonSettingsFile(configDir);
    const env = childEnv(configDir);
    assert.equal((await runCli(['daemon', 'register', workspace], { cwd: workspace, env })).code, 0);
    const clockFile = path.join(configDir, 'clock.txt');
    const history = (current, triggerId) => current.triggers.find(item => item.triggerId === triggerId).history;
    const tickedAt = (daemon, iso) => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });

    // Without --logon: several ticks, nothing fires.
    await setClock(clockFile, T0);
    let daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    await tickedAt(daemon, T0);
    await setClock(clockFile, at(30));
    let current = await tickedAt(daemon, at(30));
    for (const id of ['hello', 'also', 'off']) assert.deepEqual(history(current, id), [], `${id} does not fire without --logon`);
    await stopDaemon(daemon);

    // With --logon: each enabled trigger fires once over several ticks.
    await setClock(clockFile, at(60));
    daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile, args: ['--logon'] });
    current = await until('both logon runs', async () => {
        const status = await daemonStatus(daemon);
        return history(status, 'hello').length && history(status, 'also').length ? status : undefined;
    });
    for (const seconds of [90, 120, 150]) {
        await setClock(clockFile, at(seconds));
        current = await tickedAt(daemon, at(seconds));
    }
    const user = os.userInfo().username;
    for (const id of ['hello', 'also']) {
        assert.deepEqual(history(current, id).map(entry => [entry.decision, entry.event]), [['ran', `Logon of ${user}`]], `${id} fires once`);
    }
    assert.deepEqual(history(current, 'off'), []);
});
