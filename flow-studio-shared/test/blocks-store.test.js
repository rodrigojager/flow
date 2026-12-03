'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    FLOW_STUDIO_SCHEMA_VERSION,
    matchesRuleSet,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

/** In-memory stand-in for the host's data service; same contract as the SQLite one. */
function fakeDataService() {
    const collections = new Map();
    const table = name => {
        if (!collections.has(name)) collections.set(name, new Map());
        return collections.get(name);
    };
    const keyOf = (item, key) => item?.[key] === undefined ? undefined : String(item[key]);
    return {
        collections,
        async insert(collection, items, key) { for (const item of items) table(collection).set(keyOf(item, key), item); return items.length; },
        async find(collection, where) { return [...table(collection).values()].filter(item => !where || matchesRuleSet(item, where)); },
        async filterNew(collection, items, key) { return items.filter(item => !table(collection).has(keyOf(item, key))); },
        async update(collection, items, key) {
            let changed = 0;
            for (const item of items) if (table(collection).has(keyOf(item, key))) { table(collection).set(keyOf(item, key), item); changed += 1; }
            return changed;
        },
        async remove(collection, where) {
            let removed = 0;
            for (const [key, item] of table(collection)) if (!where || matchesRuleSet(item, where)) { table(collection).delete(key); removed += 1; }
            return removed;
        },
        async prune() { return 0; },
        async getCursor() { return undefined; },
        async setCursor() {}
    };
}

function storeGraph(stores) {
    const nodes = stores.map((store, index) => ({
        id: `store-${index}`, type: 'store', label: `Store ${index}`, store,
        next: index + 1 < stores.length ? `store-${index + 1}` : 'end'
    }));
    return {
        version: FLOW_STUDIO_SCHEMA_VERSION,
        id: 'store-graph',
        name: 'Store graph',
        start: 'start',
        nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'store-0' }, ...nodes, { id: 'end', type: 'end', label: 'End' }],
        edges: []
    };
}

const NEWS_FLOW = [
    { collection: 'news', operation: 'filterNew', key: 'link', from: 'items', outputPath: 'news.fresh' },
    { collection: 'news', operation: 'insert', key: 'link', from: 'news.fresh', outputPath: 'news.inserted' }
];

test('the Data block validates collection names and the fields each operation needs', () => {
    assert.deepEqual(validateFlowStudioGraph(storeGraph(NEWS_FLOW)).errors, []);
    const codes = graph => validateFlowStudioGraph(graph).errors.map(issue => issue.code);
    assert.ok(codes(storeGraph([{ collection: 'Bad Name', operation: 'find' }])).includes('store.collection'));
    assert.ok(codes(storeGraph([{ collection: 'x'.repeat(65), operation: 'find' }])).includes('store.collection'));
    assert.ok(codes(storeGraph([{ collection: 'news', operation: 'insert', key: 'link' }])).includes('store.from'));
    assert.ok(codes(storeGraph([{ collection: 'news', operation: 'filterNew', from: 'items' }])).includes('store.key'));
    const removeAll = validateFlowStudioGraph(storeGraph([{ collection: 'news', operation: 'remove' }]));
    assert.equal(removeAll.valid, true);
    assert.ok(removeAll.warnings.some(issue => issue.code === 'store.removeAll'));
});

test('filterNew then insert keeps only unseen items across two runs', async () => {
    const data = fakeDataService();
    const graph = storeGraph(NEWS_FLOW);
    const first = await runFlowStudioGraph({ graph, input: { items: [{ link: 'a', title: 'A' }, { link: 'b', title: 'B' }] }, services: { data } });
    assert.equal(first.status, 'completed', first.error);
    assert.deepEqual(first.finalContext.news.fresh.map(item => item.link), ['a', 'b']);
    assert.equal(first.finalContext.news.inserted, 2);
    assert.ok(first.effects.some(effect => effect.toolId === 'block:store' && effect.kind === 'write' && effect.status === 'completed'));

    const second = await runFlowStudioGraph({ graph, input: { items: [{ link: 'b', title: 'B' }, { link: 'c', title: 'C' }] }, services: { data } });
    assert.equal(second.status, 'completed', second.error);
    assert.deepEqual(second.finalContext.news.fresh.map(item => item.link), ['c']);
    assert.deepEqual([...data.collections.get('news').keys()].sort(), ['a', 'b', 'c']);
});

test('find and remove select with where rules; item operations filter `from` with them', async () => {
    const data = fakeDataService();
    await data.insert('scores', [{ id: 1, score: 3, tags: ['x'] }, { id: 2, score: 9, tags: ['y'] }, { id: 3, score: 7, tags: ['x', 'y'] }], 'id');
    const result = await runFlowStudioGraph({
        graph: storeGraph([
            { collection: 'scores', operation: 'find', where: { combine: 'all', items: [{ path: 'score', op: 'gte', value: 7 }] }, outputPath: 'high' },
            { collection: 'scores', operation: 'update', key: 'id', from: 'changes', where: { combine: 'any', items: [{ path: 'id', op: 'eq', value: 2 }] }, outputPath: 'updated' },
            { collection: 'scores', operation: 'remove', where: { combine: 'all', items: [{ path: 'tags', op: 'contains', value: 'x' }] }, outputPath: 'removed' },
            { collection: 'scores', operation: 'find', outputPath: 'left' }
        ]),
        input: { changes: [{ id: 2, score: 10, tags: ['y'] }, { id: 3, score: 0, tags: [] }] },
        services: { data }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.high.map(item => item.id), [2, 3]);
    assert.equal(result.finalContext.updated, 1);
    assert.equal(result.finalContext.removed, 2);
    assert.deepEqual(result.finalContext.left, [{ id: 2, score: 10, tags: ['y'] }]);
});

test('a missing data service fails real runs and simulates deterministically', async () => {
    const graph = storeGraph(NEWS_FLOW);
    const input = { items: [{ link: 'a' }, { link: 'b' }] };
    const real = await runFlowStudioGraph({ graph, input });
    assert.equal(real.status, 'failed');
    assert.equal(real.error, t('blocks.serviceMissing', { type: 'store', service: 'data' }));

    const simulated = await runFlowStudioGraph({ graph, input, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    assert.deepEqual(simulated.finalContext.news.fresh, input.items);
    assert.equal(simulated.finalContext.news.inserted, 2);
});

test('a replayed run does not write again', async () => {
    const data = fakeDataService();
    let inserts = 0;
    const insert = data.insert;
    data.insert = async (...args) => { inserts += 1; return insert(...args); };
    const graph = storeGraph(NEWS_FLOW);
    const input = { items: [{ link: 'a' }] };
    const first = await runFlowStudioGraph({ graph, runId: 'run-store', input, services: { data } });
    assert.equal(first.status, 'completed', first.error);
    const replay = await runFlowStudioGraph({ graph, runId: 'run-store', input, services: { data }, effects: first.effects });
    assert.equal(replay.status, 'completed', replay.error);
    assert.equal(inserts, 1);
    assert.deepEqual(replay.finalContext.news.fresh, [{ link: 'a' }], 'the replay keeps the recorded filterNew result');
});

test('rule sets cover every operator', () => {
    const item = { title: 'Flow news', count: 3, tags: ['a'], when: '2026-12-01', empty: null };
    const one = (op, path, value) => matchesRuleSet(item, { combine: 'all', items: [{ path, op, value }] });
    assert.equal(one('exists', 'title'), true);
    assert.equal(one('exists', 'empty'), false);
    assert.equal(one('notExists', 'missing'), true);
    assert.equal(one('eq', 'count', 3), true);
    assert.equal(one('ne', 'count', 3), false);
    assert.equal(one('gt', 'count', 2), true);
    assert.equal(one('lt', 'when', '2026-12-02'), true);
    assert.equal(one('lte', 'count', 3), true);
    assert.equal(one('gte', 'count', '3'), false, 'mixed types never compare');
    assert.equal(one('contains', 'title', 'news'), true);
    assert.equal(one('lengthGt', 'tags', 0), true);
    assert.equal(one('lengthEq', 'title', 9), true);
    assert.equal(one('matches', 'title', '^Flow'), true);
    assert.equal(one('matches', 'title', '('), false, 'an invalid pattern does not match');
    assert.equal(matchesRuleSet(item, { combine: 'any', items: [{ path: 'missing', op: 'exists' }, { path: 'count', op: 'eq', value: 3 }] }), true);
    assert.equal(matchesRuleSet(item, { combine: 'all', items: [] }), true);
});

test('Data block messages exist in English and pt-BR', () => {
    setLocale('pt-BR');
    assert.match(t('blocks.store.collectionInvalid', { nodeId: 'n', collection: 'X' }), /nome de coleção inválido/);
    setLocale('en');
    assert.match(t('blocks.store.collectionInvalid', { nodeId: 'n', collection: 'X' }), /invalid collection name/);
});
