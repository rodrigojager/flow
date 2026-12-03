'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runFlowStudioGraph, setLocale, validateFlowStudioGraph } = require('../lib');
const { HTTP_SIMULATED_JSON } = require('../lib/blocks/http');
const { RSS_SIMULATED_ITEMS, rssCursorName } = require('../lib/blocks/rss');

setLocale('en');

const HOST = 'api.example.test';

function graph(nodes, permissions = {}) {
    const ids = nodes.map(node => node.id);
    return {
        version: 'flow-studio/v2',
        id: 'blocks-net',
        name: 'Network blocks',
        start: 'start',
        permissions: { allow: ['tool:network'], networkHosts: [HOST, 'feeds.example.test'], ...permissions },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** Records every request and answers with `respond(request)`. */
function fakeHttp(respond) {
    const requests = [];
    return { requests, async request(request) { requests.push(request); return respond(request); } };
}

function fakeRss(itemsByFeed) {
    const reads = [];
    return { reads, async read(feeds, options) { reads.push({ feeds, options }); return feeds.flatMap(feed => (itemsByFeed[feed] || []).map(item => ({ ...item, source: feed }))); } };
}

function fakeCursors() {
    const cursors = new Map();
    return { cursors, async getCursor(name) { return cursors.get(name); }, async setCursor(name, value) { cursors.set(name, value); } };
}

const codes = result => result.errors.map(issue => issue.code);

test('validation refuses hosts outside networkHosts, placeholder hosts and inconsistent options', () => {
    const ok = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/items?q={{query}}`, responseAs: 'json', extract: { jsonPath: '$.items' }, outputPath: 'out' } }]);
    assert.deepEqual(codes(validateFlowStudioGraph(ok)), []);

    const other = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: 'https://evil.example.test/x', responseAs: 'json', outputPath: 'out' } }]);
    assert.ok(codes(validateFlowStudioGraph(other)).includes('http.hostNotAllowed'));
    const none = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'json', outputPath: 'out' } }], { networkHosts: [] });
    assert.ok(codes(validateFlowStudioGraph(none)).includes('http.hostNotAllowed'));
    const nodeLayer = graph([{ id: 'call', type: 'http', permissions: { networkHosts: ['other.test'] }, http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'json', outputPath: 'out' } }]);
    assert.ok(codes(validateFlowStudioGraph(nodeLayer)).includes('http.hostNotAllowed'), 'the node list narrows the graph list');
    const dynamic = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: 'https://{{host}}/x', responseAs: 'json', outputPath: 'out' } }]);
    assert.ok(codes(validateFlowStudioGraph(dynamic)).includes('http.hostDynamic'));
    const ftp = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: `ftp://${HOST}/x`, responseAs: 'json', outputPath: 'out' } }]);
    assert.ok(codes(validateFlowStudioGraph(ftp)).includes('http.url'));

    const mixed = graph([{ id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'text', auth: { vaultKey: 'K', scheme: 'header' }, extract: { jsonPath: '$.a', attr: 'href' }, outputPath: 'out' } }]);
    assert.deepEqual(codes(validateFlowStudioGraph(mixed)).sort(), ['http.authHeader', 'http.extract', 'http.extract']);

    const rss = graph([{ id: 'news', type: 'rss', rss: { feeds: ['https://feeds.example.test/a.xml', 'https://elsewhere.test/b.xml'], outputPath: 'news' } }]);
    const rssResult = validateFlowStudioGraph(rss);
    assert.deepEqual(codes(rssResult), ['rss.hostNotAllowed']);
    assert.equal(rssResult.errors[0].path.endsWith('rss.feeds.1'), true, rssResult.errors[0].path);
});

test('the HTTP block resolves placeholders, passes only the vault key name and the node retries, and writes the extracted value', async () => {
    const http = fakeHttp(() => ({ status: 200, headers: {}, json: { items: [1, 2] }, extracted: [1, 2] }));
    const result = await runFlowStudioGraph({
        graph: graph([{
            id: 'call', type: 'http', retries: 3, retryDelayMs: 50,
            http: {
                method: 'POST', url: `https://${HOST}/items/{{id}}`, headers: { 'x-user': '{{user}}' },
                auth: { vaultKey: 'API_TOKEN', scheme: 'bearer' }, body: { name: '{{user}}', list: ['{{id}}'] },
                responseAs: 'json', extract: { jsonPath: '$.items[*]' }, outputPath: 'api.values'
            }
        }]),
        services: { http },
        input: { id: '7', user: 'ana' }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.api.values, [1, 2]);
    const [request] = http.requests;
    assert.equal(request.url, `https://${HOST}/items/7`);
    assert.deepEqual(request.headers, { 'x-user': 'ana', 'content-type': 'application/json' });
    assert.equal(request.body, '{"name":"ana","list":["7"]}');
    assert.deepEqual(request.auth, { secret: 'API_TOKEN', scheme: 'bearer' });
    assert.deepEqual(request.extract, { jsonPath: '$.items[*]' });
    assert.equal(request.retries, 3);
    assert.equal(request.retryDelayMs, 50);
    assert.equal(request.runId, result.runId);
    assert.equal(result.effects.length, 1);
    assert.equal(result.effects[0].kind, 'network');
});

test('the HTTP block fails on an error status and keeps a file response as an artifact', async () => {
    const failing = await runFlowStudioGraph({
        graph: graph([{ id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'json', outputPath: 'out' } }]),
        services: { http: fakeHttp(() => ({ status: 404, headers: {} })) }
    });
    assert.equal(failing.status, 'failed');
    assert.match(failing.error, /status 404 from api\.example\.test/);

    const file = { path: '/tmp/run/report.pdf', digest: 'abc123', mimeType: 'application/pdf' };
    const saved = await runFlowStudioGraph({
        graph: graph([{ id: 'download', type: 'http', http: { method: 'GET', url: `https://${HOST}/report`, responseAs: 'file', fileName: 'report.pdf', outputPath: 'report' } }]),
        services: { http: fakeHttp(() => ({ status: 200, headers: {}, file })) }
    });
    assert.equal(saved.status, 'completed', saved.error);
    const artifact = saved.artifacts.find(item => item.nodeId === 'download');
    assert.equal(artifact.kind, 'file');
    assert.equal(artifact.name, 'report.pdf');
    assert.equal(artifact.digest, 'abc123');
    assert.deepEqual(saved.finalContext.report, { status: 200, file: file.path, digest: 'abc123', mimeType: 'application/pdf', artifactId: artifact.id });
});

test('network blocks follow the permission rules and need their service outside simulation', async () => {
    const node = { id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'json', outputPath: 'out' } };
    const http = fakeHttp(() => ({ status: 200, headers: {}, json: {} }));
    const denied = await runFlowStudioGraph({ graph: graph([node], { allow: ['tool:files'] }), services: { http } });
    assert.equal(denied.status, 'failed');
    assert.match(denied.error, /tool:network/);
    assert.equal(http.requests.length, 0);

    const missing = await runFlowStudioGraph({ graph: graph([node]), services: {} });
    assert.equal(missing.status, 'failed');
    assert.match(missing.error, /host service "http"/);
});

test('simulation without services returns the fixed sample response and three sample feed items', async () => {
    const result = await runFlowStudioGraph({
        graph: graph([
            { id: 'call', type: 'http', http: { method: 'GET', url: `https://${HOST}/x`, responseAs: 'json', outputPath: 'api' } },
            { id: 'news', type: 'rss', rss: { feeds: ['https://feeds.example.test/a.xml'], sinceLastRun: true, fields: ['title'], outputPath: 'news' } }
        ]),
        simulationMode: true
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.api, HTTP_SIMULATED_JSON);
    assert.deepEqual(result.finalContext.news, RSS_SIMULATED_ITEMS.map(item => ({ title: item.title })));
});

test('the RSS block sorts, cuts and projects items and returns only items newer than its per-feed cursor', async () => {
    const feedA = 'https://feeds.example.test/a.xml';
    const feedB = 'https://feeds.example.test/b.xml';
    const items = {
        [feedA]: [{ title: 'a1', link: 'l/a1', published: '2026-11-01T00:00:00.000Z' }, { title: 'a-undated', link: 'l/a0' }],
        [feedB]: [{ title: 'b1', link: 'l/b1', published: '2026-11-02T00:00:00.000Z' }]
    };
    const rss = fakeRss(items);
    const data = fakeCursors();
    const news = graph([{ id: 'news', type: 'rss', rss: { feeds: [feedA, feedB], sinceLastRun: true, discover: true, maxItems: 10, outputPath: 'news.items' } }]);

    const first = await runFlowStudioGraph({ graph: news, services: { rss, data } });
    assert.equal(first.status, 'completed', first.error);
    assert.deepEqual(first.finalContext.news.items.map(item => item.title), ['b1', 'a1', 'a-undated']);
    assert.deepEqual(rss.reads[0].options, { maxItems: 10, discover: true });
    assert.deepEqual(data.cursors.get(rssCursorName('blocks-net', 'news')), { [feedA]: '2026-11-01T00:00:00.000Z', [feedB]: '2026-11-02T00:00:00.000Z' });

    items[feedA].push({ title: 'a2', link: 'l/a2', published: '2026-11-05T00:00:00.000Z' });
    const second = await runFlowStudioGraph({ graph: news, services: { rss, data } });
    assert.deepEqual(second.finalContext.news.items.map(item => item.title), ['a2']);
    assert.equal(data.cursors.get(rssCursorName('blocks-net', 'news'))[feedA], '2026-11-05T00:00:00.000Z');

    const capped = await runFlowStudioGraph({
        graph: graph([{ id: 'news', type: 'rss', rss: { feeds: [feedA, feedB], maxItems: 2, fields: ['title', 'source'], outputPath: 'news' } }]),
        services: { rss }
    });
    assert.deepEqual(capped.finalContext.news, [{ title: 'a2', source: feedA }, { title: 'b1', source: feedB }]);

    const noData = await runFlowStudioGraph({ graph: news, services: { rss } });
    assert.equal(noData.status, 'failed');
    assert.match(noData.error, /host service "data"/);
});
