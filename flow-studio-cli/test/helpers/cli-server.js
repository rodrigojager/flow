'use strict';

// Starts a real `flow serve` from the compiled CLI for tests, and talks to it over HTTP.

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const path = require('node:path');

const CLI_ENTRY = path.resolve(__dirname, '../../lib/index.js');
const HOST = '127.0.0.1';
const DEFAULT_TOKEN = 'cli-server-test-token';

/**
 * Spawns `flow serve <graphPath>` on a free loopback port and resolves once `/api/health` answers.
 * `env` is merged over the test process environment (for example `{ FLOW_LOCALE: 'pt-BR' }`);
 * `extraArgs` are appended to the command line (for example `['--simulate']`).
 */
async function startCliServer({ workspace, graphPath, token = DEFAULT_TOKEN, env = {}, extraArgs = [] }) {
    const port = await reservePort();
    const args = [CLI_ENTRY, 'serve', ...(graphPath ? [graphPath] : []), '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, ...extraArgs];
    const child = spawn(process.execPath, args, {
        cwd: workspace,
        env: { ...process.env, FORCE_COLOR: '0', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const server = {
        baseUrl: `http://${HOST}:${port}`,
        child,
        graphPath,
        port,
        token,
        workspace,
        get output() { return `${stdout}\n${stderr}`.trim(); }
    };
    try {
        const deadline = Date.now() + 20_000;
        for (;;) {
            if (child.exitCode !== null) throw new Error(`flow serve exited with ${child.exitCode}: ${server.output}`);
            const ready = await cliRequest(server, '/api/health', { timeoutMs: 1000 }).then(response => response.status === 200, () => false);
            if (ready) return server;
            if (Date.now() > deadline) throw new Error(`flow serve did not become ready: ${server.output}`);
            await delay(50);
        }
    } catch (error) {
        await stopCliServer(server);
        throw error;
    }
}

/**
 * Sends one request with the server's token and answers `{ status, body }`; `body` is the parsed JSON answer,
 * or the raw text when the answer is not JSON. An object `body` option is sent as JSON.
 */
async function cliRequest(server, pathname, { method = 'GET', body, headers = {}, timeoutMs = 10_000 } = {}) {
    const sent = new Headers(headers);
    sent.set('x-flow-studio-token', server.token);
    let payload = body;
    if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
        sent.set('content-type', 'application/json');
        payload = JSON.stringify(body);
    }
    const response = await fetch(`${server.baseUrl}${pathname}`, { method, headers: sent, body: payload, signal: AbortSignal.timeout(timeoutMs) });
    const text = await response.text();
    let parsed = text;
    try {
        parsed = text ? JSON.parse(text) : undefined;
    } catch {
        // Not JSON: keep the text.
    }
    return { status: response.status, body: parsed };
}

/** Stops the server process, forcefully when it does not exit in time. */
async function stopCliServer(server) {
    const child = server?.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, delay(3000)]);
    if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await Promise.race([once(child, 'exit').catch(() => undefined), delay(3000)]);
    }
}

async function reservePort() {
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(0, HOST, resolve);
    });
    const address = probe.address();
    assert.ok(address && typeof address === 'object');
    await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
    return address.port;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = { startCliServer, cliRequest, stopCliServer };
