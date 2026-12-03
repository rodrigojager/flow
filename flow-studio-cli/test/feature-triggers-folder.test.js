'use strict';

// Folder trigger (slice K3): a file that settles in a watched folder starts one run with the file in `input.event`,
// `moveWhenDone` moves it to `processed/` or `failed/`, files present at enable time wait for `includeExisting`, and
// the tick scan alone does the same when native watching is off.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { childEnv, control, daemonStatus, runCli, setClock, startDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');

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

const folderTrigger = (id, folder) => ({ id, kind: 'folder', enabled: true, overlap: 'queue', mode: 'simulate', folder });

/** Every file of the folder, relative, forward slashes; `.flow-studio/` is left out. */
async function listFiles(root) {
    const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
    return entries
        .filter(entry => entry.isFile())
        .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .filter(name => !name.startsWith('.flow-studio/'))
        .sort();
}

async function setup(t, graphs, files = {}) {
    const configDir = await tempDir(t, 'flow-folder-config-');
    const workspace = await tempDir(t, 'flow-folder-ws-');
    for (const [name, value] of Object.entries(graphs)) await writeJson(path.join(workspace, `${name}.graph.json`), value);
    for (const [name, text] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(workspace, name)), { recursive: true });
        await fs.writeFile(path.join(workspace, name), text, 'utf8');
    }
    await writeDaemonSettingsFile(configDir);
    const env = childEnv(configDir);
    assert.equal((await runCli(['daemon', 'register', workspace], { cwd: workspace, env })).code, 0);
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    return { configDir, workspace, clockFile };
}

function probes(daemon) {
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });
    const pendingSize = (relativePath, size) => until(`${relativePath} pending with ${size} bytes`, async () => {
        const current = await daemonStatus(daemon);
        return current.modules.folder.pending.some(item => item.relativePath === relativePath && item.size === size) ? current : undefined;
    });
    const history = (current, triggerId) => current.triggers.find(item => item.triggerId === triggerId).history;
    /** The status once the tick at `iso` ran and each named trigger has a history entry (a check beside the tick may fire first). */
    const firedBy = (iso, triggerIds) => until(`runs of ${triggerIds.join(', ')}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso && triggerIds.every(id => history(current, id).length) ? current : undefined;
    });
    return { tickedAt, pendingSize, history, firedBy };
}

const readRecord = async (workspace, runId) => JSON.parse(await fs.readFile(path.join(workspace, '.flow-studio', 'runs', `${runId}.json`), 'utf8'));
const settled = (workspace, runId) => until(`run ${runId} settled`, async () => {
    const record = await readRecord(workspace, runId);
    return record.status === 'running' || record.status === 'waiting' ? undefined : record;
});
const exists = file => fs.stat(file).then(() => true, () => false);

test('a settled file starts one run with the file in input.event; moveWhenDone moves it; existing files wait for includeExisting', { timeout: 120_000 }, async t => {
    const { configDir, workspace, clockFile } = await setup(t, {
        main: graph('main', [
            folderTrigger('inbox', { path: 'inbox', pattern: '*.txt', moveWhenDone: true }),
            folderTrigger('existing', { path: 'existing' }),
            folderTrigger('existing-all', { path: 'existing-all', includeExisting: true })
        ]),
        failing: graph('failing', [folderTrigger('failing-in', { path: 'failing', moveWhenDone: true })], 1)
    }, {
        'inbox/.keep-dir': '',
        'failing/.keep-dir': '',
        'existing/old.txt': 'present before',
        'existing-all/old.txt': 'present before'
    });
    // The marker files are present at enable time, so they are seen, not run.
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const { tickedAt, pendingSize, history, firedBy } = probes(daemon);
    await tickedAt(T0);
    assert.equal((await daemonStatus(daemon)).modules.folder.watching, 4, 'one native watcher per enabled folder trigger');

    // A text file written in two parts, a .tmp file the pattern skips, and a file for the failing flow.
    const report = path.join(workspace, 'inbox', 'report.txt');
    await fs.writeFile(report, 'first part, ', 'utf8');
    await fs.writeFile(path.join(workspace, 'inbox', 'note.tmp'), 'scratch', 'utf8');
    await fs.writeFile(path.join(workspace, 'failing', 'bad.txt'), 'will fail', 'utf8');
    await pendingSize('report.txt', 12);
    await fs.appendFile(report, 'second part', 'utf8');
    await pendingSize('report.txt', 23);
    await pendingSize('bad.txt', 9);
    const before = await daemonStatus(daemon);
    assert.deepEqual(history(before, 'inbox'), [], 'nothing starts while the clock stands still');
    assert.equal(before.modules.folder.pending.some(item => item.relativePath === 'note.tmp'), false);

    // Three seconds past the last write by the test clock: one run per settled file.
    await setClock(clockFile, at(3));
    let current = await firedBy(at(3), ['inbox', 'failing-in', 'existing-all']);
    const ran = history(current, 'inbox');
    assert.deepEqual(ran.map(entry => [entry.decision, entry.event]), [['ran', 'report.txt, 23 bytes']]);
    const record = await settled(workspace, ran[0].runId);
    assert.equal(record.status, 'completed');
    assert.deepEqual(record.trigger, { kind: 'folder', triggerId: 'inbox', summary: 'report.txt, 23 bytes' });
    assert.equal(record.input.event.path, report);
    assert.equal(record.input.event.relativePath, 'report.txt');
    assert.equal(record.input.event.name, 'report.txt');
    assert.equal(record.input.event.size, 23);
    assert.ok(!Number.isNaN(Date.parse(record.input.event.modifiedAt)));

    const failedRun = history(current, 'failing-in');
    assert.deepEqual(failedRun.map(entry => entry.decision), ['ran']);
    assert.equal((await settled(workspace, failedRun[0].runId)).status, 'failed');

    // Present at enable time: nothing without includeExisting, one run with it.
    assert.deepEqual(history(current, 'existing'), []);
    assert.deepEqual(history(current, 'existing-all').map(entry => [entry.decision, entry.event]), [['ran', 'old.txt, 14 bytes']]);

    // The daemon moves the files once it sees the runs end.
    await until('report.txt in processed/', () => exists(path.join(workspace, 'inbox', 'processed', 'report.txt')));
    await until('bad.txt in failed/', () => exists(path.join(workspace, 'failing', 'failed', 'bad.txt')));
    assert.equal(await fs.readFile(path.join(workspace, 'inbox', 'processed', 'report.txt'), 'utf8'), 'first part, second part');

    // Later ticks start nothing more.
    await setClock(clockFile, at(10));
    current = await tickedAt(at(10));
    assert.equal(history(current, 'inbox').length, 1);
    assert.equal(history(current, 'failing-in').length, 1);
    assert.equal(history(current, 'existing-all').length, 1);
    assert.deepEqual(history(current, 'existing'), []);

    // Nothing outside the watched folders and their processed/ and failed/ subfolders changed.
    assert.deepEqual(await listFiles(workspace), [
        'existing-all/old.txt',
        'existing/old.txt',
        'failing.graph.json',
        'failing/.keep-dir',
        'failing/failed/bad.txt',
        'inbox/.keep-dir',
        'inbox/note.tmp',
        'inbox/processed/report.txt',
        'main.graph.json'
    ]);
});

test('with native watching off, the tick scan finds the file and starts one run', { timeout: 120_000 }, async t => {
    const { configDir, workspace, clockFile } = await setup(t, {
        main: graph('main', [folderTrigger('inbox', { path: 'inbox', pattern: '*.txt' })])
    }, { 'inbox/.keep-dir': '' });
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile, env: { FLOW_TEST_FOLDER_POLL_ONLY: '1' } });
    const { tickedAt, pendingSize, history, firedBy } = probes(daemon);
    const first = await tickedAt(T0);
    assert.deepEqual([first.modules.folder.watching, first.modules.folder.polling], [0, 1]);

    const report = path.join(workspace, 'inbox', 'report.txt');
    await fs.writeFile(report, 'first part, ', 'utf8');
    await fs.writeFile(path.join(workspace, 'inbox', 'note.tmp'), 'scratch', 'utf8');
    await fs.appendFile(report, 'second part', 'utf8');
    // No watcher: the file is seen by the next tick's scan.
    assert.equal((await control(configDir, 'POST', '/tick')).status, 200);
    await pendingSize('report.txt', 23);

    await setClock(clockFile, at(3));
    const current = await firedBy(at(3), ['inbox']);
    const ran = history(current, 'inbox');
    assert.deepEqual(ran.map(entry => [entry.decision, entry.event]), [['ran', 'report.txt, 23 bytes']]);
    const record = await settled(workspace, ran[0].runId);
    assert.equal(record.status, 'completed');
    assert.equal(record.input.event.path, report);
    assert.equal(record.input.event.size, 23);
    assert.ok(await exists(report), 'without moveWhenDone the file stays');

    await setClock(clockFile, at(10));
    assert.equal(history(await tickedAt(at(10)), 'inbox').length, 1, 'one run per file');
});
