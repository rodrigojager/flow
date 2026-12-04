'use strict';

// Native tool calling of agent steps (ADR-0017): the engine's tool loop with injected provider adapters.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runFlowStudioGraph, setLocale, validateFlowStudioGraph,
    agentToolEntries, blockToolForms, mcpToolName, toolResultContent, FLOW_TOOL_RESULT_MAX_CHARS, FLOW_AGENT_MAX_TOOL_CALLS
} = require('../lib');

setLocale('en');

const HOST = 'api.example.test';

function graph(agent, permissions = { allow: ['runner:invoke', 'tool:read', 'tool:network'], networkHosts: [HOST] }) {
    return {
        format: 'flow', id: 'agent-tools', name: 'Agent tools', start: 'start', permissions,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'agent' },
            { id: 'agent', type: 'agent', label: 'Agent', prompt: 'Find the items', runner: { providerId: 'fake' }, outputs: { answer: 'answer' }, next: 'end', ...agent },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** An adapter that asks for the given uses, one batch per turn, then answers `final`. */
function scriptedAdapter(batches, final = { output: { answer: 'done' }, summary: 'done' }) {
    const calls = [];
    const adapter = async args => {
        calls.push({ tools: args.tools, turns: args.turns });
        const index = calls.length - 1;
        if (index < batches.length) return { output: {}, text: `turn ${index}`, toolUses: batches[index], usage: { inputTokens: 10, outputTokens: 2 }, turnState: { turn: index } };
        return { ...final, usage: { inputTokens: 5, outputTokens: 1 } };
    };
    return { adapter, calls };
}

function fakeHttp() {
    const requests = [];
    return {
        requests,
        service: { async request(request) { requests.push(request); return { status: 200, headers: {}, json: { items: ['a', 'b'] } }; } }
    };
}

test('the registry lists the block forms and names MCP tools safely', async () => {
    const names = blockToolForms().map(entry => entry.form.name).sort();
    assert.deepEqual(names, ['chart', 'data', 'database', 'documents', 'extract', 'generate_document', 'http', 'knowledge', 'notify']);
    assert.equal(mcpToolName('Git.Hub', 'list-issues'), 'mcp_git_hub_list_issues');
    const long = mcpToolName('server', 'x'.repeat(100));
    assert.equal(long.length, 64);
    assert.match(long, /_[0-9a-f]{6}$/);
    const cut = toolResultContent('y'.repeat(FLOW_TOOL_RESULT_MAX_CHARS + 10));
    assert.ok(cut.startsWith('y'.repeat(FLOW_TOOL_RESULT_MAX_CHARS)));
    assert.match(cut, /cut this result/);
    const entries = await agentToolEntries({ id: 'a', type: 'agent', label: 'A', agentTools: [{ use: 'http', config: { method: 'GET' } }], tools: [{ id: 'build', name: 'Build', command: 'npm' }] }, {});
    assert.deepEqual(entries.map(entry => entry.spec.name), ['http', 'command_build']);
    assert.equal(entries[0].effect, 'read', 'a fixed GET only reads');
    assert.ok(!('method' in entries[0].spec.inputSchema.properties), 'a fixed field is not offered to the model');
});

test('an HTTP tool call runs through the block, its result goes back and the final outputs apply', async () => {
    const http = fakeHttp();
    const { adapter, calls } = scriptedAdapter([[{ id: 'use-1', name: 'http', input: { method: 'GET', url: `https://${HOST}/items` } }]]);
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }), runnerAdapters: { fake: adapter }, services: { http: http.service } });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.answer, 'done');
    assert.equal(http.requests.length, 1);
    assert.equal(http.requests[0].url, `https://${HOST}/items`);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].tools.map(tool => tool.name), ['http']);
    assert.deepEqual(calls[0].turns, []);
    const turn = calls[1].turns[0];
    assert.equal(turn.text, 'turn 0');
    assert.deepEqual(turn.state, { turn: 0 });
    assert.deepEqual(turn.results, [{ useId: 'use-1', content: JSON.stringify({ items: ['a', 'b'] }) }]);
    assert.ok(!('toolInput' in result.finalContext) && !('toolResult' in result.finalContext), 'the scratch state stays out of the run state');
    const called = result.events.find(event => event.kind === 'tool.called');
    assert.deepEqual({ ...called.detail, effect: undefined }, { useId: 'use-1', name: 'http', source: 'block', input: { method: 'GET', url: `https://${HOST}/items` }, effect: undefined });
    assert.ok(result.events.some(event => event.kind === 'tool.completed' && event.detail.useId === 'use-1'));
    assert.equal(result.usage.inputTokens, 15, 'usage adds up per turn');
});

test('an unlisted tool is refused and the model is told so', async () => {
    const { adapter, calls } = scriptedAdapter([[{ id: 'u', name: 'chart', input: { kind: 'bar', rows: [] } }]]);
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }), runnerAdapters: { fake: adapter }, services: { http: fakeHttp().service } });
    assert.equal(result.status, 'completed', result.error);
    const answer = calls[1].turns[0].results[0];
    assert.equal(answer.isError, true);
    assert.match(answer.content, /not offered/);
    assert.ok(result.events.some(event => event.kind === 'tool.refused' && event.detail.name === 'chart'));
});

test('a denied permission refuses the call', async () => {
    const http = fakeHttp();
    const { adapter, calls } = scriptedAdapter([[{ id: 'u', name: 'http', input: { method: 'GET', url: `https://${HOST}/items` } }]]);
    const permissions = { allow: ['runner:invoke', 'tool:read', 'tool:network'], deny: ['tool:network'], networkHosts: [HOST] };
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }, permissions), runnerAdapters: { fake: adapter }, services: { http: http.service } });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(http.requests.length, 0);
    assert.match(calls[1].turns[0].results[0].content, /"tool:network" is not allowed/);
});

test('a permission that needs approval refuses the call instead of pausing', async () => {
    const { adapter, calls } = scriptedAdapter([[{ id: 'u', name: 'http', input: { method: 'GET', url: `https://${HOST}/items` } }]]);
    const permissions = { allow: ['runner:invoke', 'tool:read'], requireApproval: ['tool:network'], networkHosts: [HOST] };
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }, permissions), runnerAdapters: { fake: adapter }, services: { http: fakeHttp().service } });
    assert.equal(result.status, 'completed', result.error);
    assert.match(calls[1].turns[0].results[0].content, /approval/);
});

test('a mutating tool without tool:mutate is refused; with it, it runs', async () => {
    const http = fakeHttp();
    const post = [{ id: 'u', name: 'http', input: { method: 'POST', url: `https://${HOST}/items`, body: { a: 1 } } }];
    const first = scriptedAdapter([post]);
    const refused = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }), runnerAdapters: { fake: first.adapter }, services: { http: http.service } });
    assert.equal(refused.status, 'completed', refused.error);
    assert.match(first.calls[1].turns[0].results[0].content, /"tool:mutate" is not allowed/);
    assert.equal(http.requests.length, 0);
    const second = scriptedAdapter([post]);
    const permissions = { allow: ['runner:invoke', 'tool:read', 'tool:network', 'tool:mutate'], networkHosts: [HOST] };
    const allowed = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }, permissions), runnerAdapters: { fake: second.adapter }, services: { http: http.service } });
    assert.equal(allowed.status, 'completed', allowed.error);
    assert.equal(http.requests.length, 1);
    assert.equal(http.requests[0].method, 'POST');
});

test('an input off the tool schema is refused', async () => {
    const { adapter, calls } = scriptedAdapter([[{ id: 'u', name: 'http', input: { url: 42 } }]]);
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }), runnerAdapters: { fake: adapter }, services: { http: fakeHttp().service } });
    assert.equal(result.status, 'completed', result.error);
    assert.match(calls[1].turns[0].results[0].content, /does not match the tool schema/);
});

test(`the ${FLOW_AGENT_MAX_TOOL_CALLS + 1}st call fails the step`, async () => {
    const use = index => ({ id: `u${index}`, name: 'http', input: { method: 'GET', url: `https://${HOST}/items?i=${index}` } });
    const batches = Array.from({ length: FLOW_AGENT_MAX_TOOL_CALLS + 1 }, (_, index) => [use(index)]);
    const http = fakeHttp();
    const { adapter } = scriptedAdapter(batches);
    const result = await runFlowStudioGraph({ graph: graph({ agentTools: [{ use: 'http' }] }), runnerAdapters: { fake: adapter }, services: { http: http.service } });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /more than 20 tool calls/);
    assert.equal(http.requests.length, FLOW_AGENT_MAX_TOOL_CALLS);
});

test('the Data tool reads with find; MCP and command tools run through their paths', async () => {
    const stored = [{ id: 1, title: 'one' }];
    const data = {
        async find() { return stored; }, async insert() { return 0; }, async update() { return 0; },
        async filterNew(collection, items) { return items; }, async remove() { return 0; }, async prune() {}
    };
    const mcpCalls = [];
    const mcp = {
        async call(server, tool, args) { mcpCalls.push({ server, tool, args }); return { sum: Number(args.a) + Number(args.b) }; },
        async listTools() { return [{ name: 'sum', description: 'Adds', inputSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'] } }]; }
    };
    const { adapter, calls } = scriptedAdapter([[
        { id: 'd', name: 'data', input: { operation: 'find', collection: 'notes' } },
        { id: 'm', name: 'mcp_calc_sum', input: { a: '2', b: '3' } },
        { id: 'c', name: 'command_echo', input: { args: ['hi'] } }
    ]]);
    const toolAdapters = { echo: async args => ({ output: { echoed: args.tool.args } }) };
    const result = await runFlowStudioGraph({
        graph: graph({ agentTools: [{ use: 'store' }, { use: 'mcp:calc' }], tools: [{ id: 'echo', name: 'Echo', command: 'echo', effect: 'read' }] }),
        runnerAdapters: { fake: adapter }, toolAdapters, services: { data, mcp }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(calls[0].tools.map(tool => tool.name), ['data', 'mcp_calc_sum', 'command_echo']);
    const results = calls[1].turns[0].results;
    assert.deepEqual(results.map(item => item.isError), [undefined, undefined, undefined], JSON.stringify(results));
    assert.equal(results[0].content, JSON.stringify(stored));
    assert.equal(results[1].content, JSON.stringify({ sum: 5 }));
    assert.deepEqual(mcpCalls, [{ server: 'calc', tool: 'sum', args: { a: '2', b: '3' } }]);
    assert.deepEqual(JSON.parse(results[2].content), { echoed: ['hi'] });
});

test('validation: a listed mutating tool forbids onError.retry; unknown use, missing config and the limit range are errors', () => {
    const issues = value => { const result = validateFlowStudioGraph(value); return [...result.errors, ...result.warnings.map(issue => ({ ...issue, kind: 'warning' }))]; };
    const retrying = issues(graph({ agentTools: [{ use: 'http' }], onError: { retry: { times: 2 } } }));
    assert.ok(retrying.some(issue => issue.code === 'onError.retry.unsafe'), JSON.stringify(retrying));
    const readOnly = issues(graph({ agentTools: [{ use: 'http', config: { method: 'GET' } }], onError: { retry: { times: 2 } } }));
    assert.ok(!readOnly.some(issue => issue.code === 'onError.retry.unsafe'), 'a fixed GET may be retried');
    const unknown = issues(graph({ agentTools: [{ use: 'teleport' }, { use: 'notify' }], maxToolCalls: 500 }));
    const codes = unknown.map(issue => issue.code);
    assert.ok(codes.includes('agentTools.unknown'));
    assert.ok(codes.includes('agentTools.requiredConfig'));
    assert.ok(codes.includes('agentTools.maxToolCalls'));
    const harness = issues(graph({ agentTools: [{ use: 'http' }], runner: { providerId: 'codex' } }));
    assert.ok(harness.some(issue => issue.code === 'agentTools.ignored' && issue.kind === 'warning'));
});

test('an agent without tools calls its adapter exactly as before', async () => {
    let received;
    const result = await runFlowStudioGraph({
        graph: graph({}),
        runnerAdapters: { fake: async args => { received = args; return { output: { answer: 'plain' } }; } }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.answer, 'plain');
    assert.ok(!('tools' in received) && !('turns' in received));
    assert.ok(!result.events.some(event => event.kind.startsWith('tool.')));
});
