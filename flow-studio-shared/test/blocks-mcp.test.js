'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runFlowStudioGraph, setLocale, validateFlowStudioGraph } = require('../lib');
const { mcpPermission, simulatedMcpResult } = require('../lib/blocks/mcp');

setLocale('en');

function graph(nodes, permissions) {
    const ids = nodes.map(node => node.id);
    return {
        version: 'flow-studio/v2',
        id: 'blocks-mcp',
        name: 'MCP block',
        start: 'start',
        ...(permissions ? { permissions } : {}),
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** Records every call and answers with `respond(server, tool, args)`. */
function fakeMcp(respond = (server, tool, args) => ({ server, tool, args })) {
    const calls = [];
    return { calls, async call(server, tool, args, signal) { calls.push({ server, tool, args, signal }); return respond(server, tool, args); } };
}

const codes = result => result.errors.map(issue => issue.code);

const node = (config = {}) => ({
    id: 'lookup', type: 'mcp',
    mcp: { server: 'docs', tool: 'search', args: { query: '{{topic}}', limit: '{{limit}}' }, permission: 'read', outputPath: 'found.items', ...config }
});

test('validation checks the config, the server id and literal argument names', () => {
    assert.deepEqual(codes(validateFlowStudioGraph(graph([node()], { allow: ['tool:read'] }))), []);
    assert.ok(codes(validateFlowStudioGraph(graph([node({ permission: 'admin' })]))).includes('mcp.config'));
    assert.ok(codes(validateFlowStudioGraph(graph([node({ server: 'bad server' })]))).includes('mcp.server'));
    assert.ok(codes(validateFlowStudioGraph(graph([node({ args: { '{{x}}': 'y' } })]))).includes('mcp.args'));
    const missing = graph([{ id: 'lookup', type: 'mcp' }]);
    assert.ok(codes(validateFlowStudioGraph(missing)).includes('mcp.config'));
});

test('the block calls the tool with mapped arguments and writes the result to state as an effect', async () => {
    const mcp = fakeMcp(() => ({ hits: ['a', 'b'] }));
    const result = await runFlowStudioGraph({
        graph: graph([node()], { allow: ['tool:read'] }),
        input: { topic: 'flows', limit: 3 },
        services: { mcp }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(mcp.calls.length, 1);
    assert.equal(mcp.calls[0].server, 'docs');
    assert.equal(mcp.calls[0].tool, 'search');
    assert.deepEqual(mcp.calls[0].args, { query: 'flows', limit: '3' });
    assert.ok(mcp.calls[0].signal instanceof AbortSignal);
    assert.deepEqual(result.finalContext.found.items, { hits: ['a', 'b'] });
    const effect = result.effects.find(item => item.toolId === 'block:mcp');
    assert.equal(effect.kind, 'read');
    assert.equal(effect.status, 'completed');
});

test('a call needing an ungranted permission is refused before the server is called', async () => {
    assert.equal(mcpPermission({ permission: 'write' }), 'tool:write');
    for (const permissions of [undefined, { allow: ['tool:read'] }, { allow: ['tool:*'], deny: ['tool:write'] }]) {
        const mcp = fakeMcp();
        const result = await runFlowStudioGraph({ graph: graph([node({ permission: 'write' })], permissions), input: { topic: 'x' }, services: { mcp } });
        assert.equal(result.status, 'failed', JSON.stringify(permissions));
        assert.match(result.error, /tool:write/);
        assert.equal(mcp.calls.length, 0);
    }
});

test('a permission that requires approval pauses the run before the call', async () => {
    const mcp = fakeMcp();
    const result = await runFlowStudioGraph({
        graph: graph([node({ permission: 'network' })], { requireApproval: ['tool:network'] }),
        input: { topic: 'x' },
        services: { mcp }
    });
    assert.equal(result.status, 'waiting', result.error);
    assert.equal(result.waiting.kind, 'gate');
    assert.equal(mcp.calls.length, 0);
});

test('a failing tool fails the node; a missing service fails outside simulation and simulates inside it', async () => {
    const failing = { async call() { throw new Error('tool exploded'); } };
    const failed = await runFlowStudioGraph({ graph: graph([node()], { allow: ['tool:read'] }), input: {}, services: { mcp: failing } });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /tool exploded/);

    const missing = await runFlowStudioGraph({ graph: graph([node()], { allow: ['tool:read'] }), input: {} });
    assert.equal(missing.status, 'failed');
    assert.match(missing.error, /host service "mcp"/);

    const simulated = await runFlowStudioGraph({ graph: graph([node()], { allow: ['tool:read'] }), input: { topic: 't', limit: 1 }, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    assert.deepEqual(simulated.finalContext.found.items, simulatedMcpResult('docs', 'search', { query: 't', limit: '1' }));
});
