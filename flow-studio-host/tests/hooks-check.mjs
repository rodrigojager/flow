// Host check (P1): drives the built host template through its test hooks with fake packaged apps and a stub
// runtime (tests/stub-runtime.cjs, run with this Node). Everything happens under a temporary LOCALAPPDATA and
// APPDATA; the registry entries use test app names and are removed by the uninstall (and again at the end).
//
//   node flow-studio-host/tests/hooks-check.mjs      (after cargo build --release of flow-studio-host/src-tauri)
//
// 1. Embedded installer app: install mode writes the Run value, notification identity, context menu, uninstall
//    entry and shortcuts; the hooks list the tray, pause toggles, Run now runs, notifications with actions are
//    recorded, a notification action opens the dialog window; uninstall removes every registration.
// 2. Two shared-mode apps: the runtime is installed once, both apps share one daemon PID, each app's
//    notifications reach its own host through hosts.json, pause disables only that app's triggers, the server
//    starts with a window and stops when idle, and the runtime version goes away only with the second uninstall.
// 3. Portable app: `--self-test` runs the flow simulated and answers its dialog.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './fake-package.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const template = process.env.FLOW_HOST_TEMPLATE || path.join(here, '..', 'src-tauri', 'target', 'release', 'flow-host.exe');
const stub = readFileSync(path.join(here, 'stub-runtime.cjs'));
const suffix = randomBytes(3).toString('hex');
const root = path.join(tmpdir(), `flow-host-check-${suffix}`);
const local = path.join(root, 'local');
const roaming = path.join(root, 'roaming');
const stubLog = path.join(root, 'stub.log');
const CONTEXT_EXT = '.flowhostcheck';
const started = [];
const appIds = [];

const env = {
    ...process.env,
    LOCALAPPDATA: local,
    APPDATA: roaming,
    FLOW_HOST_DESKTOP_DIR: path.join(root, 'desktop'),
    FLOW_HOST_TEST_HOOKS: '1',
    FLOW_HOST_TEST_RUNTIME_LAUNCHER: process.execPath,
    FLOW_HOST_TOAST: '0',
    FLOW_HOST_STATUS_INTERVAL_MS: '400',
    FLOW_HOST_SERVE_IDLE_MS: '1000',
    FLOW_LOCALE: 'en',
    FLOW_STUB_LOG: stubLog
};
delete env.FLOW_HOST_ENDPOINT;
delete env.FLOW_HOST_TOKEN;
delete env.FLOW_CONFIG_DIR;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const checkStart = Date.now();
const step = text => process.stdout.write(`- [${((Date.now() - checkStart) / 1000).toFixed(1)} s] ${text}\n`);
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

async function waitFor(what, probe, timeout = 20000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
        try {
            last = await probe();
            if (last) return last;
        } catch (error) {
            last = error;
        }
        await sleep(150);
    }
    throw new Error(`timed out waiting for ${what}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

function regQuery(key, value) {
    const args = ['query', key, ...(value === undefined ? [] : value === '' ? ['/ve'] : ['/v', value])];
    const result = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
    return result.status === 0 ? result.stdout : undefined;
}

function regDelete(key) {
    spawnSync('reg.exe', ['delete', key, '/f'], { windowsHide: true });
}

const names = id => ({
    run: ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', `FlowApp.${id}`],
    aumid: `HKCU\\Software\\Classes\\AppUserModelId\\Flow.App.${id}`,
    uninstall: `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FlowApp.${id}`,
    menu: `HKCU\\Software\\Classes\\SystemFileAssociations\\${CONTEXT_EXT}\\shell\\FlowApp.${id}`
});

function graph(id, { dialog = false } = {}) {
    return JSON.stringify({
        id, name: id, version: '1.0.0',
        triggers: dialog ? [] : [{ id: 'hourly', schedule: { every: '1h', tz: 'UTC' } }],
        nodes: [{ id: 'start', type: 'entry' }, ...(dialog ? [{ id: 'ask', type: 'dialog' }] : []), { id: 'end', type: 'end' }]
    }, null, 2);
}

function makeApp({ key, mode, output, options = {}, dialog = false, secrets = [] }) {
    const id = `flow-host-check-${key}-${suffix}`;
    const name = `Flow Host Check ${key.toUpperCase()} ${suffix}`;
    appIds.push(id);
    const exe = buildApp({
        template, out: path.join(root, 'dist', `${id}.exe`), app: { id, name }, mode, output, entry: 'flow.cjs', graph: 'flow.graph.json', options, secrets,
        files: [{ path: 'runtime/flow.cjs', data: stub, gzip: true }, { path: 'workspace/flow.graph.json', data: graph(id, { dialog }) }]
    });
    const installDir = path.join(local, 'Programs', name);
    return { id, name, exe, installDir, installed: path.join(installDir, `${name}.exe`), appDir: path.join(local, 'Flow Apps', id) };
}

/** Runs a command-line mode. Output goes to a file: a pipe would be inherited by the detached shared daemon. */
function runCli(exe, args, extraEnv = {}) {
    const out = path.join(root, 'cli.out');
    const fd = openSync(out, 'w');
    let result;
    try {
        result = spawnSync(exe, args, { env: { ...env, ...extraEnv }, stdio: ['ignore', fd, fd], windowsHide: true, timeout: 120000 });
    } finally {
        closeSync(fd);
    }
    const output = readFileSync(out, 'utf8');
    if (result.status !== 0) throw new Error(`${path.basename(exe)} ${args.join(' ')} exited ${result.status}: ${output}`);
    return { status: result.status, output };
}

async function startHost(app) {
    const hooksFile = path.join(root, `hooks-${app.id}.json`);
    rmSync(hooksFile, { force: true });
    const child = spawn(app.installed, [], { env: { ...env, FLOW_HOST_TEST_HOOKS_FILE: hooksFile }, stdio: 'ignore', windowsHide: true });
    started.push(child);
    const { port } = await waitFor(`hooks of ${app.name}`, () => existsSync(hooksFile) && readJson(hooksFile));
    const base = `http://127.0.0.1:${port}`;
    const hook = async (method, route, body) => {
        const res = await fetch(`${base}${route}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
        const json = await res.json();
        if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${JSON.stringify(json)}`);
        return json;
    };
    const exited = new Promise(resolve => child.once('exit', resolve));
    return { child, exited, get: route => hook('GET', route), post: (route, body = {}) => hook('POST', route, body) };
}

async function daemonCall(configDir, route, body) {
    const info = readJson(path.join(configDir, 'daemon-control.json'));
    const res = await fetch(`${info.endpoint}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-flow-daemon-token': info.token }, body: JSON.stringify(body) });
    return res.json();
}

function pidAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The wizard opens by itself while a declared secret is missing; its page posts the key through the bridge. */
async function firstRunWizard(host, app, state, configDir) {
    const { endpoint, token } = state.bridge;
    const setup = await waitFor('setup window', async () => (await host.get('/windows')).find(w => w.label === 'setup' && w.url.includes('/ui/setup.html')));
    assert.ok(setup.url.startsWith(endpoint));
    const bridge = (route, init = {}) => fetch(`${endpoint}${route}`, init);
    assert.equal((await bridge('/notify', { method: 'POST', body: '{}' })).status, 401, 'the bridge needs the host token');
    assert.equal((await bridge('/notify', { method: 'POST', body: '{}', headers: { 'x-flow-host-token': token, origin: 'http://evil.example' } })).status, 403, 'other origins are refused');
    assert.equal((await bridge('/api/secrets/OTHER', { method: 'POST', body: '{"value":"x"}', headers: { 'x-flow-host-token': token } })).status, 404, 'only declared secrets');
    const before = await (await bridge('/ui/setup-data', { headers: { 'x-flow-host-token': token } })).json();
    assert.deepEqual(before.secrets, [{ name: 'CHECK_API_KEY', label: 'Check API key', present: false }]);

    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        await page.goto(`${endpoint}/ui/setup.html?token=${token}`);
        await page.getByRole('heading', { name: `Set up ${app.name}` }).waitFor();
        await page.getByLabel('Check API key').fill('fake-check-value-123');
        await page.getByRole('button', { name: 'Save and continue' }).click();
        await waitFor('secret stored', async () => (await (await bridge('/ui/setup-data', { headers: { 'x-flow-host-token': token } })).json()).secrets[0].present);
        await waitFor('setup done', async () => (await host.get('/state')).prefs.setupDone);
    } finally {
        await browser.close();
    }
    await waitFor('setup window closed', async () => !(await host.get('/windows')).some(w => w.label === 'setup'));
    const events = readFileSync(stubLog, 'utf8');
    assert.ok(events.includes('"event":"secret-set"') && events.includes('CHECK_API_KEY'));
    for (const file of [stubLog, path.join(app.appDir, 'host.log'), path.join(configDir, 'stub-secrets.json')]) {
        assert.ok(!readFileSync(file, 'utf8').includes('fake-check-value-123'), `${path.basename(file)} holds no secret value`);
    }
}

async function embeddedInstaller() {
    step('embedded installer: install mode');
    const app = makeApp({ key: 'a', mode: 'embedded', output: 'installer', options: { autostart: true, contextMenu: [CONTEXT_EXT], desktopShortcut: true }, secrets: [{ name: 'CHECK_API_KEY', label: 'Check API key' }] });
    const n = names(app.id);
    runCli(app.exe, ['--install', '--no-launch']);
    assert.ok(existsSync(app.installed), 'installed copy exists');
    assert.match(regQuery(...n.run) || '', /--autostart/, 'Run value written');
    assert.ok(regQuery(n.aumid, 'DisplayName'), 'notification identity written');
    assert.match(regQuery(n.uninstall, 'UninstallString') || '', /--uninstall/, 'uninstall entry written');
    assert.match(regQuery(`${n.menu}\\command`, '') || '', /--send "%1"/, 'context menu written');
    assert.ok(existsSync(path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${app.name}.lnk`)), 'Start menu shortcut');
    assert.ok(existsSync(path.join(root, 'desktop', `${app.name}.lnk`)), 'desktop shortcut');

    step('embedded installer: tray menu through the hooks');
    const host = await startHost(app);
    const configDir = path.join(app.appDir, 'config');
    await waitFor('the app daemon', () => existsSync(path.join(configDir, 'daemon-control.json')));
    const state = await waitFor('daemon status', async () => {
        const s = await host.get('/state');
        return s.status?.daemon?.running && s.status?.hasSchedule && s;
    });
    assert.equal(state.installed, true);
    assert.equal(state.serve.process.running, true, 'embedded mode starts flow serve');
    const tray = await host.get('/tray');
    const items = Object.fromEntries(tray.filter(i => i.id).map(i => [i.id, i]));
    assert.deepEqual(Object.keys(items), ['header', 'run-now', 'pause', 'open-panel', 'notifications', 'last-run', 'autostart', 'quit']);
    assert.equal(items['run-now'].text, 'Run now');
    assert.equal(items.pause.text, 'Pause schedule');
    assert.equal(items['open-panel'].text, 'Open panel to edit');
    assert.equal(items.notifications.text, 'Notifications');
    assert.equal(items.notifications.checked, true);
    assert.equal(items.autostart.checked, true);
    assert.equal(items.quit.text, 'Quit');
    assert.match(items.header.text, /Schedule active, next/);

    step('embedded installer: bridge and first-run secrets wizard');
    await firstRunWizard(host, app, state, configDir);

    step('embedded installer: pause toggles, run now');
    await host.post('/tray/pause');
    let after = await host.get('/tray');
    assert.equal(after.find(i => i.id === 'pause').text, 'Resume schedule');
    assert.match(after.find(i => i.id === 'header').text, /Schedule paused/);
    assert.equal((await host.get('/state')).status.daemon.paused, true, 'the daemon is paused');
    await host.post('/tray/pause');
    after = await host.get('/tray');
    assert.equal(after.find(i => i.id === 'pause').text, 'Pause schedule');
    const ran = await host.post('/tray/run-now');
    assert.equal(ran.result.via, 'daemon');
    assert.ok(ran.result.runId);
    await waitFor('last run in the tray', async () => /Last run: completed/.test((await host.get('/tray')).find(i => i.id === 'last-run').text));

    step('embedded installer: notifications with actions');
    const sent = await daemonCall(configDir, '/test-notify', { workspace: state.workspace, title: 'Report ready', body: '3 new items', actions: [{ id: 'open', label: 'Open report' }] });
    assert.equal(sent.ok, true);
    assert.equal(sent.via, 'environment', 'embedded runtime finds its host through FLOW_HOST_ENDPOINT');
    await daemonCall(configDir, '/test-dialog', { workspace: state.workspace, runId: 'run-abc123', title: 'Approve the post?' });
    const notes = await waitFor('two notifications', async () => { const list = await host.get('/notifications'); return list.length >= 2 && list; });
    assert.equal(notes[0].kind, 'notify');
    assert.deepEqual(notes[0].actions, [{ id: 'open', label: 'Open report' }]);
    assert.equal(notes[0].buttons, true, 'installed apps show action buttons');
    assert.equal(notes[1].kind, 'dialog');
    assert.equal(notes[1].title, `${app.name} needs you`);
    assert.deepEqual(notes[1].actions.map(a => a.id), ['open-dialog']);
    await host.post('/notification/activate', { arguments: 'action=open-dialog&tag=run-abc123' });
    const dialogWindow = await waitFor('dialog window at /dialog/<runId>', async () => (await host.get('/windows')).find(w => w.label === 'dialog-run-abc123' && /\/dialog\/run-abc123\?token=/.test(w.url)));
    assert.ok(dialogWindow.url.startsWith(state.serve.base));
    await host.post('/windows/close');
    await host.post('/tray/notifications');
    await daemonCall(configDir, '/test-notify', { workspace: state.workspace, title: 'Muted', actions: [] });
    const muted = await waitFor('muted notification', async () => { const list = await host.get('/notifications'); return list.length >= 3 && list[2]; });
    assert.equal(muted.reason, 'notifications-off');

    step('embedded installer: a second launch from the context menu reaches the running app');
    const input = path.join(root, 'report.flowhostcheck');
    writeFileSync(input, 'x');
    const second = spawn(app.installed, ['--send', input], { env, stdio: 'ignore', windowsHide: true });
    const secondExit = await new Promise(resolve => second.once('exit', resolve));
    assert.equal(secondExit, 0, 'the second instance hands over and exits');
    await waitFor('run with the file as input', () => readFileSync(stubLog, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).some(e => e.event === 'run' && e.input.file === input));
    assert.ok((await host.get('/state')).secondInstances.some(argv => argv.includes('--send')));

    step('embedded installer: registrations reported, hosts.json entry, quit');
    const regs = await host.get('/registrations');
    assert.ok(regs.runValue && regs.aumid && regs.uninstall && regs.contextMenu[CONTEXT_EXT] && regs.shortcuts.startMenu && regs.shortcuts.desktop);
    const hostsFile = path.join(configDir, 'hosts.json');
    assert.equal(Object.keys(readJson(hostsFile)).length, 1);
    await host.post('/quit');
    await host.exited;
    assert.deepEqual(readJson(hostsFile), {}, 'the host removes its hosts.json entry at exit');
    await waitFor('the app daemon to stop', () => !existsSync(path.join(configDir, 'daemon-control.json')));

    step('embedded installer: a killed host takes its runtime processes with it');
    const again = await startHost(app);
    const running = await waitFor('runtime processes', async () => {
        const s = await again.get('/state');
        return s.serve.process.pid && s.daemonProcess?.pid && s;
    });
    again.child.kill();
    await again.exited;
    await waitFor('serve and daemon to end', () => !pidAlive(running.serve.process.pid) && !pidAlive(running.daemonProcess.pid));
    rmSync(path.join(configDir, 'daemon-control.json'), { force: true });

    step('embedded installer: uninstall removes the registrations');
    runCli(app.installed, ['--uninstall', '--quiet']);
    assert.equal(regQuery(...n.run), undefined, 'Run value removed');
    assert.equal(regQuery(n.aumid), undefined, 'identity removed');
    assert.equal(regQuery(n.uninstall), undefined, 'uninstall entry removed');
    assert.equal(regQuery(n.menu), undefined, 'context menu removed');
    assert.ok(!existsSync(path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${app.name}.lnk`)));
    assert.ok(!existsSync(path.join(root, 'desktop', `${app.name}.lnk`)));
    await waitFor('install folder removed', () => !existsSync(app.installDir));
}

async function sharedApps() {
    step('shared mode: two apps install the runtime once');
    const b = makeApp({ key: 'b', mode: 'shared', output: 'installer', options: { desktopShortcut: false } });
    const c = makeApp({ key: 'c', mode: 'shared', output: 'installer', options: { desktopShortcut: false } });
    const runtimeDir = path.join(local, 'Programs', 'Flow Runtime', '1.74.0');
    const runtimesFile = path.join(local, 'Programs', 'Flow Runtime', 'runtimes.json');
    const sharedConfig = path.join(local, 'Flow Runtime', 'shared', '1.74.0');
    runCli(b.exe, ['--install', '--no-launch']);
    assert.equal(readJson(path.join(b.appDir, 'install.json')).runtimeInstalled, true);
    const runtimeMtime = statSync(path.join(runtimeDir, 'flow.cjs')).mtimeMs;
    runCli(c.exe, ['--install', '--no-launch']);
    assert.equal(readJson(path.join(c.appDir, 'install.json')).runtimeInstalled, false, 'the second app reuses the installed runtime');
    assert.equal(statSync(path.join(runtimeDir, 'flow.cjs')).mtimeMs, runtimeMtime);
    assert.deepEqual(readJson(runtimesFile).versions['1.74.0'].apps, [b.id, c.id]);
    assert.ok(statSync(c.installed).size < statSync(c.exe).size, 'a shared app does not keep the runtime in its installed copy');
    const registered = readJson(path.join(sharedConfig, 'daemon.json')).workspaces.map(w => w.toLowerCase());
    assert.deepEqual(registered, [path.join(b.appDir, 'workspace'), path.join(c.appDir, 'workspace')].map(w => w.toLowerCase()));
    const installs = readFileSync(stubLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.event === 'daemon-install');
    assert.ok(installs.every(e => e.runValue === 'FlowRuntime.1.74.0' && e.autostart));

    step('shared mode: one daemon PID for both apps');
    const hostB = await startHost(b);
    const hostC = await startHost(c);
    const pidOf = async host => (await waitFor('daemon pid', async () => (await host.get('/state')).status?.daemon?.pid)) ;
    const pidB = await pidOf(hostB);
    const pidC = await pidOf(hostC);
    assert.equal(pidB, pidC, 'both apps report the same daemon');
    assert.equal(readJson(path.join(sharedConfig, 'daemon-control.json')).pid, pidB);
    const stateB = await hostB.get('/state');
    const stateC = await hostC.get('/state');
    assert.equal(stateB.serve.process.running, false, 'shared mode starts no server without a window');

    step('shared mode: notifications reach each app through hosts.json');
    assert.equal(Object.keys(readJson(path.join(sharedConfig, 'hosts.json'))).length, 2);
    const toB = await daemonCall(sharedConfig, '/test-notify', { workspace: stateB.workspace, title: 'For B', actions: [{ id: 'see', label: 'See' }] });
    const toC = await daemonCall(sharedConfig, '/test-notify', { workspace: stateC.workspace, title: 'For C', actions: [] });
    assert.equal(toB.via, 'registry');
    assert.equal(toC.via, 'registry');
    const notesB = await waitFor('B notification', async () => { const l = await hostB.get('/notifications'); return l.length && l; });
    const notesC = await waitFor('C notification', async () => { const l = await hostC.get('/notifications'); return l.length && l; });
    assert.deepEqual(notesB.map(x => x.title), ['For B']);
    assert.deepEqual(notesC.map(x => x.title), ['For C']);

    step('shared mode: pause affects only this app');
    await hostB.post('/tray/pause');
    const graphB = readJson(path.join(stateB.workspace, 'flow.graph.json'));
    const graphC = readJson(path.join(stateC.workspace, 'flow.graph.json'));
    assert.equal(graphB.triggers[0].enabled, false);
    assert.notEqual(graphC.triggers[0].enabled, false);
    assert.equal((await hostB.get('/tray')).find(i => i.id === 'pause').text, 'Resume schedule');
    assert.equal((await hostC.get('/tray')).find(i => i.id === 'pause').text, 'Pause schedule');
    await hostB.post('/tray/pause');
    assert.notEqual(readJson(path.join(stateB.workspace, 'flow.graph.json')).triggers[0].enabled, false);

    step('shared mode: the server runs only while a window is open');
    await hostB.post('/tray/open-panel');
    let s = await hostB.get('/state');
    assert.equal(s.serve.process.running, true);
    assert.ok((await hostB.get('/windows')).some(w => w.label === 'panel'));
    await hostB.post('/windows/close');
    await sleep(1300);
    await hostB.post('/serve/idle-check');
    s = await hostB.get('/state');
    assert.equal(s.serve.process.running, false, 'the idle server stopped');

    step('shared mode: first uninstall keeps the runtime, the second removes it');
    await hostB.post('/quit');
    await hostB.exited;
    runCli(b.installed, ['--uninstall', '--quiet']);
    assert.ok(existsSync(path.join(runtimeDir, 'flow.cjs')), 'runtime kept for the other app');
    assert.deepEqual(readJson(runtimesFile).versions['1.74.0'].apps, [c.id]);
    assert.ok(pidAlive(pidB), 'the shared daemon keeps running');
    assert.deepEqual(readJson(path.join(sharedConfig, 'daemon.json')).workspaces.map(w => w.toLowerCase()), [stateC.workspace.toLowerCase()]);
    // C is still running: its uninstall asks it to quit first.
    runCli(c.installed, ['--uninstall', '--quiet']);
    await hostC.exited;
    assert.ok(!existsSync(runtimeDir), 'runtime version removed after the last app');
    assert.deepEqual(readJson(runtimesFile).versions, {});
    await waitFor('shared daemon stopped', () => !pidAlive(pidB));
    assert.ok(!existsSync(sharedConfig));
    for (const app of [b, c]) {
        const n = names(app.id);
        assert.equal(regQuery(n.uninstall), undefined);
        assert.equal(regQuery(n.aumid), undefined);
        await waitFor(`${app.name} folder removed`, () => !existsSync(app.installDir));
    }
}

function portableSelfTest() {
    step('portable: --self-test answers the dialog');
    const app = makeApp({ key: 'p', mode: 'embedded', output: 'portable', dialog: true });
    const out = path.join(root, 'self-test.json');
    runCli(app.exe, ['--self-test'], { FLOW_HOST_SELF_TEST_OUT: out });
    const report = readJson(out);
    assert.equal(report.ok, true);
    assert.equal(report.status, 'completed');
    assert.equal(report.dialogsAnswered, 1);
    const answers = readFileSync(stubLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.event === 'answer');
    assert.ok(answers.some(e => e.channel === 'app'));
    assert.ok(readFileSync(stubLog, 'utf8').includes('"simulate":true'));
}

function cleanup() {
    for (const child of started) {
        if (child.exitCode === null) child.kill();
    }
    for (const id of appIds) {
        const n = names(id);
        spawnSync('reg.exe', ['delete', n.run[0], '/v', n.run[1], '/f'], { windowsHide: true });
        regDelete(n.aumid);
        regDelete(n.uninstall);
    }
    regDelete(`HKCU\\Software\\Classes\\SystemFileAssociations\\${CONTEXT_EXT}`);
    spawnSync('reg.exe', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'FlowRuntime.1.74.0-check', '/f'], { windowsHide: true });
    // Stub daemons left by a failed run.
    for (const file of [path.join(local, 'Flow Runtime', 'shared', '1.74.0', 'daemon-control.json')]) {
        try {
            const { pid } = readJson(file);
            if (pidAlive(pid)) execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
        } catch { /* none */ }
    }
    if (process.env.FLOW_HOST_CHECK_KEEP === '1') {
        process.stdout.write(`kept ${root}\n`);
        return;
    }
    try {
        rmSync(root, { recursive: true, force: true });
    } catch { /* files still in use are left in the temp folder */ }
}

async function main() {
    if (!existsSync(template)) throw new Error(`host template not found: ${template} (build it with cargo build --release)`);
    mkdirSync(path.join(root, 'dist'), { recursive: true });
    writeFileSync(stubLog, '');
    const startedAt = Date.now();
    try {
        await embeddedInstaller();
        await sharedApps();
        portableSelfTest();
        process.stdout.write(`hooks-check passed in ${((Date.now() - startedAt) / 1000).toFixed(1)} s\n`);
    } finally {
        cleanup();
    }
}

main().catch(error => {
    process.stderr.write(`hooks-check FAILED: ${error.stack || error}\n`);
    process.exitCode = 1;
});
