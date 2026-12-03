'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');
const HOST = '127.0.0.1';
const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

/** Every 30 minutes from 06:00 to 23:00 in São Paulo (UTC-3 all year). */
const NEWS_SCHEDULE = { every: '30m', window: { from: '06:00', to: '23:00' }, tz: 'America/Sao_Paulo' };

function trigger(id, extra = {}) {
    return { id, kind: 'schedule', enabled: true, schedule: NEWS_SCHEDULE, overlap: 'skip', catchUp: 'once', mode: 'simulate', ...extra };
}

/** A graph that ends at once, or (`hold`) one that waits for an event, i.e. for a person. */
function graph(id, triggers, { hold = false } = {}) {
    const nodes = hold
        ? [
            { id: 'entry', type: 'input', label: 'Entry', next: 'hold' },
            { id: 'hold', type: 'wait', label: 'Hold', wait: { kind: 'event', eventName: 'go' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ]
        : [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }];
    return { format: FLOW_GRAPH_FORMAT, id, name: id, start: 'entry', nodes, edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers };
}

async function writeJson(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Cleanups of a test, run last-in first-out: processes stop before their folders are removed. */
const cleanups = new WeakMap();
function defer(t, task) {
    let tasks = cleanups.get(t);
    if (!tasks) {
        tasks = [];
        cleanups.set(t, tasks);
        t.after(async () => {
            for (const next of tasks.reverse()) await Promise.resolve().then(next).catch(() => undefined);
        });
    }
    tasks.push(task);
}

async function tempDir(t, prefix) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    defer(t, () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    return dir;
}

function childEnv(configDir, extra = {}) {
    return { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: configDir, ...extra };
}

async function runCli(args, { cwd, env }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

function startDaemon({ cwd, env, args = [] }) {
    const child = spawn(process.execPath, [CLI_ENTRY, 'daemon', 'run', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    return { child, output: () => output };
}

async function stopChild(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
}

async function control(configDir, method, pathname, body) {
    const info = JSON.parse(await fs.readFile(path.join(configDir, 'daemon-control.json'), 'utf8'));
    const response = await fetch(`${info.endpoint}${pathname}`, {
        method,
        headers: { 'x-flow-daemon-token': info.token, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10_000)
    });
    return { status: response.status, payload: await response.json() };
}

async function until(description, probe, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        try {
            last = await probe();
            if (last) return last;
        } catch (error) {
            last = error;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${description}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

async function readRuns(workspace) {
    const dir = path.join(workspace, '.flow-studio', 'runs');
    const names = (await fs.readdir(dir).catch(() => [])).filter(name => name.endsWith('.json'));
    const records = [];
    for (const name of names) {
        try { records.push(JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))); } catch { /* being written */ }
    }
    return records;
}

test('flow daemon under a fake clock: fires at the right times, skips while the previous run waits, runs once after a sleep; a second daemon reports the first', { timeout: 180_000 }, async t => {
    const configDir = await tempDir(t, 'flow-daemon-config-');
    const workspace = await tempDir(t, 'flow-daemon-ws-');
    const clockFile = path.join(configDir, 'clock.txt');
    const env = childEnv(configDir, { FLOW_TEST_HOOKS: '1' });
    await writeJson(path.join(workspace, 'quick.graph.json'), graph('quick', [trigger('every-30')]));
    await writeJson(path.join(workspace, 'review.graph.json'), graph('review', [trigger('review', { overlap: 'skip' })], { hold: true }));

    const registered = await runCli(['daemon', 'register', workspace], { cwd: workspace, env });
    assert.equal(registered.code, 0, registered.stderr);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(configDir, 'daemon.json'), 'utf8')).workspaces, [path.resolve(workspace)]);

    const setClock = iso => fs.writeFile(clockFile, iso, 'utf8');
    const status = async () => (await control(configDir, 'GET', '/status')).payload;
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await status();
        return current.lastTickAt === iso ? current : undefined;
    });
    const triggerOf = (current, id) => current.triggers.find(item => item.triggerId === id);
    const quickRuns = async () => (await readRuns(workspace)).filter(record => record.graph.id === 'quick');

    // 05:59:30 local: the daemon sees the triggers for the first time and runs nothing.
    await setClock('2026-12-02T08:59:30.000Z');
    const daemon = startDaemon({ cwd: workspace, env, args: ['--clock', clockFile] });
    defer(t, () => stopChild(daemon.child));
    await until('daemon control endpoint', () => fs.readFile(path.join(configDir, 'daemon-control.json'), 'utf8').then(Boolean));
    let current = await tickedAt('2026-12-02T08:59:30.000Z');
    assert.equal(current.clock, 'test');
    assert.equal(triggerOf(current, 'every-30').history.length, 0);
    assert.deepEqual(triggerOf(current, 'every-30').nextRuns.slice(0, 2), ['2026-12-02T09:00:00.000Z', '2026-12-02T09:30:00.000Z']);
    assert.equal(triggerOf(current, 'every-30').cron, '*/30 6-22 * * *');

    // A second daemon exits 0 and reports the first one's PID.
    const second = await runCli(['daemon', 'run', '--clock', clockFile], { cwd: workspace, env });
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, new RegExp(`already running \\(PID ${daemon.child.pid}\\)`));

    // 06:00 local: both triggers fire; the review run waits for a person.
    await setClock('2026-12-02T09:00:10.000Z');
    await tickedAt('2026-12-02T09:00:10.000Z');
    await until('quick run completed', async () => (await quickRuns()).some(record => record.status === 'completed'));
    await until('review run waiting', async () => (await readRuns(workspace)).some(record => record.graph.id === 'review' && record.status === 'waiting'));
    let runs = await quickRuns();
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0].trigger, { kind: 'schedule', triggerId: 'every-30', scheduledFor: '2026-12-02T09:00:00.000Z' });

    // 06:15 local: nothing is due.
    await setClock('2026-12-02T09:15:00.000Z');
    current = await tickedAt('2026-12-02T09:15:00.000Z');
    assert.equal((await quickRuns()).length, 1);
    assert.equal(triggerOf(current, 'review').history.at(-1).waited, true, 'the history shows "waited for you"');

    // 06:30 local: quick runs again; review is skipped because its previous run still waits.
    await setClock('2026-12-02T09:30:05.000Z');
    current = await tickedAt('2026-12-02T09:30:05.000Z');
    const review = triggerOf(current, 'review');
    assert.deepEqual(review.history.map(entry => entry.decision), ['ran', 'skipped']);
    assert.equal(review.history[1].reason, 'waiting');
    assert.equal(review.history[1].scheduledFor, '2026-12-02T09:30:00.000Z');
    assert.equal((await readRuns(workspace)).filter(record => record.graph.id === 'review').length, 1);
    await until('second quick run completed', async () => (await quickRuns()).filter(record => record.status === 'completed').length === 2);

    // Simulated sleep: the clock jumps to 12:10 local; catch-up "once" runs a single run for the latest missed time.
    await setClock('2026-12-02T15:10:00.000Z');
    current = await tickedAt('2026-12-02T15:10:00.000Z');
    const quick = triggerOf(current, 'every-30');
    const last = quick.history.at(-1);
    assert.equal(last.decision, 'caught-up');
    assert.equal(last.scheduledFor, '2026-12-02T15:00:00.000Z');
    assert.equal(last.missed, 11, '07:00 to 12:00 local were missed');
    await until('caught-up run completed', async () => (await quickRuns()).filter(record => record.status === 'completed').length === 3);
    runs = await quickRuns();
    assert.deepEqual(runs.map(record => record.trigger.scheduledFor).sort(), ['2026-12-02T09:00:00.000Z', '2026-12-02T09:30:00.000Z', '2026-12-02T15:00:00.000Z']);

    // Pause all: due times pass without runs; resume: the next due time runs.
    assert.equal((await control(configDir, 'POST', '/pause')).payload.paused, true);
    await setClock('2026-12-02T15:30:10.000Z');
    await tickedAt('2026-12-02T15:30:10.000Z');
    assert.equal((await quickRuns()).length, 3);
    assert.equal((await control(configDir, 'POST', '/resume')).payload.paused, false);
    await setClock('2026-12-02T16:00:05.000Z');
    await tickedAt('2026-12-02T16:00:05.000Z');
    await until('run after resume', async () => (await quickRuns()).filter(record => record.status === 'completed').length === 4);

    // Run now through the control endpoint; overlap "skip" refuses while the review run still waits.
    const ranNow = await control(configDir, 'POST', '/run-now', { workspace, graph: 'quick.graph.json', trigger: 'every-30' });
    assert.equal(ranNow.status, 200);
    assert.equal(ranNow.payload.entry.decision, 'run-now');
    const refused = await control(configDir, 'POST', '/run-now', { workspace, graph: 'review', trigger: 'review' });
    assert.equal(refused.payload.ok, false);
    assert.equal(refused.payload.entry.decision, 'skipped');

    // A graph that stops validating disables its triggers and logs why.
    await writeJson(path.join(workspace, 'quick.graph.json'), graph('quick', [trigger('every-30', { schedule: { ...NEWS_SCHEDULE, tz: 'Nowhere/City' } })]));
    await setClock('2026-12-02T16:30:05.000Z');
    current = await tickedAt('2026-12-02T16:30:05.000Z');
    assert.match(triggerOf(current, 'every-30').invalid, /Nowhere\/City/);
    assert.equal((await quickRuns()).length, 5);

    const log = await runCli(['daemon', 'log', '--count', '200'], { cwd: workspace, env });
    assert.equal(log.code, 0, log.stderr);
    for (const decision of ['start', 'ran', 'skipped', 'resumed', 'caught-up', 'paused', 'run-now', 'invalid']) {
        assert.match(log.stdout, new RegExp(` ${decision} `), `log has ${decision}`);
    }

    const listed = await runCli(['schedule', 'list', '--json'], { cwd: workspace, env });
    assert.equal(listed.code, 0, listed.stderr);
    const listing = JSON.parse(listed.stdout);
    assert.equal(listing.daemon.running, true);
    assert.deepEqual(listing.triggers.map(item => item.triggerId).sort(), ['every-30', 'review']);

    await control(configDir, 'POST', '/stop');
    const [code] = await once(daemon.child, 'exit');
    assert.equal(code, 0, daemon.output());
    await assert.rejects(fs.access(path.join(configDir, 'daemon.lock')), 'the lock is released on stop');
});

test('flow daemon run refuses --clock without FLOW_TEST_HOOKS=1', async t => {
    const configDir = await tempDir(t, 'flow-daemon-clock-');
    const result = await runCli(['daemon', 'run', '--clock', path.join(configDir, 'clock.txt')], { cwd: configDir, env: childEnv(configDir, { FLOW_TEST_HOOKS: '' }) });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /FLOW_TEST_HOOKS=1/);
    await assert.rejects(fs.access(path.join(configDir, 'daemon.lock')));
});

test('flow schedule next, enable and disable; register and forget', async t => {
    const configDir = await tempDir(t, 'flow-schedule-config-');
    const workspace = await tempDir(t, 'flow-schedule-ws-');
    const env = childEnv(configDir);
    const file = path.join(workspace, 'news.graph.json');
    await writeJson(file, graph('news', [trigger('news', { enabled: false })]));

    const next = await runCli(['schedule', 'next', 'news.graph.json', 'news', '--count', '5', '--json'], { cwd: workspace, env });
    assert.equal(next.code, 0, next.stderr);
    const parsed = JSON.parse(next.stdout);
    assert.equal(parsed.cron, '*/30 6-22 * * *');
    assert.equal(parsed.next.length, 5);
    for (const time of parsed.next) assert.match(time, /T\d{2}:(00|30):00\.000Z$/);
    const text = await runCli(['schedule', 'next', 'news', 'news', '--count', '2'], { cwd: workspace, env });
    assert.match(text.stdout, /Cron: \*\/30 6-22 \* \* \* \(America\/Sao_Paulo\)/);

    const enabled = await runCli(['schedule', 'enable', 'news', 'news'], { cwd: workspace, env });
    assert.equal(enabled.code, 0, enabled.stderr);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).triggers[0].enabled, true);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(configDir, 'daemon.json'), 'utf8')).workspaces, [path.resolve(workspace)]);
    const disabled = await runCli(['schedule', 'disable', 'news.graph.json', 'news'], { cwd: workspace, env });
    assert.equal(disabled.code, 0, disabled.stderr);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).triggers[0].enabled, false);
    const missing = await runCli(['schedule', 'enable', 'news', 'nope'], { cwd: workspace, env });
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /no trigger "nope"/);

    const status = await runCli(['daemon', 'status', '--json'], { cwd: workspace, env });
    assert.equal(status.code, 0, status.stderr);
    assert.equal(JSON.parse(status.stdout).running, false);
    const forgot = await runCli(['daemon', 'forget', workspace], { cwd: workspace, env });
    assert.match(forgot.stdout, /no longer schedules/);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(configDir, 'daemon.json'), 'utf8')).workspaces, []);
});

test('flow serve registers a workspace with schedules and answers the schedule routes', { timeout: 120_000 }, async t => {
    const configDir = await tempDir(t, 'flow-schedule-serve-config-');
    const workspace = await tempDir(t, 'flow-schedule-serve-ws-');
    const graphPath = path.join(workspace, 'flow.graph.json');
    await writeJson(graphPath, graph('main', [trigger('daily', { schedule: { every: '1d', window: { from: '07:00', to: '08:00' }, tz: 'UTC' } })]));
    const port = await reservePort();
    const token = `schedule-${process.pid}-${Date.now()}`;
    const child = spawn(process.execPath, [CLI_ENTRY, 'serve', graphPath, '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate'], {
        cwd: workspace, env: childEnv(configDir), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    defer(t, () => stopChild(child));
    const call = (pathname, options = {}) => fetch(`http://${HOST}:${port}${pathname}`, {
        method: options.method || 'GET',
        headers: { 'x-flow-studio-token': token, ...(options.json ? { 'content-type': 'application/json' } : {}) },
        body: options.json ? JSON.stringify(options.json) : undefined,
        signal: AbortSignal.timeout(10_000)
    });
    await until('server ready', async () => (await call('/api/health')).status === 200);

    // Features start right after the server listens: serve registers a workspace that has schedules.
    const body = await until('workspace registered', async () => {
        const response = await call('/api/schedule');
        assert.equal(response.status, 200);
        const payload = await response.json();
        return payload.registered ? payload : undefined;
    });
    assert.equal(body.daemon.running, false);
    assert.equal(body.triggers.length, 1);
    assert.equal(body.triggers[0].cron, '0 7 * * *');
    assert.equal(body.triggers[0].nextRuns.length, 3);
    for (const time of body.triggers[0].nextRuns) assert.match(time, /T07:00:00\.000Z$/);

    const paused = await call('/api/schedule/pause', { method: 'POST', json: {} });
    assert.deepEqual(await paused.json(), { ok: true, paused: true, running: false });
    assert.equal(JSON.parse(await fs.readFile(path.join(configDir, 'schedule-state.json'), 'utf8')).paused, true);
    assert.equal((await (await call('/api/schedule/resume', { method: 'POST', json: {} })).json()).paused, false);
    const runNow = await call('/api/schedule/run-now', { method: 'POST', json: { graph: 'flow.graph.json', trigger: 'daily' } });
    assert.equal(runNow.status, 503);
});

test('flow daemon install --autostart writes the Run value and starts the daemon; uninstall removes it and stops the daemon', { skip: process.platform !== 'win32', timeout: 120_000 }, async t => {
    const configDir = await tempDir(t, 'flow-daemon-autostart-');
    const valueName = `FlowDaemonTest${process.pid}`;
    const env = childEnv(configDir, { FLOW_DAEMON_RUN_VALUE: valueName });
    const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    const query = () => spawnSync('reg.exe', ['query', runKey, '/v', valueName], { encoding: 'utf8', windowsHide: true });
    defer(t, async () => {
        spawnSync('reg.exe', ['delete', runKey, '/v', valueName, '/f'], { windowsHide: true });
        try { await control(configDir, 'POST', '/stop'); } catch { /* already stopped */ }
    });

    const installed = await runCli(['daemon', 'install', '--autostart'], { cwd: configDir, env });
    assert.equal(installed.code, 0, installed.stderr);
    const value = query();
    assert.equal(value.status, 0, value.stderr);
    assert.match(value.stdout, /REG_SZ/);
    assert.match(value.stdout, /-WindowStyle Hidden/);
    assert.match(value.stdout, /'daemon' 'run' '--logon'"\s*$/m, 'the autostart daemon says it starts because of a logon');
    assert.ok(value.stdout.includes(configDir), 'the Run value keeps the custom config directory');
    const running = await control(configDir, 'GET', '/status');
    assert.equal(running.payload.running, true);

    const status = await runCli(['daemon', 'status'], { cwd: configDir, env });
    assert.match(status.stdout, /is running/);
    assert.match(status.stdout, new RegExp(`Starts with Windows \\(Run value "${valueName}"\\)`));

    const uninstalled = await runCli(['daemon', 'uninstall'], { cwd: configDir, env });
    assert.equal(uninstalled.code, 0, uninstalled.stderr);
    assert.match(uninstalled.stdout, /Flow daemon stopped/);
    assert.notEqual(query().status, 0, 'the Run value is gone');
    await assert.rejects(fs.access(path.join(configDir, 'daemon-control.json')));
});

async function reservePort() {
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, HOST, resolve); });
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}
