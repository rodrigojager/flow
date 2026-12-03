'use strict';

// Git trigger (slice K6): the daemon asks the machine's `git` for the head of the watched branch on each tick. At first
// sight the head is the start; a commit on the branch starts one run with the old head, the new head and the commit;
// a commit on another branch starts nothing; a missing branch is one `error` entry, not one per tick.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { childEnv, daemonStatus, runCli, setClock, startDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

const T0 = '2026-12-02T09:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();

const GIT_ENV = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Ada Tester', GIT_AUTHOR_EMAIL: 'ada@example.com',
    GIT_COMMITTER_NAME: 'Ada Tester', GIT_COMMITTER_EMAIL: 'ada@example.com',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(__dirname, 'does-not-exist.gitconfig')
};
const git = (repository, ...args) => execFileSync('git', ['-C', repository, ...args], { env: GIT_ENV, encoding: 'utf8', windowsHide: true }).trim();

async function commit(repository, file, subject) {
    await fs.writeFile(path.join(repository, file), `${subject}\n`, 'utf8');
    git(repository, 'add', file);
    git(repository, 'commit', '-q', '-m', subject);
    return git(repository, 'rev-parse', 'HEAD');
}

function graph(triggers) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'on-push', name: 'On push', start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers
    };
}

const base = { enabled: true, overlap: 'queue', mode: 'simulate' };

test('a commit on the watched branch starts one run with the old head, new head and the commit; another branch starts nothing', { timeout: 180_000 }, async t => {
    const configDir = await tempDir(t, 'flow-git-config-');
    const workspace = await tempDir(t, 'flow-git-ws-');
    const repository = path.join(workspace, 'repo');
    await fs.mkdir(repository);
    git(repository, 'init', '-q', '-b', 'main');
    const first = await commit(repository, 'a.txt', 'first');

    await writeJson(path.join(workspace, 'flow.graph.json'), graph([
        { id: 'main-push', kind: 'git', ...base, git: { repository: 'repo', branch: 'main' } },
        { id: 'gone', kind: 'git', ...base, git: { repository: repository, branch: 'no-such-branch' } }
    ]));
    await writeDaemonSettingsFile(configDir);
    const env = childEnv(configDir);
    assert.equal((await runCli(['daemon', 'register', workspace], { cwd: workspace, env })).code, 0);

    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const history = (current, triggerId) => current.triggers.find(item => item.triggerId === triggerId).history;
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });

    // First sight: the head is the start and nothing runs; the missing branch is one error entry.
    let current = await tickedAt(T0);
    assert.deepEqual(history(current, 'main-push'), []);
    const errors = history(current, 'gone');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].decision, 'error');
    assert.match(errors[0].reason, /no-such-branch/);

    // One commit on main starts one run.
    const second = await commit(repository, 'b.txt', 'second: add b');
    await setClock(clockFile, at(30));
    current = await until('the git run', async () => {
        const status = await daemonStatus(daemon);
        return status.lastTickAt === at(30) && history(status, 'main-push').length ? status : undefined;
    });
    const ran = history(current, 'main-push');
    assert.deepEqual(ran.map(entry => [entry.decision, entry.event]), [['ran', 'main: 1 new commits']]);
    const record = await until('the run record', async () => {
        const value = JSON.parse(await fs.readFile(path.join(workspace, '.flow-studio', 'runs', `${ran[0].runId}.json`), 'utf8'));
        return value.status === 'running' ? undefined : value;
    });
    assert.equal(record.status, 'completed');
    assert.deepEqual(record.trigger, { kind: 'git', triggerId: 'main-push', summary: 'main: 1 new commits' });
    const event = record.input.event;
    assert.equal(event.repository, repository);
    assert.equal(event.branch, 'main');
    assert.equal(event.oldHead, first);
    assert.equal(event.newHead, second);
    assert.deepEqual(event.commits, [{ hash: second, author: 'Ada Tester', date: git(repository, 'log', '-1', '--format=%aI', second), subject: 'second: add b' }]);

    // A commit on another branch starts nothing, and the missing branch is not recorded again.
    git(repository, 'checkout', '-q', '-b', 'feature');
    await commit(repository, 'c.txt', 'on feature');
    await setClock(clockFile, at(60));
    current = await tickedAt(at(60));
    await setClock(clockFile, at(90));
    current = await tickedAt(at(90));
    assert.equal(history(current, 'main-push').length, 1);
    assert.equal(history(current, 'gone').length, 1);
});
