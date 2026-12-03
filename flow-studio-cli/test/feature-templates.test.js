'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { compileRuleSet, setLocale, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
const { createFeatureContext } = require('../lib/features/index');
const { closeDataServices } = require('../lib/features/data/index');
const { dialogFeature, stopDialogChannels } = require('../lib/features/dialog/index');
const { FLOW_TEMPLATE_IDS, listFlowTemplates, loadFlowTemplate, templatesFeature } = require('../lib/features/templates/index');
const { createLaunchBuilder } = require('../lib/launch');
const { FlowStudioRunManager } = require('../lib/run-manager');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { createFlowStudioCli } = require('../lib/cli');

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

test('flow template <id> creates the graph in the workspace and never overwrites it; other names keep the blank template', async t => {
    const workspace = await tempDir(t, 'flow-template-cli-');
    const writes = [];
    const write = process.stdout.write;
    process.stdout.write = chunk => { writes.push(String(chunk)); return true; };
    try {
        await createFlowStudioCli(['template', 'news-monitor', '--workspace', workspace]);
        await assert.rejects(createFlowStudioCli(['template', 'news-monitor', '--workspace', workspace]), /already exists/);
        await createFlowStudioCli(['template', 'pdf-study-notes', 'study/notes.graph.json', '--workspace', workspace]);
        await createFlowStudioCli(['template', 'My flow']);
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
    const listed = JSON.parse(writes[writes.length - 1]);
    assert.deepEqual(listed.map(item => item.id), [...FLOW_TEMPLATE_IDS]);
    assert.equal(listed[0].graph, undefined);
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
