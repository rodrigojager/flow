'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');

// The template library of this process lives in a temporary configuration folder, never the user's.
const CONFIG_DIR = mkdtempSync(path.join(os.tmpdir(), 'flow-templates-config-'));
process.env.FLOW_CONFIG_DIR = CONFIG_DIR;
after(() => rmSync(CONFIG_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const { compileRuleSet, setLocale, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
const { createFeatureContext } = require('../lib/features/index');
const { closeDataServices } = require('../lib/features/data/index');
const { dialogFeature, stopDialogChannels } = require('../lib/features/dialog/index');
const { FLOW_TEMPLATE_IDS, listFlowTemplates, loadFlowTemplate, templatesFeature } = require('../lib/features/templates/index');
const { createLaunchBuilder } = require('../lib/launch');
const { FlowStudioRunManager } = require('../lib/run-manager');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { createFlowStudioCli } = require('../lib/cli');
const { readTemplatePackage, writeTemplatePackage } = require('../lib/features/templates/package');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');
const { readZip } = require('./helpers/zip-reader');

setLocale('en');

/** A temporary workspace; its data store and dialog channels are closed before it is deleted (Windows locks open files). */
async function tempDir(t, prefix) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    t.after(async () => {
        closeDataServices();
        await stopDialogChannels(dir);
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    return dir;
}

/** Calls the first route of `feature` that answers, as the HTTP handler does after the token check. */
async function callRoute(feature, request, extra = {}) {
    let reply;
    for (const route of feature.routes) {
        const handled = await route({
            method: request.method, pathname: request.pathname, graphPath: '', ...extra,
            sendJson: (status, body) => { reply = { status, body }; }, body: async () => request.body
        });
        if (handled) return reply;
    }
    throw new Error(`no route answered ${request.method} ${request.pathname}`);
}

async function until(check, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

/**
 * A `flow serve --simulate` workspace: the real launch builder and services, except the network and notification
 * services, so RSS, HTTP and Notify use their deterministic simulated output and nothing leaves the machine.
 */
async function simulatedServer(t) {
    const root = await tempDir(t, 'flow-templates-');
    const options = { simulate: true };
    const store = new FlowStudioFileRunStore(path.join(root, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const builder = createLaunchBuilder({ workspaceRoot: root, graphPath: path.join(root, 'flow.graph.json'), options });
    const launch = {
        ...builder,
        workspaceRoot: root, graphPath: builder.graphPath, feature: builder.feature,
        build: async (graph, body) => {
            const built = await builder.build(graph, body);
            const { http: _http, rss: _rss, notify: _notify, ...services } = built.services;
            return { ...built, services };
        }
    };
    return { root, options, manager, launch, feature: createFeatureContext(root, options) };
}

/** Starts a run and answers every dialog it opens through `POST /api/runs/{id}/answer`, choosing `actions` in order. */
async function runAnsweringDialogs(server, graph, input, actions) {
    const run = await server.manager.start(await server.launch.build(graph, { input }));
    const answered = [];
    for (;;) {
        const record = await until(async () => {
            const current = await server.manager.status(run.id);
            return ['waiting', 'completed', 'failed', 'cancelled'].includes(current.status) ? current : undefined;
        }, 60_000, `run ${graph.id}`);
        if (record.status !== 'waiting') return { record, answered };
        assert.equal(record.result.waiting.kind, 'dialog', JSON.stringify(record.result.waiting));
        const action = actions[answered.length] || 'approve';
        const reply = await callRoute(dialogFeature, { method: 'POST', pathname: `/api/runs/${run.id}/answer`, body: { action, data: { comment: action === 'redo' ? 'Shorter, please.' : '' }, channel: 'studio' } },
            { manager: server.manager, launch: server.launch, feature: server.feature });
        assert.equal(reply.status, 202, JSON.stringify(reply.body));
        answered.push({ nodeId: record.result.waiting.nodeId, action });
        await until(async () => (await server.manager.status(run.id)).status !== 'waiting' || undefined, 30_000, 'the resume');
    }
}

test('GET /api/templates lists the three templates; each validates in English and pt-BR', async () => {
    const reply = await callRoute(templatesFeature, { method: 'GET', pathname: '/api/templates' });
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body.templates.map(template => template.id), [...FLOW_TEMPLATE_IDS]);
    assert.deepEqual(reply.body.templates.map(template => template.inputKind), ['one-click', 'form', 'one-click']);
    assert.deepEqual(reply.body.templates.map(template => template.scheduled), [true, false, false]);
    try {
        for (const language of ['en', 'pt-BR']) {
            setLocale(language);
            for (const template of listFlowTemplates()) {
                const validation = validateFlowStudioGraph(template.graph);
                assert.equal(validation.valid, true, `${language} ${template.id}: ${JSON.stringify(validation.errors)}`);
                assert.deepEqual(validation.warnings.filter(issue => issue.code !== 'node.runner.default'), [], `${language} ${template.id}`);
                assert.doesNotMatch(JSON.stringify(template.graph), /\$t\{|templates\./, `${language} ${template.id} has an unresolved message`);
            }
        }
        assert.equal(loadFlowTemplate('news-monitor').name, 'Monitor de notícias');
    } finally {
        setLocale('en');
    }
    const news = loadFlowTemplate('news-monitor', 'Europe/Lisbon');
    assert.equal(news.triggers[0].schedule.tz, 'Europe/Lisbon');
    assert.deepEqual(news.triggers[0].schedule.window, { from: '06:00', to: '23:00' });
    assert.ok(news.permissions.allow.includes('tool:network'));
    assert.deepEqual(news.permissions.networkHosts, ['feeds.bbci.co.uk', 'rss.nytimes.com', 'www.theguardian.com']);
    const router = news.nodes.find(node => node.id === 'has-news');
    assert.equal(router.condition, compileRuleSet(router.rules));
});

test('each template runs simulated to completion with its dialogs answered through the API', { timeout: 180_000 }, async t => {
    const server = await simulatedServer(t);

    const news = await runAnsweringDialogs(server, loadFlowTemplate('news-monitor'), {}, ['approve']);
    assert.equal(news.record.status, 'completed', news.record.error);
    assert.deepEqual(news.answered, [{ nodeId: 'review', action: 'approve' }]);
    const newsContext = news.record.result.finalContext;
    assert.equal(newsContext.news.fresh.length, 3, 'the simulated feed items are all new');
    assert.equal(newsContext.news.summaries.results.length, 3);
    assert.equal(newsContext.review.answer.action, 'approve');
    assert.ok(news.record.events.some(event => event.nodeId === 'save' && event.kind === 'node.success'), 'the articles are stored');
    assert.ok(news.record.events.some(event => event.nodeId === 'done'));

    const again = await runAnsweringDialogs(server, loadFlowTemplate('news-monitor'), {}, []);
    assert.equal(again.record.status, 'completed', again.record.error);
    assert.deepEqual(again.answered, [], 'a second run finds no news and asks nothing');
    assert.ok(again.record.events.some(event => event.nodeId === 'no-news'));

    const notes = await runAnsweringDialogs(server, loadFlowTemplate('pdf-study-notes'), { pdf: 'books/chapter-1.pdf' }, ['redo', 'approve']);
    assert.equal(notes.record.status, 'completed', notes.record.error);
    assert.deepEqual(notes.answered.map(item => item.action), ['redo', 'approve']);
    assert.equal(notes.record.result.finalContext.study.pdf, 'books/chapter-1.pdf');
    assert.ok(notes.record.result.finalContext.study.final, 'the notes are written');

    const code = await runAnsweringDialogs(server, loadFlowTemplate('code-change-review'), { repository: '.' }, ['approve']);
    assert.equal(code.record.status, 'completed', code.record.error);
    assert.ok(code.record.result.finalContext.review.findings.results.length >= 1);
    assert.ok(code.record.result.finalContext.review.report, 'the report is written');

    const discarded = await runAnsweringDialogs(server, loadFlowTemplate('code-change-review'), {}, ['discard']);
    assert.equal(discarded.record.status, 'completed', discarded.record.error);
    assert.ok(discarded.record.events.some(event => event.nodeId === 'discarded'));
    assert.equal(discarded.record.result.finalContext.review.report, undefined);
});

test('flow template <id> creates the graph in the workspace and never overwrites it; other names build the sample flow', async t => {
    const workspace = await tempDir(t, 'flow-template-cli-');
    const writes = [];
    const write = process.stdout.write;
    process.stdout.write = chunk => { writes.push(String(chunk)); return true; };
    try {
        await createFlowStudioCli(['template', 'news-monitor', '--workspace', workspace]);
        await assert.rejects(createFlowStudioCli(['template', 'news-monitor', '--workspace', workspace]), /already exists/);
        await createFlowStudioCli(['template', 'pdf-study-notes', 'study/notes.graph.json', '--workspace', workspace]);
        await createFlowStudioCli(['template', 'My flow']);
        await createFlowStudioCli(['template', 'My flow', 'out.graph.json', '--workspace', workspace]);
        await assert.rejects(createFlowStudioCli(['template', 'My flow', 'out.graph.json', '--workspace', workspace]), /already exists/);
        await createFlowStudioCli(['templates', '--json']);
    } finally {
        process.stdout.write = write;
    }
    const created = JSON.parse(await fs.readFile(path.join(workspace, 'news-monitor.graph.json'), 'utf-8'));
    assert.equal(created.id, 'news-monitor');
    assert.equal(created.triggers[0].schedule.tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(validateFlowStudioGraph(created).valid, true);
    assert.equal(JSON.parse(await fs.readFile(path.join(workspace, 'study', 'notes.graph.json'), 'utf-8')).id, 'pdf-study-notes');
    assert.match(writes[0], /Created "News monitor" from the template news-monitor/);
    const blank = JSON.parse(writes.find(chunk => chunk.includes('"My flow"')));
    assert.equal(blank.name, 'My flow');
    assert.equal(blank.description, 'Multi-agent flow with routing, parallel branches, a gate, a safe loop and a reusable review.');
    const saved = JSON.parse(await fs.readFile(path.join(workspace, 'out.graph.json'), 'utf-8'));
    assert.equal(saved.name, 'My flow');
    assert.equal(validateFlowStudioGraph(saved).valid, true);
    assert.ok(writes.some(chunk => /Sample flow "My flow" saved to .*out\.graph\.json/.test(chunk)));
    const listed = JSON.parse(writes[writes.length - 1]);
    assert.deepEqual(listed.map(item => item.id), [...FLOW_TEMPLATE_IDS]);
    assert.equal(listed[0].graph, undefined);
});

test('the whole template command lives in the templates feature', () => {
    const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'cli.ts'), 'utf-8');
    assert.doesNotMatch(source, /case 'template'/);
    assert.doesNotMatch(source, /Novo fluxo|runTemplateCommand/);
    assert.equal(typeof templatesFeature.commands.template, 'function');
    assert.equal(typeof templatesFeature.commands.templates, 'function');
});

test('GET /api/template answers the sample flow in the request language; the missing graph file uses the process language', { timeout: 60_000 }, async t => {
    // The server is stopped before its workspace is deleted: Windows keeps the files of a running process locked.
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-template-language-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    let server;
    t.after(async () => {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: 'pt-BR' } });
    const english = await cliRequest(server, '/api/template?name=Language', { headers: { 'accept-language': 'en' } });
    assert.equal(english.status, 200);
    assert.equal(english.body.name, 'Language');
    assert.equal(english.body.description, 'Multi-agent flow with routing, parallel branches, a gate, a safe loop and a reusable review.');
    assert.equal(english.body.nodes.find(node => node.id === 'planejador').label, 'Plan');
    assert.equal(validateFlowStudioGraph(english.body).valid, true);
    const portuguese = await cliRequest(server, '/api/template');
    assert.equal(portuguese.body.name, 'Novo fluxo');
    assert.equal(portuguese.body.nodes.find(node => node.id === 'planejador').label, 'Planejar');
    const written = JSON.parse(await fs.readFile(graphPath, 'utf-8'));
    assert.equal(written.name, 'Novo fluxo');
});

test('POST /api/rules/compile and POST /api/explain', async t => {
    const compiled = await callRoute(templatesFeature, { method: 'POST', pathname: '/api/rules/compile', body: { rules: { combine: 'all', items: [{ path: 'news.fresh', op: 'lengthGt', value: 0 }] } } });
    assert.equal(compiled.status, 200);
    assert.equal(compiled.body.condition, compileRuleSet({ combine: 'all', items: [{ path: 'news.fresh', op: 'lengthGt', value: 0 }] }));
    const graph = loadFlowTemplate('news-monitor');
    const stale = { ...graph, nodes: graph.nodes.map(node => node.id === 'has-news' ? { ...node, condition: undefined } : node) };
    const saved = await callRoute(templatesFeature, { method: 'POST', pathname: '/api/rules/compile', body: { graph: stale } });
    assert.equal(saved.body.graph.nodes.find(node => node.id === 'has-news').condition, graph.nodes.find(node => node.id === 'has-news').condition);
    const invalid = await callRoute(templatesFeature, { method: 'POST', pathname: '/api/rules/compile', body: { rules: { combine: 'all', items: [{ path: 'constructor', op: 'exists' }] } } });
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error, /not a state path/);
    assert.equal((await callRoute(templatesFeature, { method: 'POST', pathname: '/api/rules/compile', body: {} })).status, 400);

    const root = await tempDir(t, 'flow-explain-');
    const feature = createFeatureContext(root, { simulate: true });
    const explained = await callRoute(templatesFeature, { method: 'POST', pathname: '/api/explain', body: { graph } }, { feature });
    assert.equal(explained.status, 200);
    assert.equal(explained.body.source, 'outline');
    assert.match(explained.body.text, /^News monitor\n/);
    assert.match(explained.body.text, /It stops to ask you at: Review the bulletin\./);
    const graphPath = path.join(root, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(loadFlowTemplate('code-change-review')));
    const fromFile = await callRoute(templatesFeature, { method: 'POST', pathname: '/api/explain', body: {} }, { feature, graphPath });
    assert.match(fromFile.body.text, /runs the program "git diff --no-color --no-ext-diff"/);
    assert.equal((await callRoute(templatesFeature, { method: 'POST', pathname: '/api/explain', body: {} }, { feature })).status, 400);
});

const TEMPLATE_GRAPH = require('./fixtures/template-graph.json');
const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');

/**
 * A workspace with a graph that references a prompt file, another file it does not reference, an input preset and a
 * connector whose command would write a marker file if anything started it.
 */
async function authorWorkspace(t) {
    const root = await tempDir(t, 'flow-template-author-');
    await fs.writeFile(path.join(root, 'flow.graph.json'), JSON.stringify(TEMPLATE_GRAPH, null, 2));
    await fs.mkdir(path.join(root, 'prompts'));
    await fs.writeFile(path.join(root, 'prompts', 'review.md'), 'Review the items carefully.\n');
    await fs.mkdir(path.join(root, 'notes'));
    await fs.writeFile(path.join(root, 'notes', 'extra.txt'), 'Not referenced.\n');
    await fs.writeFile(path.join(root, 'connector.js'), "require('node:fs').writeFileSync('CONNECTOR-RAN.txt', 'ran');\n");
    await fs.mkdir(path.join(root, '.flow-studio', 'presets'), { recursive: true });
    await fs.writeFile(path.join(root, '.flow-studio', 'presets', 'shared-review.json'), JSON.stringify({ presets: [{ name: 'daily', values: { topic: 'news' }, createdAt: '2026-01-01T00:00:00.000Z' }] }));
    await fs.writeFile(path.join(root, '.flow-studio', 'mcp.json'), JSON.stringify({ servers: { files: { command: 'node', args: ['connector.js'], env: { TOKEN: { secret: 'EXAMPLE_TOKEN' } } } } }));
    return root;
}

/** Empties the template library between tests. */
async function emptyLibrary() {
    await fs.rm(path.join(CONFIG_DIR, 'templates'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const templateRoute = (method, pathname, body, feature) => callRoute(templatesFeature, { method, pathname, body }, { feature, graphPath: path.join(feature.workspaceRoot, 'flow.graph.json') });

test('the template library: candidates, save with the chosen content, list with needs, rename and delete; shipped templates are read-only', async t => {
    await emptyLibrary();
    const root = await authorWorkspace(t);
    const feature = createFeatureContext(root, {});

    const candidates = await templateRoute('POST', '/api/templates/candidates', { graphPath: 'flow.graph.json' }, feature);
    assert.equal(candidates.status, 200, JSON.stringify(candidates.body));
    assert.deepEqual(candidates.body.files, [
        { path: 'prompts/review.md', referenced: true },
        { path: 'connector.js', referenced: false },
        { path: 'notes/extra.txt', referenced: false }
    ]);
    assert.deepEqual(candidates.body.presets, ['daily']);
    assert.deepEqual(candidates.body.connectors, ['files']);

    const saved = await templateRoute('POST', '/api/templates', {
        graphPath: 'flow.graph.json', name: 'Shared review', description: 'For the team', icon: 'search', tags: 'review, daily',
        files: ['prompts/review.md'], presets: ['daily'], connectors: ['files']
    }, feature);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.template.id, 'shared-review');
    assert.equal(saved.body.template.origin, 'saved');
    assert.equal(saved.body.template.source, 'flow.graph.json');
    assert.deepEqual(saved.body.template.tags, ['review', 'daily']);
    assert.deepEqual(saved.body.files, [{ path: 'prompts/review.md', size: 28 }]);

    const second = await templateRoute('POST', '/api/templates', { graph: TEMPLATE_GRAPH, name: 'Shared review' }, feature);
    assert.equal(second.body.template.id, 'shared-review-2', 'an existing id gets a numeric suffix');
    assert.deepEqual(second.body.files, []);

    const listed = await templateRoute('GET', '/api/templates', undefined, feature);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    assert.deepEqual(listed.body.templates.map(item => item.id), [...FLOW_TEMPLATE_IDS, 'shared-review', 'shared-review-2']);
    const news = listed.body.templates[0];
    for (const field of ['id', 'name', 'description', 'inputKind', 'scheduled', 'tags', 'graph']) assert.ok(field in news, `the listing keeps ${field}`);
    assert.equal(news.origin, 'shipped');
    assert.equal(news.icon, 'newspaper');
    assert.equal(news.inspected, true);
    assert.equal(news.needs.schedule, true);
    const mine = listed.body.templates.find(item => item.id === 'shared-review');
    assert.equal(mine.inputKind, 'form');
    assert.equal(mine.scheduled, true);
    assert.deepEqual(mine.needs, {
        schedule: true,
        inputs: [{ name: 'topic', required: true }, { name: 'depth', required: false }],
        secrets: ['EXAMPLE_TOKEN'],
        connectors: ['files']
    });

    const refusals = [
        [{ graph: TEMPLATE_GRAPH, name: '' }, 'template.nameRequired'],
        [{ graph: TEMPLATE_GRAPH, name: 'X', icon: 'no-such-icon' }, 'template.iconInvalid'],
        [{ graph: TEMPLATE_GRAPH, name: 'X', files: ['../outside.txt'] }, 'template.fileInvalid'],
        [{ graph: TEMPLATE_GRAPH, name: 'X', files: ['missing.txt'] }, 'template.fileInvalid'],
        [{ graph: TEMPLATE_GRAPH, name: 'X', presets: ['weekly'] }, 'template.presetUnknown'],
        [{ graph: TEMPLATE_GRAPH, name: 'X', connectors: ['mail'] }, 'template.connectorUnknown'],
        [{ graph: { ...TEMPLATE_GRAPH, start: 'missing' }, name: 'X' }, 'template.graphInvalid']
    ];
    for (const [body, code] of refusals) {
        const reply = await templateRoute('POST', '/api/templates', body, feature);
        assert.equal(reply.status, 400, code);
        assert.equal(reply.body.code, code, reply.body.error);
    }

    const renamed = await templateRoute('PATCH', '/api/templates/shared-review-2', { name: 'Renamed review' }, feature);
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.template.name, 'Renamed review');
    assert.equal(renamed.body.template.id, 'shared-review-2');
    for (const [method, body] of [['PATCH', { name: 'Mine now' }], ['DELETE', undefined]]) {
        const reply = await templateRoute(method, '/api/templates/news-monitor', body, feature);
        assert.equal(reply.status, 403);
        assert.equal(reply.body.code, 'template.readOnly');
    }
    assert.equal((await templateRoute('DELETE', '/api/templates/shared-review-2', undefined, feature)).status, 200);
    const gone = await templateRoute('GET', '/api/templates/shared-review-2', undefined, feature);
    assert.equal(gone.status, 404);
    assert.equal(gone.body.code, 'template.notFound');
    assert.deepEqual((await templateRoute('GET', '/api/templates', undefined, feature)).body.templates.map(item => item.id), [...FLOW_TEMPLATE_IDS, 'shared-review']);
});

test('inspection lists what a template runs, calls and brings; use returns the draft and its needs; the files route keeps existing files', async t => {
    await emptyLibrary();
    const root = await authorWorkspace(t);
    const feature = createFeatureContext(root, {});
    await templateRoute('POST', '/api/templates', { graphPath: 'flow.graph.json', name: 'Shared review', files: ['prompts/review.md'], connectors: ['files'] }, feature);

    const read = await templateRoute('GET', '/api/templates/shared-review', undefined, feature);
    assert.equal(read.status, 200);
    const { inspection } = read.body;
    assert.equal(inspection.commands.length, 1);
    assert.match(inspection.commands[0], /^node -e ".*COMMAND-RAN\.txt.*"$/);
    assert.deepEqual(inspection.hosts, ['api.example.com']);
    assert.deepEqual(inspection.connectors, [{ id: 'files', command: 'node connector.js' }]);
    assert.deepEqual(inspection.secrets, ['EXAMPLE_TOKEN']);
    assert.deepEqual(inspection.files, ['prompts/review.md']);
    assert.deepEqual(inspection.schedule, ['every 1d UTC']);
    const shipped = await templateRoute('GET', '/api/templates/code-change-review', undefined, feature);
    assert.deepEqual(shipped.body.inspection.commands, ['git diff --no-color --no-ext-diff']);

    const imported = await readTemplatePackage(await writeTemplatePackage('shared-review'), 'shared.flow-template.zip');
    const target = await tempDir(t, 'flow-template-target-');
    const targetFeature = createFeatureContext(target, {});
    const refused = await templateRoute('POST', `/api/templates/${imported.id}/use`, {}, targetFeature);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'template.inspectionRequired');
    assert.equal((await templateRoute('POST', `/api/templates/${imported.id}/files`, {}, targetFeature)).status, 409);

    const used = await templateRoute('POST', `/api/templates/${imported.id}/use`, { inspected: true }, targetFeature);
    assert.equal(used.status, 200, JSON.stringify(used.body));
    assert.equal(used.body.graph.id, 'shared-review');
    assert.equal(used.body.needs.secrets[0], 'EXAMPLE_TOKEN');
    assert.deepEqual(used.body.files, [{ path: 'prompts/review.md', exists: false }]);
    assert.equal((await templateRoute('POST', `/api/templates/${imported.id}/use`, {}, targetFeature)).status, 200, 'the confirmation is recorded');

    await fs.mkdir(path.join(target, 'prompts'));
    await fs.writeFile(path.join(target, 'prompts', 'review.md'), 'My own prompt.\n');
    const kept = await templateRoute('POST', `/api/templates/${imported.id}/files`, {}, targetFeature);
    assert.deepEqual(kept.body, { ok: true, written: [], conflicts: ['prompts/review.md'] });
    assert.equal(await fs.readFile(path.join(target, 'prompts', 'review.md'), 'utf8'), 'My own prompt.\n');
    const replaced = await templateRoute('POST', `/api/templates/${imported.id}/files`, { replace: ['prompts/review.md'] }, targetFeature);
    assert.deepEqual(replaced.body, { ok: true, written: ['prompts/review.md'], conflicts: [] });
    assert.equal(await fs.readFile(path.join(target, 'prompts', 'review.md'), 'utf8'), 'Review the items carefully.\n');

    const shippedUse = await templateRoute('POST', '/api/templates/news-monitor/use', {}, targetFeature);
    assert.equal(shippedUse.status, 200);
    assert.equal(shippedUse.body.needs.schedule, true);
    assert.deepEqual(shippedUse.body.files, []);
});

/** Runs the compiled `flow` with no terminal (stdin closed) and answers its exit status and output. */
async function runFlow(args, { cwd, env = {} }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
        cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, windowsHide: true,
        env: { ...process.env, FORCE_COLOR: '0', FLOW_CONFIG_DIR: CONFIG_DIR, FLOW_LOCALE: 'en', ...env }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [status] = await once(child, 'close');
    return { status, stdout, stderr };
}

const succeeds = (result, label) => { assert.equal(result.status, 0, `${label}: ${result.stderr}`); return result; };
const fails = (result, pattern, label) => { assert.notEqual(result.status, 0, label); assert.match(result.stderr, pattern, label); return result; };

test('every template command runs with its arguments, no terminal and --json, and exits non-zero on failure', { timeout: 180_000 }, async t => {
    await emptyLibrary();
    const root = await authorWorkspace(t);
    const target = await tempDir(t, 'flow-template-cli-target-');
    const inRoot = { cwd: root };

    const listed = JSON.parse(succeeds(await runFlow(['templates', '--json'], inRoot), 'templates').stdout);
    assert.deepEqual(listed.map(item => item.id), [...FLOW_TEMPLATE_IDS]);
    assert.equal(listed[0].graph, undefined);

    const saved = JSON.parse(succeeds(await runFlow(['template', 'save', 'flow.graph.json', '--name', 'CLI review', '--description', 'From the terminal', '--icon', 'search',
        '--tags', 'a,b', '--files', 'prompts/review.md', '--presets', 'daily', '--connectors', 'files', '--json'], inRoot), 'save').stdout);
    assert.equal(saved.id, 'cli-review');
    assert.deepEqual(saved.tags, ['a', 'b']);
    assert.equal(saved.description, 'From the terminal');
    fails(await runFlow(['template', 'save', 'flow.graph.json'], inRoot), /Give the template a name/, 'save without a name');
    fails(await runFlow(['template', 'save'], inRoot), /A required argument is missing/, 'save without a graph');

    assert.match(succeeds(await runFlow(['template', 'export', 'cli-review'], inRoot), 'export').stdout, /Exported the template cli-review to .*cli-review\.flow-template\.zip/);
    const zip = readZip(await fs.readFile(path.join(root, 'cli-review.flow-template.zip')));
    assert.equal(JSON.parse(zip.get('template.json')).format, 'flow-template');
    fails(await runFlow(['template', 'export', 'cli-review'], inRoot), /already exists/, 'export over an existing file');
    fails(await runFlow(['template', 'export', 'no-such-template', 'x.zip'], inRoot), /no template "no-such-template"/, 'export of an unknown id');

    const inspectedFile = JSON.parse(succeeds(await runFlow(['template', 'inspect', 'cli-review.flow-template.zip', '--json'], inRoot), 'inspect file').stdout);
    assert.deepEqual(inspectedFile.inspection.connectors, [{ id: 'files', command: 'node connector.js' }]);
    assert.equal(JSON.parse(succeeds(await runFlow(['template', 'inspect', 'cli-review', '--json'], inRoot), 'inspect id').stdout).template.id, 'cli-review');
    fails(await runFlow(['template', 'inspect', 'missing.zip'], inRoot), /does not exist/, 'inspect of a missing file');

    const imported = succeeds(await runFlow(['template', 'import', 'cli-review.flow-template.zip'], inRoot), 'import file').stdout;
    assert.match(imported, /Imported the template "CLI review" as cli-review-2\. Nothing ran/);
    assert.match(imported, /files: node connector\.js/);
    assert.match(imported, /EXAMPLE_TOKEN/);

    const bytes = await fs.readFile(path.join(root, 'cli-review.flow-template.zip'));
    const served = http.createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/zip' }).end(bytes));
    await new Promise(resolve => served.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { served.closeAllConnections(); served.close(resolve); }));
    const link = `http://127.0.0.1:${served.address().port}/cli-review.flow-template.zip`;
    fails(await runFlow(['template', 'import', link], inRoot), /Only https links can be imported/, 'http link without the test switch');
    const fromLink = JSON.parse(succeeds(await runFlow(['template', 'import', link, '--json'], { cwd: root, env: { FLOW_TEST_HOOKS: '1' } }), 'import link').stdout);
    assert.equal(fromLink.template.id, 'cli-review-3');
    assert.equal(fromLink.template.origin, 'imported');
    assert.deepEqual(fromLink.inspection.hosts, ['api.example.com']);

    fails(await runFlow(['template', 'cli-review-2', 'used.graph.json', '--workspace', target], inRoot), /never confirmed/, 'use before the inspection is confirmed');
    succeeds(await runFlow(['template', 'cli-review-2', 'used.graph.json', '--inspected', '--workspace', target], inRoot), 'use with --inspected');
    assert.equal(JSON.parse(await fs.readFile(path.join(target, 'used.graph.json'), 'utf8')).id, 'shared-review');
    assert.equal(await fs.readFile(path.join(target, 'prompts', 'review.md'), 'utf8'), 'Review the items carefully.\n');
    const again = JSON.parse(succeeds(await runFlow(['template', 'cli-review-2', 'again.graph.json', '--workspace', target, '--json'], inRoot), 'use again').stdout);
    assert.deepEqual({ written: again.written, conflicts: again.conflicts }, { written: [], conflicts: ['prompts/review.md'] });
    succeeds(await runFlow(['template', 'news-monitor', 'news.graph.json', '--workspace', target], inRoot), 'use a shipped template');

    assert.deepEqual(JSON.parse(succeeds(await runFlow(['template', 'delete', 'cli-review-3', '--json'], inRoot), 'delete').stdout), { ok: true, id: 'cli-review-3' });
    fails(await runFlow(['template', 'delete', 'news-monitor'], inRoot), /ships with Flow/, 'delete a shipped template');
    fails(await runFlow(['template', 'delete', 'cli-review-3'], inRoot), /no template "cli-review-3"/, 'delete twice');
    for (const marker of ['COMMAND-RAN.txt', 'CONNECTOR-RAN.txt']) {
        for (const folder of [root, target]) await assert.rejects(fs.access(path.join(folder, marker)), `${marker} in ${folder}`);
    }

    const english = succeeds(await runFlow([], inRoot), 'help').stdout;
    for (const line of ['flow templates [--json]', 'flow template save <graph> --name <name>', 'flow template export <template-id> [file]', 'flow template import <file|https link>', 'flow template inspect <template-id|file>', 'flow template delete <template-id>', '[--inspected]']) {
        assert.ok(english.includes(line), `the English help lists "${line}"`);
    }
    const portuguese = succeeds(await runFlow([], { cwd: root, env: { FLOW_LOCALE: 'pt-BR' } }), 'help pt-BR').stdout;
    for (const line of ['flow template save <grafo> --name <nome>', 'flow template export <id-do-template> [arquivo]', 'flow template import <arquivo|link https>', 'flow template inspect <id-do-template|arquivo>', 'flow template delete <id-do-template>']) {
        assert.ok(portuguese.includes(line), `the pt-BR help lists "${line}"`);
    }
});
