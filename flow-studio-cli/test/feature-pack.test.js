'use strict';

// `flow pack`: runtime bundle, icon pipeline, installer and portable (P2).
// Needs the CLI build (lib/), the Studio build and the host template (flow-studio-host release build); the runtime
// bundle is built here when lib/runtime is missing.

const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { after, before, test } = require('node:test');
const { setLocale } = require('../../flow-studio-shared/lib');

const cliDir = path.resolve(__dirname, '..');
const cliEntry = path.join(cliDir, 'lib', 'index.js');
const FAKE_SECRET = 'fake-pack-secret-7f3a9c1e5b2d';
const FAKE_PROVIDER_KEY = 'sk-fake-provider-0a1b2c3d4e5f';

setLocale('en');

let root;
let workspace;
let outDir;
let env;
let pack;
const produced = {};

function cli(args, extraEnv = {}) {
    return execFileSync(process.execPath, [cliEntry, ...args], { cwd: workspace, env: { ...env, ...extraEnv }, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

before(async () => {
    if (!existsSync(path.join(cliDir, 'lib', 'runtime', 'runtime.json'))) {
        execFileSync(process.execPath, [path.join(cliDir, 'scripts', 'build-runtime.mjs')], { stdio: 'inherit' });
    }
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-pack-'));
    workspace = path.join(root, 'workspace');
    outDir = path.join(root, 'dist');
    const config = path.join(root, 'config');
    const local = path.join(root, 'local');
    await Promise.all([workspace, config, local, path.join(root, 'roaming')].map(dir => fs.mkdir(dir, { recursive: true })));
    env = { ...process.env, FLOW_CONFIG_DIR: config, LOCALAPPDATA: local, APPDATA: path.join(root, 'roaming'), FLOW_LOCALE: 'en' };
    // The vault of this test lives in FLOW_CONFIG_DIR; set before the modules read it.
    process.env.FLOW_CONFIG_DIR = config;

    const { loadFlowTemplate } = require('../lib/features/templates/index');
    const graph = loadFlowTemplate('news-monitor', 'UTC');
    graph.nodes.find(node => node.id === 'start').input = {
        schema: { type: 'object', properties: { file: { type: 'string', 'x-flow-widget': 'file' } } }
    };
    await fs.writeFile(path.join(workspace, 'flow.graph.json'), `${JSON.stringify(graph, null, 2)}\n`);
    await fs.mkdir(path.join(workspace, '.flow-studio', 'data'), { recursive: true });
    await fs.writeFile(path.join(workspace, '.flow-studio', 'settings.json'), JSON.stringify({ telegram: { botSecret: 'TELEGRAM_BOT', chatId: '42' }, other: { token: FAKE_SECRET } }));
    new (require('node:sqlite').DatabaseSync)(path.join(workspace, '.flow-studio', 'data', 'flow.sqlite')).close();

    const { setSecret } = require('../lib/secrets');
    await setSecret('TELEGRAM_BOT', FAKE_SECRET);
    await setSecret('OPENAI_API_KEY', FAKE_PROVIDER_KEY);
    require('../lib/features/index');
    pack = {
        ...require('../lib/features/pack/index'),
        ...require('../lib/features/pack/icon'),
        ...require('../lib/features/pack/assemble'),
        ...require('../lib/features/pack/portability'),
        ...require('../lib/features/pack/manifest')
    };
});

after(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function hostResources(file) {
    const ResEdit = await require('resedit/cjs').load();
    const { host } = await pack.readPackage(file);
    const exe = ResEdit.NtExecutable.from(host, { ignoreCert: true });
    const resource = ResEdit.NtExecutableResource.from(exe);
    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resource.entries);
    const version = ResEdit.Resource.VersionInfo.fromEntries(resource.entries)[0];
    const language = version.getAllLanguagesForStringValues()[0];
    return { groups, strings: version.getStringValues(language) };
}

async function payloadFile(file, entryPath) {
    const bytes = await fs.readFile(file);
    const { manifest, payloadStart } = await pack.readPackage(file);
    const entry = manifest.files.find(item => item.path === entryPath);
    const stored = bytes.subarray(payloadStart + entry.offset, payloadStart + entry.offset + entry.length);
    return entry.compression === 'gzip' ? gunzipSync(stored) : stored;
}

function containsBytes(haystack, needle) {
    return [Buffer.from(needle, 'utf8'), Buffer.from(needle, 'utf16le')].some(pattern => haystack.includes(pattern));
}

test('an uploaded SVG is sanitized and a file that is not SVG is refused', async () => {
    const malicious = [
        '<?xml version="1.0"?>',
        '<!DOCTYPE svg [<!ENTITY ext SYSTEM "file:///c:/windows/win.ini">]>',
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" onload="alert(1)">',
        '<style>@import url(https://evil.example/a.css); @font-face { font-family: x; src: url(https://evil.example/f.woff) } .a { fill: url(https://evil.example/p.svg#x) }</style>',
        '<script>alert(2)</script>',
        '<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient><path id="p" d="M2 2h20v20H2z"/></defs>',
        '<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>',
        '<a href="javascript:alert(3)"><rect width="24" height="24" fill="url(#g)" onclick="alert(4)" style="stroke: url(http://evil.example/s)"/></a>',
        '<image xlink:href="https://evil.example/i.png" width="4" height="4"/>',
        '<use href="#p"/><use xlink:href="https://evil.example/u.svg#a"/>',
        '<set attributeName="href" to="javascript:alert(5)"/>',
        '</svg>'
    ].join('\n');
    const clean = pack.sanitizeSvg(malicious);
    for (const forbidden of ['<script', 'onload', 'onclick', 'foreignObject', 'javascript:', 'evil.example', '@import', '@font-face', '<set', 'ENTITY']) {
        assert.ok(!clean.includes(forbidden), `sanitized SVG still contains ${forbidden}: ${clean}`);
    }
    assert.match(clean, /<use href="#p"/);
    assert.match(clean, /fill="url\(#g\)"/);
    const [image] = await pack.rasterizeIcon(clean, [32]);
    assert.equal(image.png.subarray(1, 4).toString('ascii'), 'PNG');

    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    for (const notSvg of [png, '<html><body>hi</body></html>', 'plain text', '<svg><unclosed></svg>']) {
        assert.throws(() => pack.sanitizeSvg(notSvg), /not an SVG image/);
    }
    assert.throws(() => pack.parsePackOptions({ name: 'X', icon: path.join(workspace, 'missing.svg') }, path.join(workspace, 'flow.graph.json'), workspace), /does not exist/);
});

test('a library icon becomes an .ico with five sizes', async () => {
    const icons = pack.loadLibraryIcons();
    assert.ok(Object.keys(icons).length >= 50 && icons.rss && icons.newspaper);
    for (const shape of pack.PACK_ICON_SHAPES) {
        const { svg, ico } = await pack.buildIco({ kind: 'library', id: 'newspaper', color: 3, shape });
        assert.match(svg, /#22C55E/);
        assert.deepEqual(pack.icoSizes(ico), [16, 24, 32, 48, 256]);
    }
    assert.throws(() => pack.renderLibraryIconSvg({ id: 'nope', color: 0, shape: 'rounded' }), /not in the icon library/);
    assert.throws(() => pack.renderLibraryIconSvg({ id: 'rss', color: 10, shape: 'rounded' }), /palette index/);
});

test('a graph with a codex runner gets a portability warning', async () => {
    const graph = {
        format: 'flow', id: 'g', name: 'g', start: 'a', edges: [],
        nodes: [
            { id: 'a', type: 'agent', label: 'A', provider: { providerId: 'codex', modelId: 'gpt-5' }, next: 'b' },
            { id: 'b', type: 'agent', label: 'B', provider: { providerId: 'openai', modelId: 'gpt-5-mini' }, next: 'c' },
            { id: 'c', type: 'mcp', label: 'C', mcp: { server: 'files', tool: 'read', permission: 'read', outputPath: 'x' } }
        ]
    };
    const report = pack.portabilityReport(graph, { files: { command: 'npx', args: ['-y', 'some-server'] } });
    assert.equal(report.portable, false);
    const codex = report.items.find(item => item.code === 'runner-native');
    assert.equal(codex.nodeId, 'a');
    assert.match(codex.message, /codex/);
    assert.match(codex.suggestion, /API profile/);
    assert.ok(!report.items.some(item => item.nodeId === 'b'));
    assert.match(report.items.find(item => item.code === 'mcp-runtime').suggestion, /Node\.js/);

    assert.equal(pack.portabilityReport({ ...graph, nodes: [graph.nodes[1]] }).portable, true);
    const secrets = await pack.requiredSecrets({ ...graph, nodes: [graph.nodes[1]] }, workspace);
    assert.deepEqual(secrets.map(secret => secret.name), ['OPENAI_API_KEY']);
});

test('a dry run with --home-screen carries the home screen and sets home in the manifest', async () => {
    const recipe = {
        jgenui: 1, kind: 'dashboard', catalog: 'jgenui-base@0.1.0', title: 'News today',
        params: { file: { type: 'text', default: '' } },
        data: { items: { source: 'flow-last-run', query: { language: 'state-path', text: 'news.items' } } },
        surface: {
            components: [
                { id: 'root', component: 'DashboardGrid', children: ['file', 'latest'] },
                { id: 'file', component: 'TextField', label: 'File', value: { '@path': '/params/file' } },
                { id: 'latest', component: 'DataTable', title: 'Latest news', data: 'items' }
            ]
        }
    };
    await fs.writeFile(path.join(workspace, 'home.json'), JSON.stringify({ recipe }));
    const result = JSON.parse(cli(['pack', 'flow.graph.json', '--name', 'News Home', '--home-screen', 'home.json', '--portable', '--out', outDir, '--dry-run', '--json']));
    assert.equal(result.dryRun, true);
    assert.ok(result.files.includes('workspace/.flow-studio/app/home.json'), JSON.stringify(result.files));
    assert.equal(result.manifest.options.home, true);
    assert.match(result.command, /--home-screen home\.json/);
    const plain = JSON.parse(cli(['pack', 'flow.graph.json', '--name', 'News Home', '--portable', '--out', outDir, '--dry-run', '--json']));
    assert.equal(plain.manifest.options.home, undefined, 'a package without a home screen keeps its manifest');
    assert.ok(!plain.files.some(file => file.includes('app/home.json')));

    await fs.writeFile(path.join(workspace, 'home.json'), JSON.stringify({ recipe: { ...recipe, data: { items: { source: 'warehouse', query: { language: 'sql', text: 'x' } } } } }));
    assert.throws(() => cli(['pack', 'flow.graph.json', '--name', 'News Home', '--home-screen', 'home.json', '--portable', '--out', outDir, '--dry-run', '--json'], { FLOW_LOCALE: 'en' }), /flow-last-run/);
    await fs.rm(path.join(workspace, 'home.json'));
});

test('flow pack --portable produces an embedded app whose runtime runs without Node', async t => {
    const output = cli(['pack', 'flow.graph.json', '--name', 'News Monitor', '--icon', 'newspaper', '--color', '2', '--shape', 'circle',
        '--portable', '--autostart', '--context-menu', '.pdf,txt', '--data', 'copy', '--out', outDir, '--json']);
    const result = JSON.parse(output);
    const file = path.join(outDir, 'News Monitor.exe');
    assert.equal(result.file, file);
    produced.portable = file;
    const { manifest } = await pack.readPackage(file);
    assert.equal(manifest.format, 1);
    assert.equal(manifest.output, 'portable');
    assert.deepEqual(manifest.app, { id: 'news-monitor', name: 'News Monitor', version: '1.0.0', publisher: '', color: 'FF14B8A6' });
    assert.equal(manifest.runtime.mode, 'embedded');
    assert.equal(manifest.runtime.entry, 'flow.exe');
    assert.equal(manifest.runtime.minVersion, manifest.flowVersion);
    assert.equal(manifest.graph, 'flow.graph.json');
    assert.deepEqual(manifest.options, { autostart: true, tray: true, notify: true, contextMenu: ['.pdf', '.txt'], contextMenuField: 'file', panel: 'edit', desktopShortcut: true });
    assert.deepEqual(manifest.secrets.map(secret => secret.name), ['TELEGRAM_BOT']);
    const runtimeEntry = manifest.files.find(entry => entry.path === 'runtime/flow.exe');
    assert.equal(runtimeEntry.compression, 'none');
    assert.deepEqual(manifest.files.map(entry => entry.path).sort(), [
        'runtime/flow.exe', 'workspace/.flow-studio/data/flow.sqlite', 'workspace/.flow-studio/settings.json', 'workspace/flow.graph.json'
    ]);
    const settings = JSON.parse((await payloadFile(file, 'workspace/.flow-studio/settings.json')).toString('utf8'));
    assert.deepEqual(settings, { telegram: { botSecret: 'TELEGRAM_BOT', chatId: '42' } });
    assert.ok(result.report.items.some(item => item.code === 'runner-default'), 'agent nodes without a profile are reported');

    const { groups, strings } = await hostResources(file);
    assert.ok(groups.length >= 1);
    for (const group of groups) assert.deepEqual(group.icons.map(icon => icon.width || 256).sort((a, b) => a - b), [16, 24, 32, 48, 256]);
    assert.equal(strings.ProductName, 'News Monitor');
    assert.equal(strings.FileDescription, 'News Monitor');
    t.diagnostic(`portable: ${result.size} bytes`);

    // The runtime runs from a folder without Node on PATH.
    const runtimeDir = path.join(root, 'runtime-check');
    await fs.mkdir(runtimeDir, { recursive: true });
    const runtimeExe = path.join(runtimeDir, 'flow.exe');
    await fs.writeFile(runtimeExe, await payloadFile(file, 'runtime/flow.exe'));
    const isolated = { ...env, PATH: `${process.env.SystemRoot}\\System32`, Path: undefined };
    delete isolated.Path;
    assert.equal(execFileSync(runtimeExe, ['--version'], { env: isolated, encoding: 'utf8', windowsHide: true }).trim(), `flow ${manifest.flowVersion}`);
    const templates = JSON.parse(execFileSync(runtimeExe, ['templates', '--json'], { env: isolated, encoding: 'utf8', windowsHide: true, cwd: runtimeDir }));
    assert.ok(JSON.stringify(templates).includes('news-monitor'), 'the bundled templates are found');
    await checkDocuments(runtimeExe, isolated, runtimeDir);
    await checkServe(runtimeExe, isolated, runtimeDir);

    // The packed app's own self-test: the host unpacks the runtime, runs the flow simulated and answers its dialog.
    const report = path.join(root, 'self-test.json');
    spawnSync(file, ['--self-test'], { env: { ...isolated, FLOW_HOST_SELF_TEST_OUT: report, FLOW_HOST_TOAST: '0' }, windowsHide: true, stdio: 'ignore', timeout: 180_000 });
    const selfTest = JSON.parse(await fs.readFile(report, 'utf8'));
    assert.equal(selfTest.ok, true, JSON.stringify(selfTest));
    assert.equal(selfTest.status, 'completed');
    assert.equal(selfTest.dialogsAnswered, 1);
});

/** The documents round trip inside the packed runtime: a PDF read (pdf.js and its worker) and Markdown written as a PDF. */
async function checkDocuments(runtimeExe, environment, cwd) {
    const fixtures = path.join(__dirname, 'fixtures', 'documents');
    for (const name of ['invoice.pdf', 'notes.md']) await fs.copyFile(path.join(fixtures, name), path.join(cwd, name));
    const run = args => spawnSync(runtimeExe, args, { cwd, env: environment, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    const read = run(['documents', 'read', 'invoice.pdf', '--json']);
    assert.equal(read.status, 0, read.stderr || read.stdout);
    const answer = JSON.parse(read.stdout);
    assert.equal(answer.ok, true);
    assert.equal(answer.document.format, 'pdf');
    assert.equal(answer.document.pages.length, 2);
    const converted = run(['documents', 'convert', 'notes.md', '--to', 'pdf', '--json']);
    assert.equal(converted.status, 0, converted.stderr || converted.stdout);
    assert.equal(JSON.parse(converted.stdout).written.path, 'notes.pdf');
    assert.equal((await fs.readFile(path.join(cwd, 'notes.pdf'))).subarray(0, 5).toString('ascii'), '%PDF-');
    const back = JSON.parse(run(['documents', 'read', 'notes.pdf', '--json']).stdout);
    assert.ok(back.document.text.length > 0, 'the written PDF reads back as text');
}

test('a portable app packed with a home screen answers its self-test with homeScreen', async () => {
    const recipe = {
        jgenui: 1, kind: 'dashboard', catalog: 'jgenui-base@0.1.0', title: 'News today',
        data: { items: { source: 'flow-last-run', query: { language: 'state-path', text: 'news.items' } } },
        surface: {
            components: [
                { id: 'root', component: 'DashboardGrid', children: ['latest'] },
                { id: 'latest', component: 'DataTable', title: 'Latest news', data: 'items' }
            ]
        }
    };
    await fs.writeFile(path.join(workspace, 'home.json'), JSON.stringify({ recipe }));
    const result = JSON.parse(cli(['pack', 'flow.graph.json', '--name', 'News Home', '--icon', 'newspaper', '--home-screen', 'home.json', '--portable', '--out', outDir, '--json']));
    await fs.rm(path.join(workspace, 'home.json'));
    produced.home = result.file;
    const { manifest } = await pack.readPackage(result.file);
    assert.equal(manifest.options.home, true);
    assert.ok(manifest.files.some(entry => entry.path === 'workspace/.flow-studio/app/home.json'));

    const isolated = { ...env, PATH: `${process.env.SystemRoot}\\System32` };
    delete isolated.Path;
    const report = path.join(root, 'self-test-home.json');
    spawnSync(result.file, ['--self-test'], { env: { ...isolated, FLOW_HOST_SELF_TEST_OUT: report, FLOW_HOST_TOAST: '0' }, windowsHide: true, stdio: 'ignore', timeout: 180_000 });
    const selfTest = JSON.parse(await fs.readFile(report, 'utf8'));
    assert.equal(selfTest.ok, true, JSON.stringify(selfTest));
    assert.equal(selfTest.status, 'completed');
    assert.equal(selfTest.homeScreen, 'News today');
});

async function checkServe(runtimeExe, environment, cwd) {
    const port = await new Promise(resolve => {
        const probe = http.createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
    });
    const token = 'pack-test-token';
    await fs.copyFile(path.join(workspace, 'flow.graph.json'), path.join(cwd, 'flow.graph.json'));
    const child = spawn(runtimeExe, ['serve', 'flow.graph.json', '--port', String(port), '--token', token, '--simulate'], { cwd, env: environment, windowsHide: true, stdio: 'ignore' });
    try {
        const get = pathname => new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port, path: pathname, headers: { 'x-flow-studio-token': token } }, response => {
                let body = '';
                response.on('data', chunk => { body += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, body }));
            }).on('error', reject);
        });
        const deadline = Date.now() + 30_000;
        let health;
        while (!health) {
            health = await get('/api/health').catch(() => undefined);
            if (!health && Date.now() > deadline) throw new Error('the packed runtime did not serve /api/health');
            if (!health) await new Promise(resolve => setTimeout(resolve, 200));
        }
        assert.equal(health.status, 200);
        const index = await get('/');
        assert.equal(index.status, 200);
        assert.match(index.body, /<div id="root"|<!doctype html>/i);
    } finally {
        child.kill();
    }
}

test('POST /api/pack produces shared and embedded installers; the shared app part stays under 15 MB', async t => {
    const { createFeatureContext } = require('../lib/features/index');
    const feature = createFeatureContext(workspace, {});
    const call = async body => {
        let reply;
        for (const route of pack.packFeature.routes) {
            const handled = await route({ method: 'POST', pathname: '/api/pack', graphPath: path.join(workspace, 'flow.graph.json'), feature, sendJson: (status, payload) => { reply = { status, payload }; }, body: async () => body });
            if (handled) return reply;
        }
        throw new Error('no route answered');
    };

    const dry = await call({ name: 'News Monitor', icon: 'rss', color: 5, shape: 'square', output: 'installer', dryRun: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.payload));
    assert.equal(dry.payload.dryRun, true);
    assert.equal(dry.payload.manifest.runtime.mode, 'shared');
    assert.match(dry.payload.command, /^flow pack flow\.graph\.json --name "News Monitor" --icon rss --color 5 --shape square --installer --runtime shared/);
    assert.match(dry.payload.iconSvg, /^<svg /);
    assert.ok(!existsSync(path.join(workspace, 'dist')), 'a dry run writes nothing');

    const refused = await call({ name: 'News Monitor', iconSvg: '<html></html>', output: 'installer' });
    assert.equal(refused.status, 400);
    assert.match(refused.payload.error, /not an SVG image/);
    assert.equal((await call({ name: 'X', graph: '../outside.graph.json' })).status, 400);
    assert.equal((await call({ name: 'X', output: 'portable', runtime: 'shared' })).status, 400);

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#0af" onclick="x()"/></svg>';
    const shared = await call({ name: 'News Monitor', iconSvg: svg, installer: true, runtime: 'shared', out: outDir, appVersion: '2.1.0', publisher: 'Flow tests' });
    assert.equal(shared.status, 200, JSON.stringify(shared.payload));
    const embedded = await call({ name: 'News Monitor Embedded', icon: 'bell', installer: true, runtime: 'embedded', out: outDir });
    assert.equal(embedded.status, 200, JSON.stringify(embedded.payload));
    produced.shared = shared.payload.file;
    produced.embedded = embedded.payload.file;
    assert.equal(path.basename(shared.payload.file), 'News Monitor Setup.exe');

    const sharedManifest = (await pack.readPackage(shared.payload.file)).manifest;
    assert.equal(sharedManifest.output, 'installer');
    assert.equal(sharedManifest.runtime.mode, 'shared');
    assert.equal(sharedManifest.app.version, '2.1.0');
    assert.equal(sharedManifest.files.find(entry => entry.path === 'runtime/flow.exe').compression, 'gzip');
    assert.ok(!sharedManifest.files.some(entry => entry.path.includes('data/flow.sqlite')), '--data empty leaves the collections out');
    const embeddedManifest = (await pack.readPackage(embedded.payload.file)).manifest;
    assert.equal(embeddedManifest.runtime.mode, 'embedded');
    assert.equal(embeddedManifest.files.find(entry => entry.path === 'runtime/flow.exe').compression, 'none');
    const { strings } = await hostResources(shared.payload.file);
    assert.equal(strings.CompanyName, 'Flow tests');
    assert.equal(strings.ProductVersion, '2.1.0');

    const runtimeBytes = await payloadFile(shared.payload.file, 'runtime/flow.exe');
    // Each pack assembles its own runtime; the V8 code cache makes the bytes differ slightly between two builds.
    const embeddedRuntime = await payloadFile(embedded.payload.file, 'runtime/flow.exe');
    for (const exe of [runtimeBytes, embeddedRuntime]) assert.equal(exe.subarray(0, 2).toString('ascii'), 'MZ');
    assert.ok(Math.abs(runtimeBytes.length - embeddedRuntime.length) < runtimeBytes.length / 100, 'both modes carry the same runtime');

    const mb = bytes => (bytes / 1024 / 1024).toFixed(1);
    const sizes = {
        sharedInstaller: shared.payload.size, sharedAppPart: shared.payload.appSize, sharedCompressedRuntime: shared.payload.runtimeSize,
        embeddedInstaller: embedded.payload.size, runtime: runtimeBytes.length
    };
    t.diagnostic(`sizes (MB): shared installer ${mb(sizes.sharedInstaller)} = app part ${mb(sizes.sharedAppPart)} + compressed runtime ${mb(sizes.sharedCompressedRuntime)}; embedded installer ${mb(sizes.embeddedInstaller)}; runtime ${mb(sizes.runtime)}`);
    assert.ok(sizes.sharedAppPart < 15 * 1024 * 1024, `shared app part is ${mb(sizes.sharedAppPart)} MB`);
    assert.ok(sizes.sharedCompressedRuntime < sizes.runtime);
    assert.ok(sizes.embeddedInstaller > sizes.runtime);
});

test('no vault value appears in the produced files', async () => {
    const files = Object.values(produced);
    assert.equal(files.length, 4, 'portable, home screen, shared and embedded apps were produced');
    for (const file of files) {
        const bytes = await fs.readFile(file);
        const { manifest, payloadStart } = await pack.readPackage(file);
        const unpacked = manifest.files.filter(entry => entry.compression === 'gzip')
            .map(entry => gunzipSync(bytes.subarray(payloadStart + entry.offset, payloadStart + entry.offset + entry.length)));
        for (const secret of [FAKE_SECRET, FAKE_PROVIDER_KEY]) {
            assert.ok(!containsBytes(bytes, secret), `${path.basename(file)} contains a vault value`);
            for (const data of unpacked) assert.ok(!containsBytes(data, secret), `${path.basename(file)} carries a vault value compressed`);
        }
    }
});
