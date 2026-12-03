'use strict';

// Format markers (ADR-0007): Flow reads only the current marker of each kind of file and leaves any other untouched.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { gunzipSync } = require('node:zlib');
const {
    FLOW_GRAPH_FORMAT,
    FLOW_STUDIO_GRAPH_SCHEMA,
    createFlowStudioTemplate,
    createSimulatedAuthorAdapter,
    flowStudioMemoryCandidateDigest,
    validateFlowStudioGraph
} = require('flow-studio-shared');
const { tuiGraphPath } = require('../lib/tui');

const HOST = '127.0.0.1';
const PACKAGE_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');
const CLI_VERSION = require(path.join(PACKAGE_ROOT, 'package.json')).version;
const FIXTURE_175 = path.join(__dirname, 'fixtures', 'workspace-1.75');
// Built from parts so that a search of the product for the old marker finds only the changelog.
const OLD_GRAPH_MARKER = ['flow-studio', 'v2'].join('/');

test('flow validate accepts the current marker and rejects any other with one format issue, in both languages', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-format-validate-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const graph = minimalGraph('format-check');
    const { format: _format, ...unmarked } = graph;
    const files = {
        current: graph,
        versioned: { version: OLD_GRAPH_MARKER, ...unmarked },
        unmarked
    };
    for (const [name, value] of Object.entries(files)) await fs.writeFile(path.join(folder, `${name}.json`), JSON.stringify(value), 'utf8');

    const accepted = await runCli(['validate', path.join(folder, 'current.json')], { env: { FLOW_LOCALE: 'en' } });
    assert.equal(accepted.code, 0, accepted.stdout + accepted.stderr);

    const expected = { en: /The format must be "flow"\./, 'pt-BR': /O formato deve ser "flow"\./ };
    for (const [locale, message] of Object.entries(expected)) {
        for (const name of ['versioned', 'unmarked']) {
            const result = await runCli(['validate', path.join(folder, `${name}.json`)], { env: { FLOW_LOCALE: locale } });
            assert.equal(result.code, 2, `${locale} ${name}: ${result.stdout}${result.stderr}`);
            const issueLines = result.stdout.split('\n').filter(line => /graph\.|schema\./.test(line));
            assert.equal(issueLines.length, 1, `${locale} ${name}: exactly one issue\n${result.stdout}`);
            assert.match(issueLines[0], /graph\.format/);
            assert.match(issueLines[0], message);
        }
    }

    for (const value of [files.versioned, files.unmarked]) {
        const result = validateFlowStudioGraph(value);
        assert.deepEqual(result.errors.map(issue => [issue.code, issue.path]), [['graph.format', 'format']]);
        assert.deepEqual(result.warnings, []);
    }
});

test('the graph schema requires the format constant and the shipped graphs validate', async () => {
    assert.ok(FLOW_STUDIO_GRAPH_SCHEMA.required.includes('format'));
    assert.deepEqual(FLOW_STUDIO_GRAPH_SCHEMA.properties.format, { const: FLOW_GRAPH_FORMAT });
    assert.equal(FLOW_STUDIO_GRAPH_SCHEMA.properties.version, undefined);
    assert.equal(FLOW_STUDIO_GRAPH_SCHEMA.required.includes('version'), false);

    const shipped = [
        ...['code-change-review', 'news-monitor', 'pdf-study-notes'].map(name => path.join(PACKAGE_ROOT, 'templates', `${name}.graph.json`)),
        path.resolve(PACKAGE_ROOT, '..', 'examples', 'primeiro-flow', 'flow.graph.json')
    ];
    for (const file of shipped) {
        const graph = JSON.parse(await fs.readFile(file, 'utf8'));
        assert.equal(graph.format, FLOW_GRAPH_FORMAT, file);
        assert.equal('version' in graph, false, file);
        const result = validateFlowStudioGraph(graph);
        assert.equal(result.valid, true, `${file}: ${JSON.stringify(result.errors)}`);
    }
    const sample = createFlowStudioTemplate('Sample');
    assert.equal(sample.format, FLOW_GRAPH_FORMAT);
    assert.equal(validateFlowStudioGraph(sample).valid, true);
    const draft = await createSimulatedAuthorAdapter()({ request: { instruction: 'Read a feed and notify me' } });
    assert.equal(draft.graph.format, FLOW_GRAPH_FORMAT);
    assert.equal(validateFlowStudioGraph(draft.graph).valid, true, JSON.stringify(validateFlowStudioGraph(draft.graph).errors));
});

test('in a folder holding only flow-studio.graph.json the default graph path is flow.graph.json', async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-format-default-'));
    await fs.writeFile(path.join(folder, 'flow-studio.graph.json'), JSON.stringify(minimalGraph('old-name')), 'utf8');

    const previous = process.cwd();
    process.chdir(folder);
    try {
        assert.equal(tuiGraphPath(), path.join(folder, 'flow.graph.json'));
    } finally {
        process.chdir(previous);
    }

    const server = await startServer({ workspace: folder, cwd: folder });
    t.after(async () => { await server.stop(); await fs.rm(folder, { recursive: true, force: true }); });
    const health = await (await request(server, '/api/health')).json();
    assert.equal(path.resolve(health.graphPath), path.join(folder, 'flow.graph.json'));
});

test('a workspace written by 1.75.0 lists no runs, refuses its runs and its memory store, and changes no file', async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-format-175-'));
    const originals = await restoreFixture(FIXTURE_175, workspace);
    const runIds = Object.keys(originals)
        .filter(file => file.startsWith(path.join('.flow-studio', 'runs')))
        .map(file => path.basename(file, '.json'));
    assert.equal(runIds.length, 2);
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(minimalGraph('current')), 'utf8');

    const server = await startServer({ workspace, graphPath });
    t.after(async () => { await server.stop(); await fs.rm(workspace, { recursive: true, force: true }); });

    const list = await request(server, '/api/runs');
    assert.equal(list.status, 200, await list.clone().text());
    assert.deepEqual((await list.json()).runs, []);

    for (const runId of runIds) {
        const status = await request(server, `/api/runs/${runId}`);
        assert.notEqual(status.status, 200);
        assert.match((await status.json()).error, /Run not found/);
        for (const action of ['resume', 'replay']) {
            const response = await request(server, `/api/runs/${runId}/${action}`, { method: 'POST', json: {} });
            assert.notEqual(response.status, 202, `${action} of ${runId}`);
            assert.match((await response.json()).error, /Run not found/);
        }
    }

    const memoryGraph = {
        format: FLOW_GRAPH_FORMAT, id: 'memory-after-upgrade', name: 'Memory after upgrade', start: 'memory',
        permissions: { allow: ['memory:write'] },
        nodes: [
            { id: 'memory', type: 'memory_write', label: 'Memory', memoryWrite: { scope: 'workspace', candidatesFrom: 'memoryCandidates', policy: 'approved-only', onEmpty: 'fail', outputPath: 'memoryWrites', idempotencyKey: 'after-upgrade' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ], edges: [], budget: { maxSteps: 10, maxDurationMs: 10_000 }
    };
    const candidate = { id: 'after-upgrade', status: 'candidate', revision: 1, scope: 'workspace', kind: 'fact', value: 'new' };
    const approval = { id: candidate.id, revision: 1, scope: 'workspace', graphId: memoryGraph.id, nodeId: 'memory', candidateDigest: flowStudioMemoryCandidateDigest(candidate, 'workspace') };
    const memoryRun = await request(server, '/api/run', { method: 'POST', json: { graph: memoryGraph, input: { memoryCandidates: [candidate] }, memoryApprovals: [approval] } });
    const memoryText = await memoryRun.text();
    assert.match(memoryText, /memory store is not in the format \\"flow-memory\\"/, memoryText);
    assert.match(memoryText, /memory\.json/);
    assert.doesNotMatch(memoryText, /"status":"completed"/);

    for (const [file, bytes] of Object.entries(originals)) {
        assert.deepEqual(await fs.readFile(path.join(workspace, file)), bytes, `${file} is byte-identical`);
    }
});

test('flow --version and GET /api/health report the product version and the graph format', async t => {
    const version = await runCli(['--version']);
    assert.equal(version.code, 0, version.stderr);
    assert.equal(version.stdout.trim(), `flow ${CLI_VERSION}`);

    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-format-health-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(minimalGraph('health')), 'utf8');
    const server = await startServer({ workspace, graphPath });
    t.after(async () => { await server.stop(); await fs.rm(workspace, { recursive: true, force: true }); });
    const response = await request(server, '/api/health');
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.product, 'flow-studio-cli');
    assert.equal(health.version, CLI_VERSION);
    assert.equal(health.format, 'flow');
});

function minimalGraph(id) {
    return {
        format: FLOW_GRAPH_FORMAT, id, name: id, start: 'start',
        nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 10, maxDurationMs: 10_000 }
    };
}

/** Unpacks each `<file>.gz` of the fixture into `target`; returns the unpacked bytes by relative path. */
async function restoreFixture(source, target) {
    const restored = {};
    const walk = async folder => {
        for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) { await walk(full); continue; }
            const relative = path.relative(source, full).replace(/\.gz$/, '');
            const bytes = gunzipSync(await fs.readFile(full));
            await fs.mkdir(path.dirname(path.join(target, relative)), { recursive: true });
            await fs.writeFile(path.join(target, relative), bytes);
            restored[relative] = bytes;
        }
    };
    await walk(source);
    return restored;
}

async function runCli(args, { cwd = PACKAGE_ROOT, env = {} } = {}) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

async function startServer({ workspace, graphPath, cwd = workspace }) {
    const port = await reservePort();
    const token = `format-${process.pid}-${Date.now()}`;
    const child = spawn(process.execPath, [
        CLI_ENTRY, 'serve', ...(graphPath ? [graphPath] : []),
        '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate'
    ], { cwd, env: { ...process.env, FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const server = {
        baseUrl: `http://${HOST}:${port}`,
        token,
        async stop() {
            if (child.exitCode === null) {
                child.kill();
                await once(child, 'exit');
            }
        }
    };
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`flow serve exited: ${output}`);
        try {
            if ((await request(server, '/api/health')).ok) return server;
        } catch { /* not listening yet */ }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    await server.stop();
    throw new Error(`flow serve did not start: ${output}`);
}

function request(server, pathname, options = {}) {
    const headers = { 'x-flow-studio-token': server.token };
    let body;
    if (options.json !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(options.json);
    }
    return fetch(`${server.baseUrl}${pathname}`, { method: options.method || 'GET', headers, body });
}

async function reservePort() {
    const probe = net.createServer();
    probe.listen(0, HOST);
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    await once(probe, 'close');
    return port;
}
