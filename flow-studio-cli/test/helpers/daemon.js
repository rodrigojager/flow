'use strict';

// Helpers for tests that drive a real `flow daemon run --clock <file>` with FLOW_TEST_HOOKS=1 and a temporary
// FLOW_CONFIG_DIR; the webhook port is set to 0 through daemon-settings.json, and the bound port is read from
// `flow daemon status --json` (`modules.webhook.port`).

const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const PACKAGE_ROOT = path.resolve(__dirname, '..', '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');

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

/** Writes the fake clock the daemon reads (`--clock <file>`). */
const setClock = (clockFile, iso) => fs.writeFile(clockFile, iso, 'utf8');

/** `daemon-settings.json` of the test config directory (webhook port 0 = any free port). */
const writeDaemonSettingsFile = (configDir, settings = {}) => writeJson(path.join(configDir, 'daemon-settings.json'), { webhookPort: 0, tunnel: { enabled: false }, ...settings });

/** Starts `flow daemon run --clock <clockFile>` and resolves once its control endpoint answers. */
async function startDaemon(t, { cwd, configDir, clockFile, args = [], env = {} }) {
    const childEnvironment = childEnv(configDir, { FLOW_TEST_HOOKS: '1', ...env });
    const child = spawn(process.execPath, [CLI_ENTRY, 'daemon', 'run', '--clock', clockFile, ...args], { cwd, env: childEnvironment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    const daemon = { child, configDir, env: childEnvironment, output: () => output };
    if (t) defer(t, () => stopDaemon(daemon));
    await until('daemon control endpoint', async () => {
        if (child.exitCode !== null) throw new Error(`daemon exited: ${output}`);
        return (await daemonStatus(daemon).catch(() => undefined))?.running;
    });
    return daemon;
}

async function stopDaemon(daemon) {
    const child = daemon?.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    await control(daemon.configDir, 'POST', '/stop').catch(() => child.kill('SIGTERM'));
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
    if (child.exitCode === null) child.kill('SIGTERM');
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

/** The daemon status as `GET /status` answers it. */
async function daemonStatus(daemon) {
    return (await control(daemon.configDir, 'GET', '/status')).payload;
}

module.exports = {
    CLI_ENTRY,
    PACKAGE_ROOT,
    childEnv,
    control,
    daemonStatus,
    defer,
    runCli,
    setClock,
    startDaemon,
    stopDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile,
    writeJson
};
