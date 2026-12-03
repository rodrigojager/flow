'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runFlowStudioGraph, setLocale, validateFlowStudioGraph, onErrorRetryDelay } = require('../lib');

setLocale('en');

/** A straight line of nodes linked by `next`, from `start` to `end`. */
function graph(nodes, extra = {}) {
    const ids = nodes.map(node => node.id);
    return {
        format: 'flow',
        id: 'on-error',
        name: 'On error',
        start: 'start',
        permissions: { allow: ['tool:command', 'tool:write', 'runner:invoke'] },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, next: ids[index + 1] || 'end', ...node })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        ...extra
    };
}

/** A runner that fails `failures` times, then answers `output`. */
function flakyRunner(failures, output = { answer: 'ok' }) {
    const state = { calls: 0 };
    state.adapter = async () => {
        state.calls += 1;
        if (state.calls <= failures) throw new Error(`failure ${state.calls}`);
        return { output };
    };
    return state;
}

test('a node failing twice then succeeding with retry.times 2 makes three attempts, two node.retry events and the backoff delays', async () => {
    const runner = flakyRunner(2);
    const result = await runFlowStudioGraph({
        graph: graph([{ id: 'ask', type: 'agent', prompt: 'p', runner: { providerId: 'flaky' }, outputs: { answer: 'answer' }, onError: { retry: { times: 2, delayMs: 20, backoff: 'exponential' } } }]),
        runnerAdapters: { flaky: runner.adapter }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(runner.calls, 3);
    assert.equal(result.finalContext.answer, 'ok');
    const retries = result.events.filter(event => event.kind === 'node.retry');
    assert.equal(retries.length, 2);
    assert.deepEqual(retries.map(event => event.detail), [
        { attempt: 1, delayMs: 20, error: 'failure 1' },
        { attempt: 2, delayMs: 40, error: 'failure 2' }
    ]);
    assert.equal(result.events.filter(event => event.kind === 'node.enter' && event.nodeId === 'ask').length, 1, 'an attempt is not a step');
    assert.equal(onErrorRetryDelay({ times: 3, delayMs: 100 }, 3), 100, 'fixed backoff keeps the delay');
    assert.equal(onErrorRetryDelay({ times: 3, delayMs: 100, backoff: 'exponential' }, 3), 400);
});

test('then stop (the default) fails the run after the retries', async () => {
    const runner = flakyRunner(5);
    const result = await runFlowStudioGraph({
        graph: graph([{ id: 'ask', type: 'agent', prompt: 'p', runner: { providerId: 'flaky' }, onError: { retry: { times: 1, delayMs: 0 }, then: 'stop' } }]),
        runnerAdapters: { flaky: runner.adapter }
    });
    assert.equal(result.status, 'failed');
    assert.equal(runner.calls, 2);
    assert.equal(result.error, 'failure 2');
    assert.equal(result.events.filter(event => event.kind === 'node.handled').length, 0);
});

test('then continue merges the default output into the state and follows the node edges', async () => {
    const runner = flakyRunner(5);
    const result = await runFlowStudioGraph({
        graph: graph([
            { id: 'ask', type: 'agent', prompt: 'p', runner: { providerId: 'flaky' }, onError: { then: 'continue', output: { summary: { text: 'none', ok: false } } } },
            { id: 'after', type: 'transform', condition: '({ seen: summary.text })', outputs: { seen: 'seen' } }
        ], { state: { initial: { summary: { lang: 'en' } } } }),
        runnerAdapters: { flaky: runner.adapter }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(runner.calls, 1);
    assert.deepEqual(result.finalContext.summary, { lang: 'en', text: 'none', ok: false });
    assert.equal(result.finalContext.seen, 'none');
    const handled = result.events.find(event => event.kind === 'node.handled');
    assert.deepEqual(handled.detail, { then: 'continue', attempts: 1, error: 'failure 1' });
});

test('then goto moves to the named node with the error in the state', async () => {
    const runner = flakyRunner(5);
    const result = await runFlowStudioGraph({
        graph: graph([
            { id: 'ask', type: 'agent', prompt: 'p', runner: { providerId: 'flaky' }, onError: { retry: { times: 1, delayMs: 0 }, then: 'goto', goto: 'fallback' } },
            { id: 'skipped', type: 'transform', condition: '({ skipped: true })', next: 'end' },
            { id: 'fallback', type: 'transform', condition: '({ handled: error.nodeId })', next: 'end' }
        ]),
        runnerAdapters: { flaky: runner.adapter }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.error, { message: 'failure 2', nodeId: 'ask', attempts: 2 });
    assert.equal(result.finalContext.handled, 'ask');
    assert.equal(result.finalContext.skipped, undefined);
    const handled = result.events.find(event => event.kind === 'node.handled');
    assert.deepEqual(handled.detail, { then: 'goto', goto: 'fallback', attempts: 2, error: 'failure 2' });
});

test('onError works inside a fork branch, replacing the fork continueOnError', async () => {
    const runner = flakyRunner(5);
    const candidate = {
        format: 'flow', id: 'fork-on-error', name: 'Fork', start: 'fork', permissions: { allow: ['runner:invoke'] },
        nodes: [
            { id: 'fork', type: 'fork', label: 'Fork', fork: { branches: ['a', 'b'], join: 'join' } },
            { id: 'a', type: 'agent', label: 'A', prompt: 'p', runner: { providerId: 'flaky' }, next: 'join', onError: { then: 'continue', output: { a: 'default' } } },
            { id: 'b', type: 'transform', label: 'B', condition: '({ b: true })', next: 'join' },
            { id: 'join', type: 'join', label: 'Join', join: { strategy: 'all' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
    const result = await runFlowStudioGraph({ graph: candidate, runnerAdapters: { flaky: runner.adapter } });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.a, 'default');
    assert.equal(result.finalContext.b, true);
});

test('a mutating tool whose result is uncertain runs again only in a node that declares a retry', async () => {
    let calls = 0;
    const tool = { id: 'write', name: 'Write', command: 'write', effect: 'write', requiredPermissions: ['tool:write'], idempotencyKey: 'write-once' };
    const adapter = async () => { calls += 1; if (calls === 1) throw new Error('connection reset'); return { output: { written: true } }; };
    const retried = await runFlowStudioGraph({
        graph: graph([{ id: 'act', type: 'action', tools: [tool], onError: { retry: { times: 1, delayMs: 0 } } }]),
        toolAdapters: { write: adapter }
    });
    assert.equal(retried.status, 'completed', retried.error);
    assert.equal(calls, 2);
    assert.equal(retried.finalContext.written, true);
});

test('validation: a mutating command may retry only with an idempotency key; goto and onFailure are checked', () => {
    const command = (extra) => graph([{ id: 'cmd', type: 'command', command: { command: 'node', args: ['x.js'], effect: 'write', ...extra }, onError: { retry: { times: 2, delayMs: 10 } } }]);
    const unsafe = validateFlowStudioGraph(command({}));
    assert.ok(unsafe.errors.some(issue => issue.code === 'onError.retry.unsafe'), JSON.stringify(unsafe.errors));
    const keyed = validateFlowStudioGraph(command({ idempotencyKey: 'write-{{runId}}' }));
    assert.equal(keyed.errors.some(issue => issue.code === 'onError.retry.unsafe'), false, JSON.stringify(keyed.errors));

    const post = validateFlowStudioGraph(graph([{ id: 'post', type: 'http', http: { method: 'POST', url: 'https://a.test/x', responseAs: 'json', outputPath: 'r' }, onError: { retry: { times: 1, delayMs: 0 } } }], { permissions: { allow: ['tool:network'], networkHosts: ['a.test'] } }));
    assert.ok(post.errors.some(issue => issue.code === 'onError.retry.unsafe'), 'a mutating block has no key');
    const get = validateFlowStudioGraph(graph([{ id: 'get', type: 'http', http: { method: 'GET', url: 'https://a.test/x', responseAs: 'json', outputPath: 'r' }, onError: { retry: { times: 1, delayMs: 0 } } }], { permissions: { allow: ['tool:network'], networkHosts: ['a.test'] } }));
    assert.deepEqual(get.errors, []);

    const gotoMissing = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})', onError: { then: 'goto' } }]));
    assert.ok(gotoMissing.errors.some(issue => issue.code === 'onError.goto.required'));
    const gotoUnknown = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})', onError: { then: 'goto', goto: 'nowhere' } }]));
    assert.ok(gotoUnknown.errors.some(issue => issue.code === 'onError.goto.unknown'));

    const self = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})' }], { onFailure: { startFlow: 'on-error' } }));
    assert.ok(self.errors.some(issue => issue.code === 'onFailure.startFlow.self'));
    const email = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})' }], { onFailure: { notify: ['email'] } }));
    assert.ok(email.errors.some(issue => issue.code === 'onFailure.email.required'));
    const fine = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})' }], { onFailure: { notify: ['email', 'telegram'], email: { to: ['ops@example.test'] }, startFlow: 'incident' } }));
    assert.deepEqual(fine.errors, []);
});

test('the schema refuses the removed fields retries, retryDelayMs and continueOnError', () => {
    for (const extra of [{ retries: 2 }, { retryDelayMs: 100 }, { continueOnError: true }]) {
        const result = validateFlowStudioGraph(graph([{ id: 't', type: 'transform', condition: '({})', ...extra }]));
        assert.ok(result.errors.some(issue => issue.code === 'schema.invalid'), `${Object.keys(extra)[0]}: ${JSON.stringify(result.errors)}`);
    }
    const fork = validateFlowStudioGraph({
        format: 'flow', id: 'f', name: 'F', start: 'fork',
        nodes: [
            { id: 'fork', type: 'fork', label: 'Fork', fork: { branches: ['a'], join: 'join', continueOnError: true } },
            { id: 'a', type: 'transform', label: 'A', condition: '({})', next: 'join' },
            { id: 'join', type: 'join', label: 'Join', join: { strategy: 'all' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    });
    assert.ok(fork.errors.some(issue => issue.code === 'schema.invalid'));
});
