'use strict';
// Stub Flow runtime for the host checks. It is packed as the app's runtime entry and launched by the host with
// `node` (FLOW_HOST_TEST_RUNTIME_LAUNCHER). It answers the commands and routes the host uses:
//   serve <graph> --port --token --workspace [--simulate]   health, runs, dialogs, secrets (presence only)
//   daemon run | install [--autostart] | uninstall | register <path> | forget <path>
//   schedule enable|disable <graph> <trigger>
// The daemon's control endpoint also has test routes: POST /test-notify and /test-dialog post to the workspace's
// host found through FLOW_HOST_ENDPOINT or hosts.json, as the real runtime does.
// Every call is appended to FLOW_STUB_LOG (JSON lines). Secret values are never stored.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const configDir = process.env.FLOW_CONFIG_DIR || path.join(process.cwd(), '.flow-config');
fs.mkdirSync(configDir, { recursive: true });
const file = name => path.join(configDir, name);
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(`${p}.tmp`, JSON.stringify(v, null, 2)); fs.renameSync(`${p}.tmp`, p); };
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const key = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
const record = (event, extra = {}) => {
    if (!process.env.FLOW_STUB_LOG) return;
    fs.appendFileSync(process.env.FLOW_STUB_LOG, `${JSON.stringify({ event, pid: process.pid, configDir, at: Date.now(), ...extra })}\n`);
};

function readBody(req) {
    return new Promise(resolve => {
        let data = '';
        req.on('data', c => { data += c; });
        req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    });
}

function send(res, status, payload) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(payload === undefined ? '' : JSON.stringify(payload));
}

function pidAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

async function call(endpoint, route, token, header, body) {
    const res = await fetch(`${endpoint}${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', [header]: token }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : {} };
}

// ---------- serve ----------

function serve() {
    const port = Number(option('--port'));
    const token = option('--token');
    const graphFile = args[1];
    const runs = new Map();
    const secrets = file('stub-secrets.json');
    record('serve', { port, simulate: args.includes('--simulate'), hostEndpoint: Boolean(process.env.FLOW_HOST_ENDPOINT) });
    // Like `flow serve`: a workspace with schedules is registered with the daemon.
    const workspace = path.resolve(option('--workspace') || process.cwd());
    if ((readJson(graphFile, {}).triggers || []).length) {
        const reg = readJson(registryFile, { workspaces: [] });
        if (!reg.workspaces.some(w => key(w) === key(workspace))) writeJson(registryFile, { workspaces: [...reg.workspaces, workspace] });
    }
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.headers['x-flow-studio-token'] !== token && url.searchParams.get('token') !== token) return send(res, 401, { ok: false });
        const p = url.pathname;
        if (req.method === 'GET' && p === '/api/health') return send(res, 200, { status: 'ok', graphPath: graphFile });
        if (req.method === 'GET' && (p === '/' || p.startsWith('/dialog/'))) {
            res.writeHead(200, { 'content-type': 'text/html' });
            return res.end(`<!doctype html><title>stub</title><p>${p}</p>`);
        }
        if (req.method === 'POST' && p === '/api/runs') {
            const body = await readBody(req);
            const id = `run-${crypto.randomBytes(4).toString('hex')}`;
            const hasDialog = (body.graph?.nodes || []).some(n => n.type === 'dialog');
            runs.set(id, { id, status: hasDialog ? 'waiting' : 'running', input: body.input || {} });
            if (!hasDialog) setTimeout(() => { runs.get(id).status = 'completed'; }, 100);
            record('run', { id, input: body.input || {} });
            return send(res, 202, { ok: true, run: { id, status: runs.get(id).status } });
        }
        let m = p.match(/^\/api\/runs\/([\w:-]+)$/);
        if (req.method === 'GET' && m) return runs.has(m[1]) ? send(res, 200, { run: runs.get(m[1]) }) : send(res, 404, { ok: false });
        m = p.match(/^\/api\/runs\/([\w:-]+)\/(dialog|answer)$/);
        if (m) {
            const run = runs.get(m[1]);
            if (!run) return send(res, 404, { ok: false });
            if (m[2] === 'dialog') return run.status === 'waiting' ? send(res, 200, { ok: true, dialog: { runId: run.id, title: 'Check', actions: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] } }) : send(res, 404, { ok: false });
            if (req.method !== 'POST' || run.status !== 'waiting') return send(res, 409, { ok: false });
            const body = await readBody(req);
            run.status = 'completed';
            record('answer', { id: run.id, action: body.action, channel: body.channel });
            return send(res, 202, { ok: true });
        }
        if (req.method === 'GET' && p === '/api/secrets') {
            const stored = readJson(secrets, {});
            const names = (url.searchParams.get('names') || '').split(',').filter(Boolean);
            return send(res, 200, { ok: true, secrets: names.map(name => ({ name, present: Boolean(stored[name]) })) });
        }
        m = p.match(/^\/api\/secrets\/([\w.-]+)$/);
        if (req.method === 'POST' && m) {
            const body = await readBody(req);
            if (typeof body.value !== 'string' || !body.value) return send(res, 400, { ok: false, error: 'value required' });
            writeJson(secrets, { ...readJson(secrets, {}), [m[1]]: true });
            record('secret-set', { name: m[1] });
            return send(res, 200, { ok: true, name: m[1], present: true });
        }
        send(res, 404, { ok: false });
    });
    server.listen(port, '127.0.0.1');
}

// ---------- daemon ----------

const registryFile = file('daemon.json');
const controlFile = file('daemon-control.json');
const stateFile = file('stub-daemon-state.json');

function graphsOf(workspace) {
    try {
        return fs.readdirSync(workspace).filter(n => n.endsWith('.graph.json')).map(n => ({ rel: n, graph: readJson(path.join(workspace, n), {}) }));
    } catch {
        return [];
    }
}

function listing(state) {
    const next = new Date(Math.ceil(Date.now() / 3600000) * 3600000).toISOString();
    const out = [];
    for (const workspace of readJson(registryFile, { workspaces: [] }).workspaces) {
        for (const { rel, graph } of graphsOf(workspace)) {
            for (const trigger of graph.triggers || []) {
                const id = `${key(workspace)}|${rel}|${trigger.id}`;
                out.push({ workspace, graph: rel, graphId: graph.id, triggerId: trigger.id, enabled: trigger.enabled !== false, nextRuns: [next], activeRunId: null, history: state.history[id] || [] });
            }
        }
    }
    return out;
}

async function hostFor(workspace) {
    if (process.env.FLOW_HOST_ENDPOINT) return { endpoint: process.env.FLOW_HOST_ENDPOINT, token: process.env.FLOW_HOST_TOKEN || '', via: 'environment' };
    const hosts = readJson(file('hosts.json'), {});
    const found = Object.entries(hosts).find(([ws]) => key(ws) === key(workspace));
    return found ? { ...found[1], via: 'registry' } : undefined;
}

async function daemonRun() {
    const existing = readJson(controlFile, null);
    if (existing && pidAlive(existing.pid)) {
        try {
            const res = await call(existing.endpoint, '/status', existing.token, 'x-flow-daemon-token');
            if (res.status === 200) { process.stdout.write(`daemon already running (PID ${existing.pid})\n`); return; }
        } catch { /* stale */ }
    }
    const token = crypto.randomBytes(16).toString('hex');
    const state = readJson(stateFile, { paused: false, history: {} });
    const save = () => writeJson(stateFile, state);
    const server = http.createServer(async (req, res) => {
        if (req.headers['x-flow-daemon-token'] !== token) return send(res, 401, { ok: false });
        const body = req.method === 'POST' ? await readBody(req) : {};
        const p = new URL(req.url, 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && p === '/status') return send(res, 200, { ok: true, running: true, pid: process.pid, paused: state.paused, workspaces: readJson(registryFile, { workspaces: [] }).workspaces, triggers: listing(state) });
        if (p === '/pause' || p === '/resume') { state.paused = p === '/pause'; save(); record(p.slice(1)); return send(res, 200, { ok: true, paused: state.paused }); }
        if (p === '/run-now') {
            const id = `${key(body.workspace)}|${body.graph}|${body.trigger}`;
            const entry = { at: new Date().toISOString(), decision: 'run-now', runId: `run-${crypto.randomBytes(4).toString('hex')}`, runStatus: 'completed' };
            (state.history[id] ||= []).push(entry);
            save();
            record('run-now', { workspace: body.workspace, graph: body.graph, trigger: body.trigger });
            return send(res, 200, { ok: true, entry });
        }
        if (p === '/test-notify' || p === '/test-dialog') {
            const host = await hostFor(body.workspace);
            if (!host) return send(res, 404, { ok: false, error: 'no host' });
            const route = p === '/test-notify' ? '/notify' : '/dialog-open';
            const payload = p === '/test-notify'
                ? { title: body.title, body: body.body || '', actions: body.actions || [], tag: body.tag || 'run-x:notify' }
                : { runId: body.runId, nodeId: 'ask', title: body.title };
            const answer = await call(host.endpoint, route, host.token, 'x-flow-host-token', payload);
            return send(res, 200, { ok: answer.status === 204, status: answer.status, via: host.via });
        }
        if (p === '/stop') {
            send(res, 200, { ok: true });
            stop();
            return undefined;
        }
        send(res, 404, { ok: false });
    });
    const stop = () => {
        try { if (readJson(controlFile, {}).pid === process.pid) fs.rmSync(controlFile, { force: true }); } catch { /* gone */ }
        record('daemon-stop');
        server.close();
        setTimeout(() => process.exit(0), 50);
    };
    process.on('SIGTERM', stop);
    server.listen(0, '127.0.0.1', () => {
        writeJson(controlFile, { pid: process.pid, endpoint: `http://127.0.0.1:${server.address().port}`, token, startedAt: new Date().toISOString() });
        record('daemon-run', { hostEndpoint: Boolean(process.env.FLOW_HOST_ENDPOINT), runValue: process.env.FLOW_DAEMON_RUN_VALUE || null });
    });
}

async function daemonStatus() {
    const info = readJson(controlFile, null);
    if (!info || !pidAlive(info.pid)) return undefined;
    try { return (await call(info.endpoint, '/status', info.token, 'x-flow-daemon-token')).json; } catch { return undefined; }
}

async function daemonCommand() {
    const action = args[1];
    if (action === 'run') return daemonRun();
    if (action === 'register' || action === 'forget') {
        const target = path.resolve(args[2]);
        const reg = readJson(registryFile, { workspaces: [] });
        reg.workspaces = reg.workspaces.filter(w => key(w) !== key(target));
        if (action === 'register') reg.workspaces.push(target);
        writeJson(registryFile, reg);
        record(action, { workspace: target });
        return undefined;
    }
    if (action === 'install') {
        record('daemon-install', { autostart: args.includes('--autostart'), runValue: process.env.FLOW_DAEMON_RUN_VALUE || null });
        if (await daemonStatus()) return undefined;
        spawn(process.execPath, [__filename, 'daemon', 'run'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            if (await daemonStatus()) return undefined;
            await new Promise(r => setTimeout(r, 100));
        }
        throw new Error('daemon did not start');
    }
    if (action === 'uninstall') {
        record('daemon-uninstall', { runValue: process.env.FLOW_DAEMON_RUN_VALUE || null });
        const info = readJson(controlFile, null);
        if (info) await call(info.endpoint, '/stop', info.token, 'x-flow-daemon-token', {}).catch(() => undefined);
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && await daemonStatus()) await new Promise(r => setTimeout(r, 100));
        return undefined;
    }
    throw new Error(`unknown daemon action ${action}`);
}

function scheduleCommand() {
    const [, action, graphPath, triggerId] = args;
    const graph = readJson(graphPath, null);
    const trigger = graph?.triggers?.find(t => t.id === triggerId);
    if (!trigger) throw new Error(`trigger ${triggerId} not found`);
    trigger.enabled = action === 'enable';
    fs.writeFileSync(graphPath, JSON.stringify(graph, null, 2));
    record(`schedule-${action}`, { graph: graphPath, trigger: triggerId });
}

async function main() {
    const command = args[0];
    if (command === '--version') return void process.stdout.write('flow 1.74.0-stub\n');
    if (command === 'serve') return serve();
    if (command === 'daemon') return daemonCommand();
    if (command === 'schedule') return scheduleCommand();
    throw new Error(`unknown command ${command}`);
}

main().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
});
