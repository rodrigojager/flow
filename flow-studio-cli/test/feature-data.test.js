'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runFlowStudioGraph, setLocale, t } = require('../../flow-studio-shared/lib');
const { createBlockServices, createFeatureContext } = require('../lib/features/index');
const { closeDataServices, dataStorePath, FlowStudioSqliteDataService } = require('../lib/features/data/index');

setLocale('en');

async function tempWorkspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-data-'));
    t.after(async () => {
        closeDataServices();
        for (const service of opened.splice(0)) service.close();
        await fs.rm(root, { recursive: true, force: true });
    });
    return root;
}

/** Services a test opens directly; closed before its workspace is deleted (Windows keeps open files locked). */
const opened = [];
function openService(root, options) {
    const service = new FlowStudioSqliteDataService(dataStorePath(root), options);
    opened.push(service);
    return service;
}

function newsGraph() {
    return {
        version: 'flow-studio/v2',
        id: 'news-digest',
        name: 'News digest',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'fresh' },
            { id: 'fresh', type: 'store', label: 'Only new', store: { collection: 'news', operation: 'filterNew', key: 'link', from: 'items', outputPath: 'news.fresh' }, next: 'save' },
            { id: 'save', type: 'store', label: 'Remember', store: { collection: 'news', operation: 'insert', key: 'link', from: 'news.fresh', retentionDays: 30, outputPath: 'news.saved' }, next: 'all' },
            { id: 'all', type: 'store', label: 'All', store: { collection: 'news', operation: 'find', outputPath: 'news.all' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

test('the data feature gives runs a workspace SQLite store that persists across runs and a reopened database', async t => {
    const root = await tempWorkspace(t);
    const services = () => createBlockServices(createFeatureContext(root, {}));
    const first = await runFlowStudioGraph({ graph: newsGraph(), workspaceRoot: root, services: services(), input: { items: [{ link: 'a', title: 'A' }, { link: 'b', title: 'B' }] } });
    assert.equal(first.status, 'completed', first.error);
    assert.deepEqual(first.finalContext.news.fresh.map(item => item.link), ['a', 'b']);
    assert.equal(first.finalContext.news.saved, 2);
    await fs.access(dataStorePath(root));
    assert.equal(dataStorePath(root), path.join(root, '.flow-studio', 'data', 'flow.sqlite'));

    closeDataServices();
    const second = await runFlowStudioGraph({ graph: newsGraph(), workspaceRoot: root, services: services(), input: { items: [{ link: 'b', title: 'B' }, { link: 'c', title: 'C' }, { link: 'c', title: 'C again' }] } });
    assert.equal(second.status, 'completed', second.error);
    assert.deepEqual(second.finalContext.news.fresh, [{ link: 'c', title: 'C' }], 'duplicates inside one batch count once');
    assert.deepEqual(second.finalContext.news.all.map(item => item.link), ['a', 'b', 'c']);
});

test('the SQLite service inserts, finds, filters new, updates, removes and prunes', async t => {
    const root = await tempWorkspace(t);
    let clock = new Date('2026-11-01T00:00:00.000Z');
    const open = () => openService(root, { now: () => clock });
    let data = open();

    assert.equal(await data.insert('items', [{ id: 1, score: 3 }, { id: 2, score: 8 }], 'id'), 2);
    clock = new Date('2026-11-20T00:00:00.000Z');
    assert.equal(await data.insert('items', [{ id: 3, score: 5 }, { id: 1, score: 4 }], 'id'), 2, 'insert upserts by key');
    assert.deepEqual(await data.find('items'), [{ id: 1, score: 4 }, { id: 2, score: 8 }, { id: 3, score: 5 }]);
    assert.deepEqual(await data.find('items', { combine: 'all', items: [{ path: 'score', op: 'gt', value: 4 }] }), [{ id: 2, score: 8 }, { id: 3, score: 5 }]);
    assert.deepEqual(await data.filterNew('items', [{ id: 3 }, { id: 4 }, { title: 'no key' }], 'id'), [{ id: 4 }]);
    assert.equal(await data.update('items', [{ id: 2, score: 9 }, { id: 99, score: 1 }], 'id'), 1, 'update touches existing keys only');
    await assert.rejects(data.insert('items', [{ title: 'no key' }], 'id'), new RegExp(t_('data.itemKeyMissing', { key: 'id' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    data.close();
    data = open();
    assert.deepEqual(await data.find('items', { combine: 'any', items: [{ path: 'id', op: 'eq', value: 2 }] }), [{ id: 2, score: 9 }], 'the reopened database keeps the data');

    clock = new Date('2026-12-02T00:00:00.000Z');
    assert.equal(await data.prune('items', 30), 2, 'items first inserted on 2026-11-01 are older than 30 days, even after an upsert');
    assert.deepEqual((await data.find('items')).map(item => item.id), [3]);
    await data.insert('items', [{ id: 5 }, { id: 6 }], 'id');
    assert.equal(await data.remove('items', { combine: 'all', items: [{ path: 'id', op: 'eq', value: 3 }] }), 1);
    assert.equal(await data.remove('items'), 2);
    assert.deepEqual(await data.find('items'), []);
});

test('cursors persist and collection names are validated before they reach SQL', async t => {
    const root = await tempWorkspace(t);
    const data = openService(root);
    assert.equal(await data.getCursor('rss:feed'), undefined);
    await data.setCursor('rss:feed', { 'https://example.test/feed': '2026-12-01T10:00:00Z' });
    await data.setCursor('rss:feed', { 'https://example.test/feed': '2026-12-02T10:00:00Z' });
    data.close();
    assert.deepEqual(await data.getCursor('rss:feed'), { 'https://example.test/feed': '2026-12-02T10:00:00Z' });

    for (const name of ['News', 'a"; DROP TABLE x; --', 'x'.repeat(65), '']) {
        await assert.rejects(data.find(name), { message: t_('data.collectionInvalid', { collection: name }) });
    }
    assert.equal(await data.insert('__cursors', [{ id: 1 }], 'id'), 1, 'a collection never shares a table with the cursors');
    assert.deepEqual(await data.getCursor('rss:feed'), { 'https://example.test/feed': '2026-12-02T10:00:00Z' });
});

function t_(key, params) { return t(key, params); }
