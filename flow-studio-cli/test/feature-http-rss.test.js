'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES, runFlowStudioGraph, setLocale, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
require('../lib/features/index'); // registers every feature's messages, as the CLI does
const { httpRssFeature } = require('../lib/features/http-rss/index');
const { closeDataServices, workspaceDataService } = require('../lib/features/data/index');
const { startFakeWeb } = require('./helpers/fake-web');

setLocale('en');

/** Fake secret value; it must reach the fake server and nothing else. */
const FAKE_TOKEN = 'fake-token-not-a-secret-7f3a';

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-http-rss-'));
    const web = await startFakeWeb();
    t.after(async () => {
        await web.close();
        closeDataServices();
        await fs.rm(root, { recursive: true, force: true });
    });
    const ctx = {
        workspaceRoot: root,
        options: {},
        secrets: { get: async name => name === 'API_TOKEN' ? FAKE_TOKEN : undefined, set: async () => undefined }
    };
    const services = () => ({ ...httpRssFeature.services(ctx), data: workspaceDataService(root) });
    return { root, web, services };
}

function graph(web, nodes, permissions = {}) {
    const ids = nodes.map(node => node.id);
    return {
        format: 'flow',
        id: 'connectors',
        name: 'Connectors',
        start: 'start',
        permissions: { allow: ['tool:network'], networkHosts: [web.host], ...permissions },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

test('the HTTP block sends the method, resolved headers and body and the vault secret, which stays out of the run', async t => {
    const { web, services } = await fixture(t);
    const result = await runFlowStudioGraph({
        graph: graph(web, [{
            id: 'call', type: 'http',
            http: {
                method: 'POST', url: `${web.base}/api/echo?q={{query}}`,
                headers: { 'x-trace': 'trace-{{trace}}' },
                auth: { vaultKey: 'API_TOKEN', scheme: 'bearer' },
                body: { query: '{{query}}', fixed: 1 },
                responseAs: 'json', outputPath: 'http.echo'
            }
        }]),
        services: services(),
        input: { query: 'flow', trace: '42' }
    });
    assert.equal(result.status, 'completed', result.error);
    const sent = web.requests.find(request => request.path === '/api/echo');
    assert.equal(sent.method, 'POST');
    assert.equal(sent.query, '?q=flow');
    assert.equal(sent.headers['x-trace'], 'trace-42');
    assert.equal(sent.headers.authorization, `Bearer ${FAKE_TOKEN}`);
    assert.equal(sent.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(sent.body), { query: 'flow', fixed: 1 });
    assert.deepEqual(result.finalContext.http.echo, { method: 'POST', query: '?q=flow', traced: 'trace-42', body: '{"query":"flow","fixed":1}' });
    // State, events, checkpoints, effects and artifacts name the vault key only.
    assert.equal(JSON.stringify(result).includes(FAKE_TOKEN), false);});

test('a missing vault secret fails the node without a request', async t => {
    const { web, services } = await fixture(t);
    const result = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'call', type: 'http', http: { method: 'GET', url: `${web.base}/api/echo`, auth: { vaultKey: 'NOT_SAVED', scheme: 'header', header: 'x-api-key' }, responseAs: 'json', outputPath: 'out' } }]),
        services: services()
    });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /NOT_SAVED/);
    assert.equal(web.requests.length, 0);
});

test('the HTTP block extracts with JSONPath and CSS and reads page text', async t => {
    const { web, services } = await fixture(t);
    const result = await runFlowStudioGraph({
        graph: graph(web, [
            { id: 'titles', type: 'http', http: { method: 'GET', url: `${web.base}/api/items`, responseAs: 'json', extract: { jsonPath: '$.items[*].title' }, outputPath: 'api.titles' } },
            { id: 'links', type: 'http', http: { method: 'GET', url: `${web.base}/page`, responseAs: 'text', extract: { css: 'li.story a', attr: 'href' }, outputPath: 'page.links' } },
            { id: 'stories', type: 'http', http: { method: 'GET', url: `${web.base}/page`, responseAs: 'text', extract: { css: 'li.story' }, outputPath: 'page.stories' } },
            { id: 'text', type: 'http', http: { method: 'GET', url: `${web.base}/page`, responseAs: 'text', outputPath: 'page.text' } }
        ]),
        services: services()
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.api.titles, ['First', 'Second']);
    assert.deepEqual(result.finalContext.page.links, ['/one', '/two']);
    assert.deepEqual(result.finalContext.page.stories, ['Story one', 'Story two']);
    assert.equal(result.finalContext.page.text, 'Headlines Story one Story two');
});

test('an HTTP GET on /api/flaky with two failures completes with onError retry.times 2 and fails when the retries run out', async t => {
    const { web, services } = await fixture(t);
    web.failuresLeft = 2;
    const retried = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'flaky', type: 'http', onError: { retry: { times: 2, delayMs: 10 } }, http: { method: 'GET', url: `${web.base}/api/flaky`, responseAs: 'json', outputPath: 'flaky' } }]),
        services: services()
    });
    assert.equal(retried.status, 'completed', retried.error);
    assert.deepEqual(retried.finalContext.flaky, { ok: true });
    assert.equal(web.requests.filter(request => request.path === '/api/flaky').length, 3);
    assert.equal(retried.events.filter(event => event.kind === 'node.retry').length, 2);
    assert.deepEqual(retried.effects.map(effect => [effect.kind, effect.status]), [['read', 'failed'], ['read', 'failed'], ['read', 'completed']]);

    web.failuresLeft = 5;
    const exhausted = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'flaky', type: 'http', onError: { retry: { times: 1, delayMs: 10 } }, http: { method: 'GET', url: `${web.base}/api/flaky`, responseAs: 'json', outputPath: 'flaky' } }]),
        services: services()
    });
    assert.equal(exhausted.status, 'failed');
    assert.match(exhausted.error, /status 503/);
    assert.equal(web.requests.filter(request => request.path === '/api/flaky').length, 5);
});

test('a host outside permissions.networkHosts is refused at validation and never called', async t => {
    const { web, services } = await fixture(t);
    const refused = graph(web, [{ id: 'call', type: 'http', http: { method: 'GET', url: `${web.base}/api/items`, responseAs: 'json', outputPath: 'out' } }], { networkHosts: ['api.example.com'] });
    const validation = validateFlowStudioGraph(refused);
    assert.ok(validation.errors.some(issue => issue.code === 'http.hostNotAllowed'), JSON.stringify(validation.errors));
    const rss = graph(web, [{ id: 'news', type: 'rss', rss: { feeds: [`${web.base}/feeds/alpha.xml`], outputPath: 'news' } }], { networkHosts: [] });
    assert.ok(validateFlowStudioGraph(rss).errors.some(issue => issue.code === 'rss.hostNotAllowed'));
    await assert.rejects(runFlowStudioGraph({ graph: refused, services: services() }), /not listed in permissions\.networkHosts/);
    assert.equal(web.requests.length, 0);
});

test('a body above the node output limit goes to a file artifact instead of the state', async t => {
    const { root, web, services } = await fixture(t);
    web.largeBytes = FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES + 1024;
    const result = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'big', type: 'http', http: { method: 'GET', url: `${web.base}/api/large`, responseAs: 'json', outputPath: 'big' } }]),
        services: services(),
        workspaceRoot: root
    });
    assert.equal(result.status, 'completed', result.error);
    const output = result.finalContext.big;
    assert.equal(output.status, 200);
    assert.ok(output.file.startsWith(path.join(root, '.flow-studio', 'artifacts')));
    assert.ok((await fs.stat(output.file)).size > FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES);
    const artifact = result.artifacts.find(item => item.id === output.artifactId);
    assert.equal(artifact.kind, 'file');
    assert.equal(artifact.digest, output.digest);
});

function newsItem(feed, index, published) {
    return { title: `${feed} story ${index}`, link: `http://news.test/${feed}/${index}`, published, summary: `About ${feed} ${index}` };
}

test('the RSS block reads RSS, Atom and a discovered feed, then returns only items newer than its cursor', async t => {
    const { web, services } = await fixture(t);
    web.feeds.alpha.push(newsItem('alpha', 1, '2026-11-01T08:00:00.000Z'), newsItem('alpha', 2, '2026-11-02T08:00:00.000Z'));
    web.feeds.beta.push(newsItem('beta', 1, '2026-11-01T09:00:00.000Z'), newsItem('beta', 2, '2026-11-03T09:00:00.000Z'));
    web.feeds.gamma.push(newsItem('gamma', 1, '2026-11-01T10:00:00.000Z'));
    const site = `${web.base}/site`;
    const news = graph(web, [{
        id: 'news', type: 'rss',
        rss: { feeds: [`${web.base}/feeds/alpha.xml`, `${web.base}/feeds/beta.xml`, site], discover: true, sinceLastRun: true, outputPath: 'news.items' }
    }]);

    const first = await runFlowStudioGraph({ graph: news, services: services() });
    assert.equal(first.status, 'completed', first.error);
    const items = first.finalContext.news.items;
    assert.deepEqual(items.map(item => item.title), ['beta story 2', 'alpha story 2', 'gamma story 1', 'beta story 1', 'alpha story 1']);
    const atom = items.find(item => item.title === 'beta story 2');
    assert.deepEqual(atom, { title: 'beta story 2', link: 'http://news.test/beta/2', published: '2026-11-03T09:00:00.000Z', summary: 'About beta 2', source: `${web.base}/feeds/beta.xml`, author: 'Atom Desk' });
    assert.equal(items.find(item => item.title === 'alpha story 1').summary, 'About alpha 1');
    assert.equal(items.find(item => item.title === 'gamma story 1').source, site);
    assert.ok(web.requests.some(request => request.path === '/feeds/gamma.xml'), 'the feed announced by the site page was read');

    web.feeds.alpha.push(newsItem('alpha', 3, '2026-11-04T08:00:00.000Z'));
    web.feeds.gamma.push(newsItem('gamma', 2, '2026-11-05T10:00:00.000Z'));
    const second = await runFlowStudioGraph({ graph: news, services: services() });
    assert.equal(second.status, 'completed', second.error);
    assert.deepEqual(second.finalContext.news.items.map(item => item.title), ['gamma story 2', 'alpha story 3']);

    const third = await runFlowStudioGraph({ graph: news, services: services() });
    assert.deepEqual(third.finalContext.news.items, []);
});

test('the RSS block keeps the chosen fields and maxItems, and fails on an address that is not a feed', async t => {
    const { web, services } = await fixture(t);
    web.feeds.alpha.push(newsItem('alpha', 1, '2026-11-01T08:00:00.000Z'), newsItem('alpha', 2, '2026-11-02T08:00:00.000Z'));
    const result = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'news', type: 'rss', rss: { feeds: [`${web.base}/feeds/alpha.xml`], maxItems: 1, fields: ['title', 'link'], outputPath: 'news' } }]),
        services: services()
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.news, [{ title: 'alpha story 2', link: 'http://news.test/alpha/2' }]);

    const notFeed = await runFlowStudioGraph({
        graph: graph(web, [{ id: 'news', type: 'rss', rss: { feeds: [`${web.base}/page`], outputPath: 'news' } }]),
        services: services()
    });
    assert.equal(notFeed.status, 'failed');
    assert.match(notFeed.error, /not an RSS or Atom feed/);
});
