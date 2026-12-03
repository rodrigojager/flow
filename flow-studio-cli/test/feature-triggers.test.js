'use strict';

// Trigger kinds (slice K0): `flow triggers add|enable|disable|remove|list|test` on a graph with one trigger of each
// kind, Test runs with the kind's sample event and origin, and the daemon running every kind's module.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
    PACKAGE_ROOT,
    childEnv,
    control,
    daemonStatus,
    runCli,
    setClock,
    startDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile,
    writeJson
} = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT, FLOW_STUDIO_TRIGGER_KINDS, withLocale } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));
const { sampleEvent } = require('../lib/features/triggers/samples');
const { workspaceId } = require('../lib/features/triggers/address');

const base = { enabled: true, overlap: 'queue', mode: 'simulate' };

/** One trigger of each kind. */
const TRIGGERS = {
    schedule: { id: 'schedule-1', kind: 'schedule', ...base, overlap: 'skip', schedule: { every: '30m', tz: 'UTC' }, catchUp: 'once' },
    webhook: { id: 'webhook-1', kind: 'webhook', ...base, webhook: { secret: 'HOOK_SECRET', check: 'token' } },
    folder: { id: 'folder-1', kind: 'folder', ...base, folder: { path: 'inbox' } },
    run: { id: 'run-1', kind: 'run', ...base, run: { graph: 'other' } },
    email: { id: 'email-1', kind: 'email', ...base, email: { host: 'imap.example.com', port: 993, secure: true, user: 'me', passwordSecret: 'MAIL_PASSWORD' } },
    git: { id: 'git-1', kind: 'git', ...base, git: { repository: '.', branch: 'main' } },
    logon: { id: 'logon-1', kind: 'logon', ...base },
    telegram: { id: 'telegram-1', kind: 'telegram', ...base, telegram: { command: 'report' } }
};

function graph(id, triggers = []) {
    return {
        format: FLOW_GRAPH_FORMAT, id, name: id, start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers
    };
}

const readGraph = async file => JSON.parse(await fs.readFile(file, 'utf8'));

async function workspaceWithGraph(t) {
    const configDir = await tempDir(t, 'flow-triggers-config-');
    const workspace = await tempDir(t, 'flow-triggers-ws-');
    const file = path.join(workspace, 'main.graph.json');
    await writeJson(file, graph('main'));
    return { configDir, workspace, file, env: childEnv(configDir) };
}

test('flow triggers add, list, enable, disable and remove one trigger of each kind; an invalid trigger fails', { timeout: 120_000 }, async t => {
    const { configDir, workspace, file, env } = await workspaceWithGraph(t);
    const cli = args => runCli(args, { cwd: workspace, env });

    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const added = await cli(['triggers', 'add', 'main.graph.json', '--trigger', JSON.stringify(TRIGGERS[kind]), '--json']);
        assert.equal(added.code, 0, `${kind}: ${added.stderr}`);
        assert.deepEqual(JSON.parse(added.stdout).trigger, TRIGGERS[kind]);
    }
    assert.deepEqual((await readGraph(file)).triggers, FLOW_STUDIO_TRIGGER_KINDS.map(kind => TRIGGERS[kind]));
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(configDir, 'daemon.json'), 'utf8')).workspaces, [path.resolve(workspace)], 'add registers the workspace');

    // A trigger missing a field, an unknown kind and a duplicate id are refused, and the graph is unchanged.
    const before = await fs.readFile(file, 'utf8');
    const { secret: _secret, ...webhookWithoutSecret } = TRIGGERS.webhook.webhook;
    for (const invalid of [{ ...TRIGGERS.webhook, id: 'hook-2', webhook: webhookWithoutSecret }, { ...TRIGGERS.logon, id: 'odd', kind: 'pigeon' }, TRIGGERS.logon]) {
        const refused = await cli(['triggers', 'add', 'main', '--trigger', JSON.stringify(invalid), '--json']);
        assert.notEqual(refused.code, 0, `refused ${JSON.stringify(invalid)}`);
        assert.match(refused.stderr, /not valid/);
    }
    assert.equal(await fs.readFile(file, 'utf8'), before);

    const listed = await cli(['triggers', 'list', '--json']);
    assert.equal(listed.code, 0, listed.stderr);
    const listing = JSON.parse(listed.stdout).triggers;
    assert.deepEqual(listing.map(item => [item.triggerId, item.kind]), FLOW_STUDIO_TRIGGER_KINDS.map(kind => [TRIGGERS[kind].id, kind]));
    const webhook = listing.find(item => item.kind === 'webhook');
    assert.equal(webhook.address.path, `/hooks/${workspaceId(workspace)}/main/webhook-1`);
    assert.equal(webhook.address.localUrl, `http://127.0.0.1:4785${webhook.address.path}`, 'the default port when no daemon reports one');
    assert.match(webhook.address.path, /^\/hooks\/[0-9a-f]{12}\//);
    const schedule = listing.find(item => item.kind === 'schedule');
    assert.equal(schedule.cron, '*/30 * * * *');
    assert.equal(schedule.nextRuns.length, 3);
    for (const item of listing.filter(entry => entry.kind !== 'schedule')) {
        assert.deepEqual([item.cron, item.tz, item.nextRuns, item.catchUp, item.queuedEvents], [null, '', [], null, 0], item.kind);
    }

    // `flow schedule list` keeps to schedules.
    const schedules = JSON.parse((await cli(['schedule', 'list', '--json'])).stdout).triggers;
    assert.deepEqual(schedules.map(item => item.triggerId), ['schedule-1']);

    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const id = TRIGGERS[kind].id;
        const disabled = await cli(['triggers', 'disable', 'main', id, '--json']);
        assert.equal(disabled.code, 0, disabled.stderr);
        assert.deepEqual(JSON.parse(disabled.stdout), { ok: true, graph: 'main', trigger: id, enabled: false });
        assert.equal((await readGraph(file)).triggers.find(item => item.id === id).enabled, false);
        const enabled = await cli(['triggers', 'enable', 'main.graph.json', id, '--json']);
        assert.equal(enabled.code, 0, enabled.stderr);
        assert.equal((await readGraph(file)).triggers.find(item => item.id === id).enabled, true);
    }
    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const removed = await cli(['triggers', 'remove', 'main', TRIGGERS[kind].id, '--json']);
        assert.equal(removed.code, 0, removed.stderr);
        assert.equal(JSON.parse(removed.stdout).removed, true);
    }
    assert.deepEqual((await readGraph(file)).triggers, []);
    assert.notEqual((await cli(['triggers', 'remove', 'main', 'missing'])).code, 0, 'an unknown trigger fails');
    assert.notEqual((await cli(['triggers', 'bogus'])).code, 0, 'an unknown action fails');
});

test('flow triggers test starts a run with the sample event of each kind, and flow runs shows the kind and the trigger', { timeout: 180_000 }, async t => {
    const { workspace, file, env } = await workspaceWithGraph(t);
    const triggers = FLOW_STUDIO_TRIGGER_KINDS.map(kind => TRIGGERS[kind]);
    await writeJson(file, graph('main', triggers));
    const cli = args => runCli(args, { cwd: workspace, env });

    const started = {};
    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const tested = await cli(['triggers', 'test', 'main', TRIGGERS[kind].id, '--json']);
        assert.equal(tested.code, 0, `${kind}: ${tested.stderr}`);
        const answer = JSON.parse(tested.stdout);
        assert.equal(answer.status, 'completed', kind);
        started[kind] = answer.runId;
    }
    const runsDir = path.join(workspace, '.flow-studio', 'runs');
    const savedGraph = await readGraph(file);
    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const record = JSON.parse(await fs.readFile(path.join(runsDir, `${started[kind]}.json`), 'utf8'));
        // The CLI runs with FLOW_LOCALE=en (helpers/daemon.js), so the summary is the English one.
        const sample = withLocale('en', () => sampleEvent(TRIGGERS[kind], savedGraph));
        assert.deepEqual(record.input.event, sample.payload, `${kind}: input.event is the sample`);
        assert.deepEqual(record.trigger, { kind, triggerId: TRIGGERS[kind].id, summary: sample.summary, test: true });
    }

    const runs = await cli(['runs', '--json', '--limit', '50']);
    assert.equal(runs.code, 0, runs.stderr);
    const rows = JSON.parse(runs.stdout).runs;
    for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
        const row = rows.find(item => item.runId === started[kind]);
        assert.equal(row.origin.kind, kind);
        assert.equal(row.origin.name, TRIGGERS[kind].id);
        assert.equal(row.origin.test, true);
        assert.ok(row.origin.event);
    }

    // A given event replaces the sample.
    const custom = await cli(['triggers', 'test', 'main', 'webhook-1', '--event', JSON.stringify({ order: 42 }), '--json']);
    assert.equal(custom.code, 0, custom.stderr);
    const customRecord = JSON.parse(await fs.readFile(path.join(runsDir, `${JSON.parse(custom.stdout).runId}.json`), 'utf8'));
    assert.deepEqual(customRecord.input.event, { order: 42 });

    // A trigger that does not validate is not tested.
    await writeJson(file, graph('main', [{ ...TRIGGERS.run, run: { graph: 'main' } }]));
    const refused = await cli(['triggers', 'test', 'main', 'run-1', '--json']);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /cannot start its own flow/);
});

test('the daemon fires a schedule through the schedule source and reports one module per kind and the tunnel', { timeout: 120_000 }, async t => {
    const { configDir, workspace, file, env } = await workspaceWithGraph(t);
    const triggers = FLOW_STUDIO_TRIGGER_KINDS.map(kind => TRIGGERS[kind]);
    await writeJson(file, graph('main', triggers));
    await writeDaemonSettingsFile(configDir);
    assert.equal((await runCli(['daemon', 'register', workspace], { cwd: workspace, env })).code, 0);

    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, '2026-12-02T08:59:30.000Z');
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    });
    let current = await tickedAt('2026-12-02T08:59:30.000Z');
    assert.deepEqual(Object.keys(current.modules).sort(), [...FLOW_STUDIO_TRIGGER_KINDS, 'tunnel'].sort());
    assert.equal(current.modules.schedule.state, 'on');
    assert.deepEqual(current.triggers.map(item => item.kind), [...FLOW_STUDIO_TRIGGER_KINDS]);

    await setClock(clockFile, '2026-12-02T09:00:10.000Z');
    current = await tickedAt('2026-12-02T09:00:10.000Z');
    const schedule = current.triggers.find(item => item.triggerId === 'schedule-1');
    assert.equal(schedule.history.at(-1).decision, 'ran');
    assert.equal(schedule.history.at(-1).scheduledFor, '2026-12-02T09:00:00.000Z');
    const runId = schedule.history.at(-1).runId;
    const record = await until('scheduled run completed', async () => {
        const saved = JSON.parse(await fs.readFile(path.join(workspace, '.flow-studio', 'runs', `${runId}.json`), 'utf8'));
        return saved.status === 'completed' ? saved : undefined;
    });
    assert.deepEqual(record.trigger, { kind: 'schedule', triggerId: 'schedule-1', scheduledFor: '2026-12-02T09:00:00.000Z' });
    assert.deepEqual(record.input.event, { scheduledFor: '2026-12-02T09:00:00.000Z' });
    // No event kind fires here (none has an event; e-mail and git may record an error for their missing mailbox or
    // repository); run-now is for schedules only.
    for (const item of current.triggers.filter(entry => entry.kind !== 'schedule')) assert.deepEqual(item.history.filter(entry => entry.decision !== 'error'), [], item.kind);
    const refusedRunNow = await control(configDir, 'POST', '/run-now', { workspace, graph: 'main', trigger: 'webhook-1' });
    assert.equal(refusedRunNow.status, 409);
    assert.match(refusedRunNow.payload.error, /use Test/);

    const status = await runCli(['daemon', 'status', '--json'], { cwd: workspace, env });
    assert.equal(status.code, 0, status.stderr);
    assert.ok(JSON.parse(status.stdout).modules.tunnel);

    const settings = await runCli(['daemon', 'settings', '--json'], { cwd: workspace, env });
    assert.equal(JSON.parse(settings.stdout).webhookPort, 0);
    const changed = await runCli(['daemon', 'settings', '--webhook-port', '4999', '--json'], { cwd: workspace, env });
    assert.equal(changed.code, 0, changed.stderr);
    assert.equal(JSON.parse(await fs.readFile(path.join(configDir, 'daemon-settings.json'), 'utf8')).webhookPort, 4999);
    assert.notEqual((await runCli(['daemon', 'settings', '--webhook-port', '70000'], { cwd: workspace, env })).code, 0);
});
