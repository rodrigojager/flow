'use strict';

// Native tool calling through Flow's own providers (ADR-0017): one agent step per protocol against a fake server.
const assert = require('node:assert/strict');
const { promises: fs } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runFlowStudioGraph, setLocale } = require('../../flow-studio-shared/lib');
const { createStandaloneProviderAdapter } = require('../lib/native-provider');
const { FlowStandaloneProviderService } = require('../lib/standalone-provider');
const { startFakeProviders, fakeProviderCatalog } = require('./helpers/fake-providers');

setLocale('en');

const HOST = 'api.example.test';
const TOOL_CALL = { name: 'http', input: { method: 'GET', url: `https://${HOST}/items` } };
const FINAL = '{"output":{"answer":"FOUND_TWO"},"summary":"done"}';
const HTTP_BODY = { items: ['a', 'b'] };

async function setup(t) {
    const configRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-provider-tools-'));
    const fake = await startFakeProviders({ toolCall: TOOL_CALL, finalText: FINAL });
    t.after(async () => { await fake.close(); await fs.rm(configRoot, { recursive: true, force: true }); });
    const catalog = fakeProviderCatalog();
    const fetcher = async () => new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } });
    const service = new FlowStandaloneProviderService({ configRoot, fetcher });
    for (const id of Object.keys(catalog)) await service.setApiKey(id, `fake-key-${id}`, { baseURL: `${fake.base}/${id}` });
    return { fake, adapter: createStandaloneProviderAdapter(service) };
}

async function runStep(adapter, providerId) {
    const requests = [];
    const result = await runFlowStudioGraph({
        graph: {
            format: 'flow', id: 'provider-tools', name: 'Provider tools', start: 'start',
            permissions: { allow: ['runner:invoke', 'tool:read', 'tool:network'], networkHosts: [HOST] },
            runners: [{ id: 'flow', name: 'Flow', kind: 'flow', providerId: 'flow', capabilities: ['text', 'tools'] }],
            modelProfiles: [{ id: `${providerId}/m`, name: 'M', providerId, runnerId: 'flow', modelId: `${providerId}/m` }],
            nodes: [
                { id: 'start', type: 'input', label: 'Start', next: 'agent' },
                {
                    id: 'agent', type: 'agent', label: 'Agent', prompt: 'Count the items', next: 'end',
                    runner: { runnerId: 'flow', providerId, modelId: `${providerId}/m` },
                    agentTools: [{ use: 'http' }], outputs: { answer: 'answer' }
                },
                { id: 'end', type: 'end', label: 'End' }
            ],
            edges: []
        },
        runnerAdapters: { flow: adapter },
        services: { http: { async request(request) { requests.push(request); return { status: 200, headers: {}, json: HTTP_BODY }; } } }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.answer, 'FOUND_TWO');
    assert.equal(requests.length, 1, 'the tool ran once through the HTTP block');
    assert.equal(result.usage.inputTokens, 30, 'usage adds up over both turns');
    return result;
}

const RESULT = JSON.stringify(HTTP_BODY);

test('OpenAI-compatible: tools as functions, the call answered with a tool message', async t => {
    const { fake, adapter } = await setup(t);
    await runStep(adapter, 'compat');
    const [first, second] = fake.requests.compat;
    assert.equal(first.tools[0].type, 'function');
    assert.equal(first.tools[0].function.name, 'http');
    assert.ok(!first.messages[0].content.includes('toolCalls'), 'the prompt no longer describes tools');
    assert.deepEqual(second.messages[1].tool_calls, [{ id: 'call-compat-1', type: 'function', function: { name: 'http', arguments: JSON.stringify(TOOL_CALL.input) } }]);
    assert.deepEqual(second.messages[2], { role: 'tool', tool_call_id: 'call-compat-1', content: RESULT });
});

test('OpenAI Responses: the output items come back with their ids, then a function_call_output', async t => {
    const { fake, adapter } = await setup(t);
    await runStep(adapter, 'openai');
    const [first, second] = fake.requests.openai;
    assert.deepEqual(first.tools.map(tool => [tool.type, tool.name]), [['function', 'http']]);
    assert.deepEqual(second.input.slice(1).map(item => item.type || item.role), ['reasoning', 'function_call', 'function_call_output']);
    assert.equal(second.input[2].id, 'fc_1');
    assert.deepEqual(second.input[3], { type: 'function_call_output', call_id: 'call-openai-1', output: RESULT });
});

test('Anthropic: tool_use goes back in the assistant turn and the result as a tool_result block', async t => {
    const { fake, adapter } = await setup(t);
    await runStep(adapter, 'anthropic');
    const [first, second] = fake.requests.anthropic;
    assert.equal(first.tools[0].name, 'http');
    assert.equal(first.tools[0].input_schema.type, 'object');
    assert.deepEqual(second.messages[1], { role: 'assistant', content: [{ type: 'text', text: 'Calling the tool.' }, { type: 'tool_use', id: 'toolu_1', name: 'http', input: TOOL_CALL.input }] });
    assert.deepEqual(second.messages[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: RESULT }] });
});

test('Google: the model part keeps its thought signature and the result is a functionResponse', async t => {
    const { fake, adapter } = await setup(t);
    const result = await runStep(adapter, 'google');
    const [first, second] = fake.requests.google;
    assert.equal(first.tools[0].functionDeclarations[0].name, 'http');
    assert.ok(!('additionalProperties' in first.tools[0].functionDeclarations[0].parameters), 'keywords the protocol refuses are dropped');
    assert.deepEqual(second.contents[1], { role: 'model', parts: [{ functionCall: { name: 'http', args: TOOL_CALL.input }, thoughtSignature: 'sig-1' }] });
    assert.deepEqual(second.contents[2], { role: 'user', parts: [{ functionResponse: { name: 'http', response: { content: RESULT } } }] });
    const called = result.events.find(event => event.kind === 'tool.called');
    assert.equal(called.detail.useId, 'call_0_0', 'an id is generated when the protocol gives none');
});
