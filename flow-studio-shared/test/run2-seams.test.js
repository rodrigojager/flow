'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    FLOW_AGENT_MAX_TOOL_CALLS,
    FLOW_GRAPH_FORMAT,
    FLOW_MAX_GENERATED_SCREENS,
    FLOW_SCREEN_TOOLS,
    FLOW_STUDIO_NODE_TYPES,
    FLOW_TOOL_INPUT_PATH,
    FLOW_TOOL_RESULT_PATH,
    blockHandlerFor,
    runFlowStudioGraph,
    screenToolSpecs,
    validateFlowStudioGraphSchema
} = require('../lib');

const NEW_TYPES = ['panel', 'documents', 'extract', 'generate_document', 'knowledge', 'database'];

const CONFIGS = {
    panel: { title: 'Panel', surface: { components: [{ id: 'root', component: 'DataTable', data: 'rows' }], dataModel: {} }, data: { rows: 'rows' } },
    documents: { operation: 'convert', path: 'inbox/report.md', to: 'pdf', outputPath: 'out.documents' },
    extract: { schema: { type: 'object', properties: { number: { type: 'string' }, total: { type: 'number' }, paid: { type: 'boolean' } } }, from: 'text', outputPath: 'out.extract' },
    generate_document: { format: 'pdf', template: '# {{input.title}}', target: 'reports/out.pdf', outputPath: 'out.generate' },
    knowledge: { operation: 'index', index: 'manuals', folder: 'manuals', outputPath: 'out.knowledge' },
    database: { engine: 'postgres', connection: { host: 'db.local', port: 5432, database: 'sales', user: 'flow', passwordSecret: 'SALES_DB' }, statement: 'insert into t values (:v)', params: { v: 'input.v' }, changesData: true, outputPath: 'out.database' }
};

function configKey(type) {
    return type === 'generate_document' ? 'generateDocument' : type;
}

function graph(extra = {}, nodeExtra = {}) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'seams', name: 'Seams', start: 'agent',
        nodes: [
            { id: 'agent', type: 'agent', label: 'Agent', prompt: 'Hi', next: 'end', ...nodeExtra },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        ...extra
    };
}

function chain(types) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'new-blocks', name: 'New blocks', start: `n-${types[0]}`,
        nodes: [
            ...types.map((type, index) => ({ id: `n-${type}`, type, label: type, [configKey(type)]: CONFIGS[type], next: index + 1 < types.length ? `n-${types[index + 1]}` : 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['*'] }
    };
}

test('each new block type is a node type, and the run-2 constants hold their values', () => {
    for (const type of NEW_TYPES) assert.ok(FLOW_STUDIO_NODE_TYPES.includes(type), type);
    assert.equal(blockHandlerFor('generate_document').configKey, 'generateDocument');
    assert.equal(FLOW_AGENT_MAX_TOOL_CALLS, 20);
    assert.equal(FLOW_MAX_GENERATED_SCREENS, 5);
    assert.deepEqual([...FLOW_SCREEN_TOOLS], ['ask_person', 'show_panel']);
    assert.equal(FLOW_TOOL_INPUT_PATH, 'toolInput');
    assert.equal(FLOW_TOOL_RESULT_PATH, 'toolResult');
});

test('a graph with agentTools, maxToolCalls and budget.maxGeneratedScreens passes the schema', () => {
    const value = graph({ budget: { maxGeneratedScreens: 3 } }, { agentTools: [{ use: 'http' }, { use: 'database', config: { engine: 'sqlite' } }, { use: 'ask_person' }], maxToolCalls: 10 });
    assert.deepEqual(validateFlowStudioGraphSchema(value), []);
    assert.notDeepEqual(validateFlowStudioGraphSchema(graph({}, { maxToolCalls: 101 })), []);
    assert.notDeepEqual(validateFlowStudioGraphSchema(graph({}, { agentTools: [{ config: {} }] })), []);
    assert.notDeepEqual(validateFlowStudioGraphSchema(graph({ budget: { maxGeneratedScreens: 51 } })), []);
});

test('a graph with a top-level theme is refused', () => {
    assert.notDeepEqual(validateFlowStudioGraphSchema(graph({ theme: 'studio' })), []);
});

test('the screen tools are ask_person and show_panel', () => {
    assert.deepEqual(screenToolSpecs().map(spec => spec.name), ['ask_person', 'show_panel']);
});

test('the effect of each new block, and the database write when it changes data', () => {
    assert.deepEqual(NEW_TYPES.map(type => blockHandlerFor(type).effect), ['none', 'write', 'none', 'write', 'read', 'read']);
    const database = blockHandlerFor('database');
    assert.equal(database.effectOf({ id: 'd', type: 'database', label: 'd', database: { ...CONFIGS.database, changesData: false } }), 'read');
    assert.equal(database.effectOf({ id: 'd', type: 'database', label: 'd', database: CONFIGS.database }), 'write');
});

test('in simulation the new blocks write a deterministic sample at outputPath; the panel writes nothing', async () => {
    const first = await runFlowStudioGraph({ graph: chain(NEW_TYPES), input: { title: 'T', v: 1 }, simulationMode: true });
    assert.equal(first.status, 'completed', first.error);
    const second = await runFlowStudioGraph({ graph: chain(NEW_TYPES), input: { title: 'T', v: 1 }, simulationMode: true });
    assert.deepEqual(second.finalContext.out, first.finalContext.out);
    const out = first.finalContext.out;
    assert.deepEqual(out.documents, { format: 'pdf', path: 'inbox/report.pdf', bytes: 0 });
    assert.deepEqual(out.extract, { fields: { number: 'sample number', total: 1, paid: false }, confidence: { number: 1, total: 1, paid: 1 }, reviewed: [], corrected: [] });
    assert.deepEqual(out.generate, { format: 'pdf', path: 'reports/out.pdf', bytes: 0 });
    assert.equal(out.knowledge.index, 'manuals');
    assert.deepEqual(out.database, { columns: [], rows: [], rowCount: 0, changed: 0, truncated: false });
    assert.equal(first.finalContext.panel, undefined);
});
