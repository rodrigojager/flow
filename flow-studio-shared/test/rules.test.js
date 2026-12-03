'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { test } = require('node:test');
const {
    applyGraphRules,
    applyRouterRules,
    authorFlowStudioGraph,
    BLOCK_HANDLERS,
    compileRuleSet,
    createFlowStudioAuthorPrompt,
    createSimulatedAuthorAdapter,
    describeFlowStudioGraph,
    explainFlow,
    matchesRuleSet,
    runFlowStudioGraph,
    setLocale,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

/** A router whose two edges lead to `yes` and `no`; `extra` holds either `rules` or `condition`. */
function routerGraph(extra) {
    return {
        version: 'flow-studio/v2', id: 'rules-router', name: 'Rules router', start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'route' },
            { id: 'route', type: 'router', label: 'Route', ...extra },
            { id: 'yes', type: 'end', label: 'Yes' },
            { id: 'no', type: 'end', label: 'No' }
        ],
        edges: [
            { id: 'route-yes', from: 'route', to: 'yes', guard: 'condition === true', priority: 0 },
            { id: 'route-no', from: 'route', to: 'no', guard: 'condition === false', priority: 1 }
        ]
    };
}

async function routeTaken(graph, input) {
    const result = await runFlowStudioGraph({ graph, input, simulationMode: true });
    assert.equal(result.status, 'completed', result.error);
    return result.events.some(event => event.nodeId === 'yes') ? 'yes' : 'no';
}

/** Evaluates a compiled condition the way the engine binds it (`context` is the run state). */
function evaluateCompiled(condition, context) {
    return Boolean(vm.runInNewContext(`(${condition})`, { context: JSON.parse(JSON.stringify(context)) }));
}

test('a compiled rule routes like the hand-written condition', async () => {
    const rules = { combine: 'all', items: [{ path: 'news.fresh', op: 'lengthGt', value: 0 }, { path: 'news.source', op: 'ne', value: 'blocked' }] };
    const compiled = applyGraphRules(routerGraph({ rules }));
    const handWritten = routerGraph({ condition: 'Array.isArray(context.news?.fresh) && context.news.fresh.length > 0 && context.news?.source !== "blocked"' });
    assert.equal(compiled.nodes[1].condition, compileRuleSet(rules));
    assert.equal(validateFlowStudioGraph(compiled).valid, true);
    assert.deepEqual(validateFlowStudioGraph(compiled).warnings.filter(issue => issue.code.startsWith('rules.')), []);
    const inputs = [
        { news: { fresh: [{ title: 'a' }], source: 'bbc' } },
        { news: { fresh: [], source: 'bbc' } },
        { news: { fresh: [{ title: 'a' }], source: 'blocked' } },
        {}
    ];
    const routes = [];
    for (const input of inputs) {
        const byRules = await routeTaken(compiled, input);
        assert.equal(byRules, await routeTaken(handWritten, input), JSON.stringify(input));
        routes.push(byRules);
    }
    assert.deepEqual(routes, ['yes', 'no', 'no', 'no']);
});

test('every operator compiles to the semantics of the Data block rule sets', () => {
    const states = [
        { v: 5 }, { v: 0 }, { v: '5' }, { v: 'banana' }, { v: 'Banana split' }, { v: ['a', 'b'] }, { v: [{ id: 1 }] },
        { v: [] }, { v: '' }, { v: null }, { v: true }, { v: { id: 1 } }, {}
    ];
    const rules = [
        { op: 'exists' }, { op: 'notExists' },
        { op: 'eq', value: 5 }, { op: 'eq', value: 'banana' }, { op: 'eq', value: { id: 1 } }, { op: 'eq', value: null }, { op: 'eq', value: true },
        { op: 'ne', value: 5 }, { op: 'ne', value: ['a', 'b'] },
        { op: 'gt', value: 3 }, { op: 'gte', value: 5 }, { op: 'lt', value: 'c' }, { op: 'lte', value: 0 }, { op: 'gt', value: { a: 1 } },
        { op: 'contains', value: 'an' }, { op: 'contains', value: 'a' }, { op: 'contains', value: { id: 1 } },
        { op: 'lengthGt', value: 1 }, { op: 'lengthGt', value: 'x' }, { op: 'lengthEq', value: 0 }, { op: 'lengthEq', value: '2' },
        { op: 'matches', value: '^B.n' }, { op: 'matches', value: 'an+a$' }
    ];
    for (const rule of rules) {
        const set = { combine: 'all', items: [{ path: 'v', ...rule }] };
        const condition = compileRuleSet(set);
        for (const state of states) {
            assert.equal(evaluateCompiled(condition, state), matchesRuleSet(state, set), `${JSON.stringify(rule)} on ${JSON.stringify(state)}`);
        }
    }
    const any = { combine: 'any', items: [{ path: 'a', op: 'eq', value: 1 }, { path: 'b.c', op: 'exists' }] };
    for (const state of [{ a: 1 }, { b: { c: 0 } }, { a: 2, b: {} }]) assert.equal(evaluateCompiled(compileRuleSet(any), state), matchesRuleSet(state, any));
    assert.equal(compileRuleSet({ combine: 'all', items: [] }), 'true');
});

test('rule values with words the engine refuses still compile to a valid, working condition', async () => {
    const rules = { combine: 'all', items: [{ path: 'job.process', op: 'eq', value: 'require the constructor' }] };
    const graph = applyGraphRules(routerGraph({ rules }));
    assert.equal(validateFlowStudioGraph(graph).valid, true, JSON.stringify(validateFlowStudioGraph(graph).errors));
    assert.equal(await routeTaken(graph, { job: { process: 'require the constructor' } }), 'yes');
    assert.equal(await routeTaken(graph, { job: { process: 'other' } }), 'no');
});

test('the validator reports invalid rules, stale conditions and rules outside routers', () => {
    assert.throws(() => compileRuleSet({ combine: 'all', items: [{ path: '__proto__.polluted', op: 'exists' }] }), /not a state path/);
    assert.throws(() => compileRuleSet({ combine: 'all', items: [{ path: 'a', op: 'matches', value: '(' }] }), /regular expression/);
    assert.throws(() => compileRuleSet({ combine: 'all', items: [{ path: 'a', op: 'gt' }] }), /needs a value/);

    const invalid = validateFlowStudioGraph(routerGraph({ rules: { combine: 'all', items: [{ path: 'a..b', op: 'exists' }] }, condition: 'true' }));
    assert.equal(invalid.valid, false);
    assert.ok(invalid.errors.some(issue => issue.code === 'rules.invalid' && issue.path === 'nodes/1/rules'), JSON.stringify(invalid.errors));

    const stale = validateFlowStudioGraph(routerGraph({ rules: { combine: 'all', items: [{ path: 'a', op: 'exists' }] }, condition: 'context.a === 1' }));
    assert.ok(stale.warnings.some(issue => issue.code === 'rules.conditionStale' && issue.path === 'nodes/1/condition'));

    const notRouter = routerGraph({ condition: 'true' });
    notRouter.nodes[0].rules = { combine: 'all', items: [] };
    assert.ok(validateFlowStudioGraph(notRouter).warnings.some(issue => issue.code === 'rules.notRouter'));

    const plain = { id: 'x', type: 'agent', label: 'X', rules: { combine: 'all', items: [] } };
    assert.equal(applyRouterRules(plain), plain);
});

test('the author prompt carries every block hint and the rule set hint', () => {
    const prompt = createFlowStudioAuthorPrompt({ instruction: 'Monitor news' });
    for (const handler of BLOCK_HANDLERS) {
        assert.ok(prompt.includes(handler.authoring.summary), `summary of ${handler.type}`);
        assert.ok(prompt.includes(JSON.stringify(handler.authoring.example)), `example of ${handler.type}`);
    }
    assert.match(prompt, /prefer "rules"/);
    assert.match(prompt, /"triggers"/);
});

test('authoring in simulated mode returns a draft that uses a new block type, without saving it', async () => {
    let seenPrompt = '';
    const simulated = createSimulatedAuthorAdapter();
    const adapter = async args => { seenPrompt = args.systemPrompt; return simulated(args); };
    const result = await authorFlowStudioGraph({ instruction: 'Read the news feeds and ask me to review them' }, adapter);
    const types = result.graph.nodes.map(node => node.type);
    assert.ok(types.includes('rss'), types.join());
    assert.ok(types.includes('dialog'), types.join());
    assert.equal(result.validation.valid, true, JSON.stringify(result.validation.errors));
    assert.deepEqual(result.graph.permissions.networkHosts, ['example.com']);
    assert.ok(seenPrompt.includes(BLOCK_HANDLERS.find(handler => handler.type === 'rss').authoring.summary));
    assert.match(result.summary, /rss, dialog/);

    const everything = await authorFlowStudioGraph({ instruction: 'http api, rss, data store, chart, notify, dialog and an mcp connector' }, createSimulatedAuthorAdapter());
    assert.deepEqual(everything.graph.nodes.map(node => node.type).slice(1, -1).sort(), BLOCK_HANDLERS.map(handler => handler.type).sort());
    assert.equal(everything.validation.valid, true, JSON.stringify(everything.validation.errors));
});

test('an authored router with rules gets its generated condition', async () => {
    const proposal = routerGraph({ rules: { combine: 'any', items: [{ path: 'score', op: 'gte', value: 7 }] } });
    const result = await authorFlowStudioGraph({ instruction: 'Route by score' }, async () => ({ graph: proposal }));
    assert.equal(result.graph.nodes[1].condition, compileRuleSet(proposal.nodes[1].rules));
    assert.equal(proposal.nodes[1].condition, undefined, 'the proposal object itself is not changed');
});

test('Explain this flow: the outline is plain text in the current locale; a model answer replaces it', async () => {
    const graph = applyGraphRules(routerGraph({ rules: { combine: 'all', items: [{ path: 'news.fresh', op: 'lengthGt', value: 0 }] } }));
    try {
        const english = await explainFlow(graph);
        assert.match(english, /^Rules router\nIt runs when you start it\.\nIt needs nothing to start\.\n\nSteps:\n1\. Start: /);
        assert.match(english, /goes one way when news\.fresh has more than 0 items/);
        assert.equal(english, describeFlowStudioGraph(graph));

        setLocale('pt-BR');
        const portuguese = await explainFlow(graph);
        assert.match(portuguese, /Ele roda quando você o inicia\./);
        assert.match(portuguese, /news\.fresh tem mais de 0 itens/);

        let prompt = '';
        const fromModel = await explainFlow(graph, async args => { prompt = args.systemPrompt; return '```json\n{"explanation": "Este fluxo escolhe um caminho."}\n```'; });
        assert.equal(fromModel, 'Este fluxo escolhe um caminho.');
        assert.match(prompt, /Brazilian Portuguese/);
        assert.equal(await explainFlow(graph, async () => ({ explanation: '' })), portuguese, 'an empty answer falls back to the outline');
    } finally {
        setLocale('en');
    }
});
