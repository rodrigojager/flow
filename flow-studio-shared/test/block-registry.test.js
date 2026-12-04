'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    BLOCK_HANDLERS,
    FLOW_STUDIO_CORE_NODE_TYPES,
    FLOW_STUDIO_GRAPH_SCHEMA,
    FLOW_STUDIO_NODE_TYPES,
    FLOW_GRAPH_FORMAT,
    blockHandlerFor,
    nextRuns,
    registeredMessages,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph,
    validateFlowStudioInput
} = require('../lib');

const BLOCK_TYPES = ['http', 'rss', 'store', 'chart', 'notify', 'dialog', 'mcp', 'panel', 'documents', 'extract', 'generate_document', 'knowledge', 'database'];

/** The node field of each block's config: the type, except generate_document. */
const CONFIG_KEYS = Object.fromEntries(BLOCK_TYPES.map(type => [type, type === 'generate_document' ? 'generateDocument' : type]));

const BLOCK_CONFIGS = {
    http: { method: 'GET', url: 'https://api.example.test/items?q={{input.query}}', responseAs: 'json', outputPath: 'http.items' },
    rss: { feeds: ['https://news.example.test/feed.xml'], maxItems: 10, sinceLastRun: true, outputPath: 'news.items' },
    store: { collection: 'news', operation: 'filterNew', key: 'link', from: 'news.items', where: { combine: 'all', items: [{ path: 'title', op: 'exists' }] }, outputPath: 'news.fresh' },
    chart: { kind: 'bar', data: 'news.fresh', groupBy: 'source', value: 'count', formats: ['png', 'svg'], outputPath: 'charts.bySource' },
    notify: { channels: ['windows'], title: 'News', body: '{{news.summary}}', when: 'changes', changesFrom: 'news.fresh' },
    dialog: {
        title: 'Approve?',
        surface: { components: [{ id: 'root', component: 'Column', children: [] }], dataModel: {} },
        actions: [{ id: 'approve', label: 'Approve', style: 'primary', decision: 'continue' }, { id: 'discard', label: 'Discard', decision: 'fail' }],
        channels: ['app', 'studio'],
        outputPath: 'review.answer'
    },
    mcp: { server: 'fetch', tool: 'fetch', args: { url: '{{input.url}}' }, permission: 'network', outputPath: 'mcp.result' },
    panel: {
        id: 'news', title: 'News by source',
        surface: { components: [{ id: 'root', component: 'DataTable', data: 'items' }], dataModel: {} },
        data: { items: 'news.fresh' }, channels: ['studio', 'app']
    },
    documents: { operation: 'read', path: 'inbox/invoice.pdf', outputPath: 'document' },
    extract: { schema: { type: 'object', properties: { number: { type: 'string' }, total: { type: 'number' } } }, from: 'document', threshold: 0.8, outputPath: 'invoice' },
    generate_document: { format: 'xlsx', sheets: [{ name: 'Invoices', from: 'invoices', columns: [{ key: 'number', label: 'Number' }] }], target: 'reports/invoices.xlsx', outputPath: 'report' },
    knowledge: { operation: 'ask', index: 'manuals', question: '{{input.query}}', limit: 5, outputPath: 'passages' },
    database: { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'select * from orders where id = :id', params: { id: 'invoice.fields.number' }, outputPath: 'orders' }
};

function allBlocksGraph(overrides = {}) {
    const blockNodes = BLOCK_TYPES.map((type, index) => ({
        id: `block-${type}`,
        type,
        label: `Block ${type}`,
        [CONFIG_KEYS[type]]: BLOCK_CONFIGS[type],
        next: index + 1 < BLOCK_TYPES.length ? `block-${BLOCK_TYPES[index + 1]}` : 'end'
    }));
    return {
        format: FLOW_GRAPH_FORMAT,
        id: 'all-blocks',
        name: 'All blocks',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'block-http', input: { schema: { type: 'object', properties: { query: { type: 'string' } } } } },
            ...blockNodes,
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        triggers: [{ id: 'every-30m', kind: 'schedule', enabled: true, schedule: { every: '30m', window: { from: '06:00', to: '23:00' }, tz: 'America/Sao_Paulo' }, overlap: 'skip', catchUp: 'once', mode: 'simulate' }],
        permissions: { allow: ['tool:network'], networkHosts: ['api.example.test', 'news.example.test'] },
        budget: { maxSteps: 50, maxDurationMs: 30_000 },
        ...overrides
    };
}

test('the registry lists the thirteen block types after the core types', () => {
    assert.deepEqual(BLOCK_HANDLERS.map(handler => handler.type), BLOCK_TYPES);
    assert.deepEqual(FLOW_STUDIO_NODE_TYPES, [...FLOW_STUDIO_CORE_NODE_TYPES, ...BLOCK_TYPES]);
    for (const handler of BLOCK_HANDLERS) {
        assert.equal(handler.configKey, CONFIG_KEYS[handler.type]);
        assert.equal(blockHandlerFor(handler.type), handler);
        assert.ok(handler.authoring.summary.length > 0);
    }
    assert.equal(blockHandlerFor('agent'), undefined);
    const nodeSchema = FLOW_STUDIO_GRAPH_SCHEMA.$defs.node;
    for (const type of BLOCK_TYPES) {
        assert.ok(nodeSchema.properties.type.enum.includes(type), `schema type enum has ${type}`);
        assert.equal(nodeSchema.properties[CONFIG_KEYS[type]], blockHandlerFor(type).configSchema);
    }
    assert.ok(nodeSchema.properties.rules && nodeSchema.properties.input, 'rules and input are node fields');
    assert.ok(FLOW_STUDIO_GRAPH_SCHEMA.properties.triggers, 'triggers is a graph field');
});

test('a graph using every block type with valid configs validates', () => {
    const result = validateFlowStudioGraph(allBlocksGraph());
    assert.deepEqual(result.errors, []);
    assert.equal(result.valid, true);
});

test('an unknown node type fails validation', () => {
    const graph = allBlocksGraph();
    graph.nodes[1] = { ...graph.nodes[1], type: 'teleport' };
    const result = validateFlowStudioGraph(graph);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(issue => issue.code === 'node.type'), JSON.stringify(result.errors));
});

test('a block without its config or with an invalid config fails with node-relative paths', () => {
    const missing = allBlocksGraph();
    delete missing.nodes[1].http;
    const missingResult = validateFlowStudioGraph(missing);
    assert.equal(missingResult.valid, false);
    assert.ok(missingResult.errors.some(issue => issue.code === 'http.config' && issue.path === 'nodes/1/http'), JSON.stringify(missingResult.errors));

    const invalid = allBlocksGraph();
    invalid.nodes[1].http = { ...BLOCK_CONFIGS.http, method: 'FETCH' };
    const invalidResult = validateFlowStudioGraph(invalid);
    assert.equal(invalidResult.valid, false);
    assert.ok(invalidResult.errors.some(issue => issue.code === 'http.config' && issue.path === 'nodes/1/http/method'), JSON.stringify(invalidResult.errors));

    const unsafe = allBlocksGraph();
    unsafe.nodes[1].http = { ...BLOCK_CONFIGS.http, outputPath: '__proto__.polluted' };
    assert.ok(validateFlowStudioGraph(unsafe).errors.some(issue => issue.code === 'state.output.unsafe'));
});

test('blocks pass through in simulation and fail without their host service otherwise', async () => {
    const simulated = await runFlowStudioGraph({ graph: allBlocksGraph(), input: { query: 'flow' }, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    for (const type of BLOCK_TYPES) assert.ok(simulated.visited.includes(`block-${type}`));
    assert.equal(simulated.finalContext.query, 'flow');

    setLocale('en');
    const real = await runFlowStudioGraph({ graph: allBlocksGraph(), input: {} });
    assert.equal(real.status, 'failed');
    // http (E3) is delivered: without its host service a real run stops there.
    assert.equal(real.error, t('blocks.serviceMissing', { type: 'http', service: 'http' }));
    assert.match(real.error, /needs the host service "http"/);
});

test('the block runtime pauses on a dialog checkpoint and keeps waiting until an answer arrives', async () => {
    const handler = blockHandlerFor('dialog');
    const original = handler.execute;
    handler.execute = async (node, context, runtime) => {
        await runtime.pause({ type: 'dialog', graphId: runtime.graph.id, nodeId: node.id, label: node.dialog.title }, { channels: node.dialog.channels });
        return { context };
    };
    try {
        const graph = allBlocksGraph({ start: 'block-dialog' });
        const first = await runFlowStudioGraph({ graph, simulationMode: true });
        assert.equal(first.status, 'waiting', first.error);
        assert.equal(first.waiting.kind, 'dialog');
        assert.equal(first.waiting.nodeId, 'block-dialog');
        const checkpoint = first.checkpoints.find(item => item.id === first.waiting.checkpointId);
        assert.equal(checkpoint.reason, 'dialog');
        assert.equal(checkpoint.nextNodeId, 'block-dialog');
        assert.equal(checkpoint.metadata.interaction.type, 'dialog');

        const stillWaiting = await runFlowStudioGraph({ graph, simulationMode: true, resume: { checkpoint } });
        assert.equal(stillWaiting.status, 'waiting');
        assert.equal(stillWaiting.waiting.kind, 'dialog');
    } finally {
        handler.execute = original;
    }
});

test('block effects are recorded once and skipped on replay', async () => {
    const handler = blockHandlerFor('notify');
    const original = handler.execute;
    let sends = 0;
    handler.execute = async (node, context, runtime) => {
        const sent = await runtime.withEffect('message', `notify:${runtime.runId}:${node.id}`, async () => { sends += 1; return { ok: true }; });
        const artifact = runtime.addArtifact({ kind: 'json', name: 'notify-result', payload: sent });
        return { context: { ...context, notified: { sent, artifactId: artifact.id, title: runtime.resolveTemplate('Hi {{who}}', { who: 'Ana' }) } } };
    };
    try {
        const graph = allBlocksGraph({ start: 'block-notify' });
        const first = await runFlowStudioGraph({ graph, runId: 'run-effects', simulationMode: true });
        assert.equal(first.status, 'completed', first.error);
        assert.equal(sends, 1);
        assert.deepEqual(first.finalContext.notified.sent, { ok: true });
        assert.equal(first.finalContext.notified.title, 'Hi Ana');
        assert.ok(first.artifacts.some(item => item.id === first.finalContext.notified.artifactId && item.nodeId === 'block-notify'));
        const effect = first.effects.find(item => item.toolId === 'block:notify');
        assert.equal(effect.status, 'completed');
        assert.equal(effect.kind, 'message');

        const replay = await runFlowStudioGraph({ graph, runId: 'run-effects', simulationMode: true, effects: first.effects });
        assert.equal(replay.status, 'completed', replay.error);
        assert.equal(sends, 1, 'the replay did not send again');
        assert.ok(replay.events.some(event => event.kind === 'effect.skipped'));
    } finally {
        handler.execute = original;
    }
});

test('messages translate with placeholders, fall back to English and keep key parity', () => {
    setLocale('pt-BR');
    assert.equal(t('blocks.serviceMissing', { type: 'rss', service: 'http' }), 'O bloco rss precisa do serviço "http" do host, que esta execução não fornece.');
    setLocale('en');
    assert.equal(t('blocks.serviceMissing', { type: 'rss', service: 'http' }), 'The rss block needs the host service "http", which this run does not provide.');
    assert.equal(t('blocks.no-such-key'), 'blocks.no-such-key');
    for (const [namespace, bundles] of Object.entries(registeredMessages())) {
        assert.deepEqual(Object.keys(bundles['pt-BR']).sort(), Object.keys(bundles.en).sort(), `key parity in ${namespace}`);
    }
    for (const type of BLOCK_TYPES) assert.notEqual(t(`blocks.${type}.summary`), `blocks.${type}.summary`);
});

test('the input, schedule and rules stubs keep their contracts', () => {
    assert.deepEqual(validateFlowStudioInput(allBlocksGraph(), { anything: true }), { valid: true, errors: [] });
    // nextRuns is implemented by E8 (schedule.test.js covers its timing).
    assert.equal(nextRuns(allBlocksGraph().triggers[0], new Date(), 3).length, 3);
});
