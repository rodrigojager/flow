'use strict';

// Internet exposure (slice K2): a real daemon on a fake clock exposes its webhook listener through a fake ngrok agent
// put first on the PATH, or through a fake SDK module (FLOW_TEST_NGROK_SDK); requests through the fake public address
// reach only the listener; the chosen way persists across a restart; the SDK is not loaded at start.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
    PACKAGE_ROOT,
    childEnv,
    daemonStatus,
    runCli,
    setClock,
    startDaemon,
    stopDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile,
    writeJson
} = require('./helpers/daemon');
const { FAKE_VERSION, installFakeAgent } = require('./helpers/fake-ngrok');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));
const { workspaceId } = require('../lib/features/triggers/address');

const FAKE_SDK = path.join(__dirname, 'helpers', 'fake-ngrok.js');
const HOOK_TOKEN = 'k2-hook-token-5d21';
const NGROK_TOKEN = 'k2-fake-ngrok-token-88e0';
const TRIGGER = { id: 'hook-1', kind: 'webhook', enabled: true, overlap: 'queue', mode: 'simulate', webhook: { secret: 'HOOK_TOKEN', check: 'token' } };

const GRAPH = {
    format: FLOW_GRAPH_FORMAT, id: 'hooks', name: 'hooks', start: 'entry',
    nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
    edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers: [TRIGGER]
};

/** An environment where no real agent can be found: a PATH with Node and the system folder only, empty install folders. */
async function isolatedEnv(t, configDir, extraPath = []) {
    const empty = await tempDir(t, 'flow-tunnel-empty-');
    const system = process.env.SystemRoot ? [path.join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin'];
    const base = childEnv(configDir, { K2_HOOK: HOOK_TOKEN, K2_NGROK: NGROK_TOKEN, FLOW_TEST_HOOKS: '1', FLOW_TEST_NGROK_SDK: FAKE_SDK });
    for (const key of Object.keys(base)) if (key.toLowerCase() === 'path') delete base[key];
    return {
        ...base,
        PATH: [...extraPath, path.dirname(process.execPath), ...system].join(path.delimiter),
        LOCALAPPDATA: empty,
        USERPROFILE: empty,
        ProgramData: empty
    };
}

/** A workspace with one webhook trigger, registered with a daemon whose webhook port is any free port. */
async function setup(t, env, configDir) {
    const workspace = await tempDir(t, 'flow-tunnel-ws-');
    const cli = args => runCli(args, { cwd: workspace, env });
    await writeJson(path.join(workspace, 'hooks.graph.json'), GRAPH);
    const stored = await cli(['secrets', 'set', 'HOOK_TOKEN', '--value-env', 'K2_HOOK']);
    assert.equal(stored.code, 0, stored.stderr);
    await writeDaemonSettingsFile(configDir);
    assert.equal((await cli(['daemon', 'register', workspace])).code, 0);
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, '2026-12-03T08:00:00.000Z');
    return { workspace, cli, clockFile, hookPath: `/hooks/${workspaceId(workspace)}/hooks/hook-1` };
}

async function startAndTick(t, { workspace, configDir, clockFile, env }) {
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile, env });
    await until('first tick', async () => (await daemonStatus(daemon)).lastTickAt);
    return daemon;
}

async function json(cli, args) {
    const result = await cli([...args, '--json']);
    try {
        return { code: result.code, payload: JSON.parse(result.stdout) };
    } catch {
        throw new Error(`no JSON from ${args.join(' ')}: ${result.stdout} ${result.stderr}`);
    }
}

/** Through the public address: a signed POST to the webhook answers 202; anything else is answered by the listener's 404. */
async function assertOnlyListener(publicUrl, hookPath, way) {
    const hook = await fetch(`${publicUrl}${hookPath}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Flow-Token': HOOK_TOKEN }, body: '{"via":"tunnel"}', signal: AbortSignal.timeout(15_000) });
    assert.equal(hook.status, 202, await hook.text());
    assert.equal(hook.headers.get('x-fake-ngrok'), way);
    const health = await fetch(`${publicUrl}/api/health`, { signal: AbortSignal.timeout(15_000) });
    assert.equal(health.status, 404);
    assert.equal(health.headers.get('x-fake-ngrok'), way);
}

const readSettings = async configDir => JSON.parse(await fs.readFile(path.join(configDir, 'daemon-settings.json'), 'utf8'));

test('with neither way the status says so; the SDK way opens with the vault token and persists across a restart', { timeout: 240_000 }, async t => {
    const configDir = await tempDir(t, 'flow-tunnel-config-');
    const env = await isolatedEnv(t, configDir);
    const { workspace, cli, clockFile, hookPath } = await setup(t, env, configDir);
    let daemon = await startAndTick(t, { workspace, configDir, clockFile, env });

    // Neither the agent nor the token: the status says so and start refuses.
    const neither = await json(cli, ['tunnel', 'status']);
    assert.equal(neither.code, 0);
    assert.equal(neither.payload.state, 'off');
    assert.equal(neither.payload.way, null);
    assert.equal(neither.payload.agent, null);
    assert.equal(neither.payload.tokenSet, false);
    assert.match(neither.payload.detail, /No ngrok agent was found and the vault has no NGROK_AUTHTOKEN/);
    const refused = await json(cli, ['tunnel', 'start']);
    assert.equal(refused.code, 1);
    assert.equal(refused.payload.ok, false);
    assert.equal(refused.payload.publicUrl, null);

    // The token in the vault: --way sdk opens through the fake SDK module.
    assert.equal((await cli(['secrets', 'set', 'NGROK_AUTHTOKEN', '--value-env', 'K2_NGROK'])).code, 0);
    const started = await json(cli, ['tunnel', 'start', '--way', 'sdk']);
    assert.equal(started.code, 0, JSON.stringify(started.payload));
    assert.equal(started.payload.state, 'on');
    assert.equal(started.payload.way, 'sdk');
    assert.equal(started.payload.tokenSet, true);
    assert.match(started.payload.publicUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    await assertOnlyListener(started.payload.publicUrl, hookPath, 'sdk');
    assert.deepEqual((await readSettings(configDir)).tunnel, { enabled: true, way: 'sdk' });
    assert.ok(!JSON.stringify(started.payload).includes(NGROK_TOKEN), 'the token never leaves the vault');

    // A restart reopens the tunnel with the chosen way.
    await stopDaemon(daemon);
    daemon = await startAndTick(t, { workspace, configDir, clockFile, env });
    const restarted = (await daemonStatus(daemon)).modules.tunnel;
    assert.equal(restarted.state, 'on', JSON.stringify(restarted));
    assert.equal(restarted.way, 'sdk');
    await assertOnlyListener(restarted.publicUrl, hookPath, 'sdk');

    const stopped = await json(cli, ['tunnel', 'stop']);
    assert.equal(stopped.code, 0);
    assert.equal(stopped.payload.state, 'off');
    assert.equal(stopped.payload.publicUrl, null);
    assert.deepEqual((await readSettings(configDir)).tunnel, { enabled: false, way: 'sdk' });
});

test('the installed agent on the PATH is found with its version and exposes only the listener', { timeout: 240_000 }, async t => {
    const configDir = await tempDir(t, 'flow-tunnel-config-');
    const agentDir = await tempDir(t, 'flow-tunnel-agent-');
    await installFakeAgent(agentDir);
    const env = await isolatedEnv(t, configDir, [agentDir]);
    const { workspace, cli, clockFile, hookPath } = await setup(t, env, configDir);
    await startAndTick(t, { workspace, configDir, clockFile, env });

    const status = await json(cli, ['tunnel', 'status']);
    assert.equal(status.code, 0);
    assert.deepEqual(status.payload.agent, { found: true, version: FAKE_VERSION });
    assert.equal(status.payload.way, 'agent');
    assert.equal(status.payload.state, 'off');

    const started = await json(cli, ['tunnel', 'start']);
    assert.equal(started.code, 0, JSON.stringify(started.payload));
    assert.equal(started.payload.state, 'on');
    assert.equal(started.payload.way, 'agent');
    assert.match(started.payload.publicUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    await assertOnlyListener(started.payload.publicUrl, hookPath, 'agent');

    // The human output names the agent version and the public address.
    const text = await cli(['tunnel', 'status']);
    assert.match(text.stdout, new RegExp(`agent: ${FAKE_VERSION.replace(/\./g, '\\.')}`));
    assert.ok(text.stdout.includes(started.payload.publicUrl));

    // Stop ends the agent: the public address no longer answers.
    const stopped = await json(cli, ['tunnel', 'stop']);
    assert.equal(stopped.payload.state, 'off');
    await until('agent stopped', async () => {
        try {
            await fetch(`${started.payload.publicUrl}/api/health`, { signal: AbortSignal.timeout(2_000) });
            return false;
        } catch {
            return true;
        }
    });
});

test('the ngrok SDK is not loaded at start', () => {
    const lib = path.join(PACKAGE_ROOT, 'lib');
    // Loaded in the CLI's order: the CLI, then the daemon's module list.
    const script = [
        `require(${JSON.stringify(path.join(lib, 'cli.js'))});`,
        `const { DAEMON_MODULES } = require(${JSON.stringify(path.join(lib, 'features/triggers/sources/index.js'))});`,
        `const { loadedHeavyModules } = require(${JSON.stringify(path.join(lib, 'heavy-modules.js'))});`,
        'const tunnel = DAEMON_MODULES.find(module => module.name === "tunnel");',
        'process.stdout.write(JSON.stringify({ status: tunnel.status(), loaded: loadedHeavyModules() }));'
    ].join('\n');
    const output = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, windowsHide: true }));
    assert.equal(output.status.state, 'off');
    assert.deepEqual(output.loaded.filter(name => name === '@ngrok/ngrok'), []);
});
