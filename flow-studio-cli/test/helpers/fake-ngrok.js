'use strict';

// A fake ngrok for the tunnel tests (slice K2), in one file:
// - run as a program, it is the agent: `ngrok version` prints a version; `ngrok http <addr> --log stdout --log-format
//   json` proxies a local port to <addr>, serves a fake local API (`GET /api/tunnels`) on another local port, and logs
//   the "starting web service" line with that API address, as the real agent does;
// - required as a module, it is the SDK: `forward({ addr, authtoken })` resolves a listener with `url()` and `close()`.
// `installFakeAgent(dir)` writes the `ngrok.cmd` (Windows) or `ngrok` (elsewhere) shim calling this file into `dir`.
// The public address is the local proxy's address; every response it relays carries `x-fake-ngrok: agent|sdk`.

const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const FAKE_VERSION = '3.20.0';

/** Parses `host:port`, `port` or `http://host:port` into a target. */
function parseAddr(addr) {
    const text = String(addr);
    if (/^\d+$/.test(text)) return { host: '127.0.0.1', port: Number(text) };
    const url = new URL(text.includes('://') ? text : `http://${text}`);
    return { host: url.hostname, port: Number(url.port || 80) };
}

/** A local HTTP proxy to `target`; resolves its address and a close function. */
async function startProxy(target, label) {
    const server = http.createServer((request, response) => {
        const upstream = http.request({ host: target.host, port: target.port, method: request.method, path: request.url, headers: request.headers }, answer => {
            response.writeHead(answer.statusCode || 502, { ...answer.headers, 'x-fake-ngrok': label });
            answer.pipe(response);
        });
        upstream.on('error', error => {
            response.writeHead(502, { 'content-type': 'text/plain', 'x-fake-ngrok': label });
            response.end(String(error.message));
        });
        request.pipe(upstream);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        })
    };
}

/** The fake SDK: the same `forward` contract as the real one; it refuses to open without a token. */
async function forward(config) {
    if (!config || !config.authtoken) throw new Error('fake ngrok SDK: authtoken missing');
    const proxy = await startProxy(parseAddr(config.addr), 'sdk');
    return { url: () => proxy.url, close: () => proxy.close() };
}

/** The fake agent's `http` command: the proxy, the local API, and the JSON log lines on standard output. */
async function runAgent(argv) {
    if (argv[0] === 'version') {
        process.stdout.write(`ngrok version ${FAKE_VERSION}\n`);
        return;
    }
    if (argv[0] !== 'http' || !argv[1]) {
        process.stderr.write('fake ngrok: usage: ngrok version | ngrok http <addr> --log stdout --log-format json\n');
        process.exitCode = 1;
        return;
    }
    const addr = argv[1];
    const proxy = await startProxy(parseAddr(addr), 'agent');
    const api = http.createServer((request, response) => {
        if (request.method === 'GET' && request.url === '/api/tunnels') {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ tunnels: [{ name: 'command_line', public_url: proxy.url, proto: 'http', config: { addr: `http://${addr}` } }], uri: '/api/tunnels' }));
            return;
        }
        response.writeHead(404);
        response.end();
    });
    await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
    const log = record => process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), lvl: 'info', ...record })}\n`);
    log({ obj: 'web', msg: 'starting web service', addr: `127.0.0.1:${api.address().port}` });
    log({ obj: 'tunnels', msg: 'started tunnel', name: 'command_line', addr: `http://${addr}`, url: proxy.url });
    // Runs until it is killed.
    setInterval(() => undefined, 60_000);
}

/** Writes the agent shim into `dir` and resolves its path. */
async function installFakeAgent(dir) {
    await fs.mkdir(dir, { recursive: true });
    if (process.platform === 'win32') {
        const file = path.join(dir, 'ngrok.cmd');
        await fs.writeFile(file, `@echo off\r\n"${process.execPath}" "${__filename}" %*\r\n`, 'utf8');
        return file;
    }
    const file = path.join(dir, 'ngrok');
    await fs.writeFile(file, `#!/bin/sh\nexec "${process.execPath}" "${__filename}" "$@"\n`, { encoding: 'utf8', mode: 0o755 });
    return file;
}

if (require.main === module) {
    runAgent(process.argv.slice(2)).catch(error => {
        process.stderr.write(`fake ngrok: ${error.message}\n`);
        process.exitCode = 1;
    });
}

module.exports = { FAKE_VERSION, forward, installFakeAgent };
