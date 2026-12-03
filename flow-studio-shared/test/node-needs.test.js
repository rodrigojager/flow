'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { setLocale, validateFlowStudioGraph } = require('../lib');

setLocale('en');

/** An input, one agent with `needs` on `runner` (or none), and an end. */
function graph(agent, extra = {}) {
    return {
        format: 'flow',
        id: 'needs',
        name: 'Needs',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'work' },
            { id: 'work', type: 'agent', label: 'Work', prompt: 'Write and run a script.', next: 'end', ...agent },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        ...extra
    };
}

const needsWarnings = result => result.warnings.filter(issue => issue.code === 'node.needs');

test('needs on a codex binding with an opencode fallback raise no warning', () => {
    const result = validateFlowStudioGraph(graph({ needs: ['code'], runner: { providerId: 'codex', fallbacks: [{ providerId: 'opencode' }] } }));
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.deepEqual(needsWarnings(result), []);
});

test('needs on another provider warn, naming the node and its needs', () => {
    const result = validateFlowStudioGraph(graph({ needs: ['browser', 'media'], runner: { providerId: 'local-llm' } }));
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    const [warning, ...rest] = needsWarnings(result);
    assert.equal(rest.length, 0);
    assert.equal(warning.path, 'nodes/1/needs');
    assert.match(warning.message, /"work" needs browser, media/);
});

test('a fallback on another provider also warns', () => {
    const result = validateFlowStudioGraph(graph({ needs: ['code'], runner: { providerId: 'codex', fallbacks: [{ providerId: 'local-llm' }] } }));
    assert.equal(needsWarnings(result).length, 1);
});

test('the runner kind decides when the binding names a runner', () => {
    const runners = [
        { id: 'oc', name: 'OpenCode', kind: 'opencode', capabilities: ['text'] },
        { id: 'api', name: 'API', kind: 'http', endpoint: 'http://127.0.0.1:9/', capabilities: ['text'] }
    ];
    const permissions = { networkHosts: ['127.0.0.1:9'] };
    assert.deepEqual(needsWarnings(validateFlowStudioGraph(graph({ needs: ['code'], runner: { runnerId: 'oc', providerId: 'opencode-go' } }, { runners, permissions }))), []);
    assert.equal(needsWarnings(validateFlowStudioGraph(graph({ needs: ['code'], runner: { runnerId: 'api', providerId: 'codex' } }, { runners, permissions }))).length, 1);
});

test('a node without needs never warns, and an unknown need is a schema error', () => {
    assert.deepEqual(needsWarnings(validateFlowStudioGraph(graph({ runner: { providerId: 'local-llm' } }))), []);
    const result = validateFlowStudioGraph(graph({ needs: ['teleport'], runner: { providerId: 'codex' } }));
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(issue => issue.code === 'schema.invalid' && issue.path.includes('needs')), JSON.stringify(result.errors));
});
