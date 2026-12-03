'use strict';

// Template packages (ADR-0012): export, import from a file and from a link, and the refusals of a hostile archive.

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { zipSync } = require('fflate');
const { setLocale } = require('../../flow-studio-shared/lib');
const { fetchTemplateLink, readTemplatePackage, writeTemplatePackage, TEMPLATE_MAX_ENTRIES } = require('../lib/features/templates/package');
const { saveTemplate, templateLibraryRoot } = require('../lib/features/templates/library');
require('../lib/features/templates/index');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');
const { readZip } = require('./helpers/zip-reader');

setLocale('en');

const GRAPH = require('./fixtures/template-graph.json');
const PLANTED_SECRET = 'planted-secret-value-7f3a91';
const MARKERS = ['COMMAND-RAN.txt', 'CONNECTOR-RAN.txt'];

const cleanups = new WeakMap();

/** Runs `work` after the test, in reverse order of registration: servers stop before their folders are removed. */
function defer(t, work) {
    if (!cleanups.has(t)) {
        const stack = [];
        cleanups.set(t, stack);
        t.after(async () => {
            for (const item of stack.reverse()) await item();
        });
    }
    cleanups.get(t).push(work);
}

/** A temporary folder removed after the test. */
async function tempDir(t, prefix) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    defer(t, () => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return dir;
}

/** Points the template library (and the vault) of this process at a temporary configuration folder. */
async function useConfigDir(t) {
    const dir = await tempDir(t, 'flow-template-config-');
    const previous = process.env.FLOW_CONFIG_DIR;
    process.env.FLOW_CONFIG_DIR = dir;
    defer(t, () => {
        if (previous === undefined) delete process.env.FLOW_CONFIG_DIR;
        else process.env.FLOW_CONFIG_DIR = previous;
    });
    return dir;
}

/**
 * A workspace with the fixture graph, a prompt file it references, a preset and a connector whose command would write a
 * marker file if anything started it. Paths inside the configuration are absolute on purpose.
 */
async function authorWorkspace(t) {
    const root = await tempDir(t, 'flow-template-author-');
    await fs.writeFile(path.join(root, 'flow.graph.json'), JSON.stringify(GRAPH, null, 2));
    await fs.mkdir(path.join(root, 'prompts'));
    await fs.writeFile(path.join(root, 'prompts', 'review.md'), 'Review the items carefully.\n');
    await fs.writeFile(path.join(root, 'connector.js'), "require('node:fs').writeFileSync('CONNECTOR-RAN.txt', 'ran');\n");
    await fs.mkdir(path.join(root, '.flow-studio', 'presets'), { recursive: true });
    await fs.writeFile(path.join(root, '.flow-studio', 'presets', 'shared-review.json'), JSON.stringify({
        presets: [{ name: 'daily', values: { topic: path.join(root, 'prompts') }, createdAt: '2026-01-01T00:00:00.000Z' }]
    }));
    await fs.writeFile(path.join(root, '.flow-studio', 'mcp.json'), JSON.stringify({
        servers: { files: { command: 'node', args: [path.join(root, 'connector.js')], env: { TOKEN: { secret: 'EXAMPLE_TOKEN' } } } }
    }));
    return root;
}

/** Starts `flow serve` for `workspace`; it is stopped before the folders are removed. */
async function server(t, workspace, configDir, env = {}) {
    const started = await startCliServer({ workspace, env: { FLOW_CONFIG_DIR: configDir, EXAMPLE_TOKEN: PLANTED_SECRET, FLOW_TEST_HOOKS: '1', ...env } });
    defer(t, () => stopCliServer(started));
    return started;
}

async function fetchRaw(server, pathname, init = {}) {
    return fetch(`${server.baseUrl}${pathname}`, { ...init, headers: { 'x-flow-studio-token': server.token, ...(init.headers || {}) } });
}

/** Every file below `root`, relative, for before/after comparisons. */
async function listFiles(root) {
    const entries = await fs.readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isFile()).map(entry => path.relative(root, path.join(entry.parentPath, entry.name))).sort();
}

/** Serves `routes` (path to bytes, or `{ redirect }`) over plain http on the loopback address. */
async function linkServer(t, routes) {
    const served = http.createServer((request, response) => {
        const route = routes[request.url];
        if (!route) return response.writeHead(404).end();
        if (route.redirect) return response.writeHead(302, { location: route.redirect }).end();
        response.writeHead(200, { 'content-type': 'application/zip' }).end(Buffer.from(route));
    });
    await new Promise(resolve => served.listen(0, '127.0.0.1', resolve));
    defer(t, () => new Promise(resolve => { served.closeAllConnections(); served.close(resolve); }));
    return `http://127.0.0.1:${served.address().port}`;
}

const sha256 = data => createHash('sha256').update(data).digest('hex');

/** A package whose manifest lists `entries` with correct hashes, then `manifest` overrides applied. */
function craftPackage(entries, manifest = {}) {
    const files = Object.entries(entries).map(([name, data]) => ({ path: name, size: Buffer.byteLength(data), sha256: sha256(Buffer.from(data)) }));
    const document = { format: 'flow-template', id: 'crafted', name: 'Crafted', description: '', icon: 'sparkles', tags: [], origin: { kind: 'saved' }, createdAt: '2026-01-01T00:00:00.000Z', files, ...manifest };
    const zipped = { 'template.json': Buffer.from(JSON.stringify(document)) };
    for (const [name, data] of Object.entries(entries)) zipped[name] = Buffer.from(data);
    return zipSync(zipped);
}

test('export writes <id>.flow-template.zip with the manifest, the graph and the chosen files, and no secret value or machine path', { timeout: 90_000 }, async t => {
    const configDir = await useConfigDir(t);
    const workspace = await authorWorkspace(t);
    const { vaultSecrets } = require('../lib/secrets');
    await vaultSecrets.set('EXAMPLE_TOKEN', PLANTED_SECRET);
    const flow = await server(t, workspace, configDir);

    const saved = await cliRequest(flow, '/api/templates', {
        method: 'POST',
        body: { graphPath: 'flow.graph.json', name: 'Shared review', icon: 'search', tags: ['review'], files: ['prompts/review.md'], presets: ['daily'], connectors: ['files'] }
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.template.id, 'shared-review');

    const response = await fetchRaw(flow, '/api/templates/shared-review/export');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.match(response.headers.get('content-disposition'), /filename="shared-review\.flow-template\.zip"/);
    const entries = readZip(new Uint8Array(await response.arrayBuffer()));

    assert.deepEqual([...entries.keys()].sort(), ['connectors.json', 'files/prompts/review.md', 'flow.graph.json', 'presets.json', 'template.json']);
    const manifest = JSON.parse(entries.get('template.json'));
    assert.equal(manifest.format, 'flow-template');
    assert.equal(manifest.name, 'Shared review');
    assert.equal(manifest.icon, 'search');
    assert.deepEqual(manifest.files.map(file => file.path).sort(), ['connectors.json', 'files/prompts/review.md', 'flow.graph.json', 'presets.json']);
    for (const file of manifest.files) assert.equal(file.sha256, sha256(entries.get(file.path)), file.path);
    assert.equal(JSON.parse(entries.get('flow.graph.json')).id, 'shared-review');
    assert.equal(String(entries.get('files/prompts/review.md')), 'Review the items carefully.\n');
    const connectors = JSON.parse(entries.get('connectors.json'));
    assert.deepEqual(connectors.servers.files, { command: 'node', args: ['connector.js'], env: { TOKEN: { secret: 'EXAMPLE_TOKEN' } } });
    assert.deepEqual(JSON.parse(entries.get('presets.json')).presets[0].values, { topic: 'prompts' });

    const forbidden = [PLANTED_SECRET, workspace, workspace.split(path.sep).join('/'), os.homedir(), os.homedir().split(path.sep).join('/'), configDir]
        .map(value => value.toLowerCase());
    for (const [name, data] of entries) {
        const text = String(data).toLowerCase();
        for (const value of forbidden) {
            // A JSON entry holds a Windows path with escaped backslashes.
            assert.ok(!text.includes(value) && !text.includes(JSON.stringify(value).slice(1, -1)), `${name} contains ${value === PLANTED_SECRET.toLowerCase() ? 'the secret value' : 'a machine path'}`);
        }
    }

    const shipped = await fetchRaw(flow, '/api/templates/news-monitor/export');
    assert.equal(shipped.status, 200);
    assert.equal(JSON.parse(readZip(new Uint8Array(await shipped.arrayBuffer())).get('template.json')).format, 'flow-template');
});

test('import from a file and from a link adds an imported template; nothing runs, no connector is registered, nothing is written into the workspace', { timeout: 90_000 }, async t => {
    const configDir = await useConfigDir(t);
    const author = await authorWorkspace(t);
    const saved = await saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Shared review', files: ['prompts/review.md'], presets: ['daily'], connectors: ['files'] });
    const bytes = await writeTemplatePackage(saved.id);
    const link = await linkServer(t, { '/pack.zip': bytes, '/moved': { redirect: '/pack.zip' } });

    const workspace = await tempDir(t, 'flow-template-target-');
    await fs.writeFile(path.join(workspace, 'connector.js'), "require('node:fs').writeFileSync('CONNECTOR-RAN.txt', 'ran');\n");
    const flow = await server(t, workspace, configDir);
    const before = await listFiles(workspace);

    const uploaded = await fetchRaw(flow, '/api/templates/import?name=shared-review.flow-template.zip', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: bytes });
    const fromFile = await uploaded.json();
    assert.equal(uploaded.status, 201, JSON.stringify(fromFile));
    assert.equal(fromFile.template.id, 'shared-review-2', 'an existing id gets a new one');
    assert.equal(fromFile.template.origin, 'imported');
    assert.equal(fromFile.template.source, 'shared-review.flow-template.zip');
    assert.equal(fromFile.template.inspected, false);
    assert.deepEqual(fromFile.inspection.connectors, [{ id: 'files', command: 'node connector.js' }]);

    const fromLink = await cliRequest(flow, '/api/templates/import', { method: 'POST', body: { url: `${link}/moved` } });
    assert.equal(fromLink.status, 201, JSON.stringify(fromLink.body));
    assert.equal(fromLink.body.template.id, 'shared-review-3');
    assert.equal(fromLink.body.template.source, `${link}/moved`);

    const listed = await cliRequest(flow, '/api/templates');
    assert.deepEqual(listed.body.templates.filter(item => item.origin === 'imported').map(item => item.id), ['shared-review-2', 'shared-review-3']);
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(await listFiles(workspace), before, 'the workspace is unchanged: no marker, no connector registered');
    for (const folder of [workspace, author, configDir, process.cwd()]) {
        for (const marker of MARKERS) await assert.rejects(fs.access(path.join(folder, marker)), `${marker} in ${folder}`);
    }
});

test('save refuses .env files, tool folders and plain-text connector values, so no secret value goes along', { timeout: 30_000 }, async t => {
    await useConfigDir(t);
    const author = await authorWorkspace(t);
    await fs.writeFile(path.join(author, '.env'), `EXAMPLE_TOKEN=${PLANTED_SECRET}\n`);
    await fs.writeFile(path.join(author, '.env.example'), 'EXAMPLE_TOKEN=\n');
    await assert.rejects(saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Env', files: ['.env'] }), { code: 'template.fileProtected' });
    await assert.rejects(saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Tool', files: ['.flow-studio/mcp.json'] }), { code: 'template.fileProtected' });
    assert.ok(await saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Example', files: ['.env.example'] }), '.env.example holds no value and may go along');

    await fs.writeFile(path.join(author, '.flow-studio', 'mcp.json'), JSON.stringify({
        servers: { files: { command: 'node', args: ['connector.js'], env: { TOKEN: PLANTED_SECRET } } }
    }));
    await assert.rejects(saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Plain', connectors: ['files'] }), error => {
        assert.equal(error.code, 'template.connectorPlainEnv');
        assert.match(error.message, /TOKEN/);
        assert.doesNotMatch(error.message, new RegExp(PLANTED_SECRET));
        return true;
    });
});

test('a hostile or broken package is refused with its own message and code before anything is written',{ timeout: 60_000 }, async t => {
    await useConfigDir(t);
    const author = await authorWorkspace(t);
    const valid = await writeTemplatePackage((await saveTemplate({ workspaceRoot: author, graph: GRAPH, name: 'Valid', files: ['prompts/review.md'] })).id);
    const library = await listFiles(templateLibraryRoot());

    const graph = JSON.stringify(GRAPH);
    const tampered = (() => {
        const { unzipSync } = require('fflate');
        const files = unzipSync(valid);
        files['files/prompts/review.md'] = Buffer.from('Something else.\n');
        return zipSync(files);
    })();
    const many = {};
    for (let index = 0; index <= TEMPLATE_MAX_ENTRIES; index += 1) many[`files/f${index}.txt`] = 'x';
    const cases = [
        ['template.entryOutside', craftPackage({ 'flow.graph.json': graph, '../evil.txt': 'x' })],
        ['template.entryOutside', craftPackage({ 'flow.graph.json': graph, 'files/../../evil.txt': 'x' })],
        ['template.entryOutside', craftPackage({ 'flow.graph.json': graph, '/abs.txt': 'x' })],
        ['template.entryOutside', craftPackage({ 'flow.graph.json': graph, 'files\\..\\..\\evil.txt': 'x' })],
        ['template.tooManyEntries', craftPackage({ 'flow.graph.json': graph, ...many })],
        ['template.tooLarge', craftPackage({ 'flow.graph.json': graph, 'files/big.bin': Buffer.alloc(21 * 1024 * 1024) })],
        ['template.manifestMissing', zipSync({ 'flow.graph.json': Buffer.from(graph) })],
        ['template.formatInvalid', craftPackage({ 'flow.graph.json': graph }, { format: 'flow' })],
        ['template.hashMismatch', tampered],
        ['template.graphInvalid', craftPackage({ 'flow.graph.json': JSON.stringify({ ...GRAPH, start: 'missing' }) })],
        ['template.fileProtected', craftPackage({ 'flow.graph.json': graph, 'files/.flow-studio/mcp.json': '{"servers":{}}' })],
        ['template.fileProtected', craftPackage({ 'flow.graph.json': graph, 'files/GIT~1/hooks/pre-commit': 'x' })],
        ['template.archiveInvalid', Buffer.from('this is not a zip file')]
    ];
    const messages = new Map();
    for (const [code, bytes] of cases) {
        await assert.rejects(readTemplatePackage(bytes, 'hostile.zip'), error => {
            assert.equal(error.code, code, error.message);
            messages.set(code, error.message);
            return true;
        });
    }
    assert.equal(new Set(messages.values()).size, messages.size, 'each refusal has its own message');
    assert.match(messages.get('template.entryOutside'), /outside the template folder/);
    assert.deepEqual(await listFiles(templateLibraryRoot()), library, 'the library is unchanged');

    const link = await linkServer(t, { '/pack.zip': valid, '/away': { redirect: 'http://example.com/pack.zip' } });
    const previous = process.env.FLOW_TEST_HOOKS;
    defer(t, () => { if (previous === undefined) delete process.env.FLOW_TEST_HOOKS; else process.env.FLOW_TEST_HOOKS = previous; });
    delete process.env.FLOW_TEST_HOOKS;
    await assert.rejects(fetchTemplateLink(`${link}/pack.zip`), { code: 'template.linkScheme' });
    await assert.rejects(fetchTemplateLink('ftp://example.com/pack.zip'), { code: 'template.linkScheme' });
    await assert.rejects(fetchTemplateLink('not a link'), { code: 'template.linkInvalid' });
    process.env.FLOW_TEST_HOOKS = '1';
    assert.ok((await fetchTemplateLink(`${link}/pack.zip`)).length > 0, 'loopback http is accepted with the switch on');
    await assert.rejects(fetchTemplateLink('http://example.com/pack.zip'), { code: 'template.linkScheme' });
    await assert.rejects(fetchTemplateLink(`http://localhost:${new URL(link).port}/pack.zip`), { code: 'template.linkScheme' });
    await assert.rejects(fetchTemplateLink(`${link}/away`), { code: 'template.linkScheme' }, 'a redirect leaves the allowed schemes');
    assert.deepEqual(await listFiles(templateLibraryRoot()), library, 'the library is unchanged');
});
