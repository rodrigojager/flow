'use strict';

// Generated screens (ADR-0002): ask_person and show_panel in the agent tool loop, their limits, and keepScreen.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runFlowStudioGraph, setLocale, validateFlowStudioGraph,
    screenToolSpecs, generatedDialog, generatedPanel, keepScreen, surfaceDepth, FLOW_SCREEN_MAX_DEPTH, FLOW_MAX_GENERATED_SCREENS
} = require('../lib');

setLocale('en');

const ALLOW = { allow: ['runner:invoke', 'tool:read', 'ui:generate'] };

function graph(agent = {}, permissions = ALLOW, extra = {}) {
    return {
        format: 'flow', id: 'screens', name: 'Screens', start: 'start', permissions,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'agent', position: { x: 0, y: 0 } },
            {
                id: 'agent', type: 'agent', label: 'Agent', prompt: 'Ask the person', runner: { providerId: 'fake' },
                outputs: { answer: 'answer' }, agentTools: [{ use: 'ask_person' }, { use: 'show_panel' }], position: { x: 0, y: 200 }, ...agent
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ],
        edges: [{ id: 'agent-end', from: 'agent', to: 'end' }],
        ...extra
    };
}

/** An adapter that asks for the given uses, one batch per turn, then answers. */
function scriptedAdapter(batches) {
    const calls = [];
    const adapter = async args => {
        calls.push({ tools: args.tools, turns: args.turns });
        const index = calls.length - 1;
        if (index < batches.length) return { output: {}, text: `turn ${index}`, toolUses: batches[index], usage: { inputTokens: 10, outputTokens: 2 } };
        return { output: { answer: 'done' }, summary: 'done', usage: { inputTokens: 5, outputTokens: 1 } };
    };
    return { adapter, calls };
}

const question = (extra = {}) => ({
    title: 'Which channel?',
    message: 'Pick one.',
    surface: {
        components: [
            { id: 'root', component: 'Column', children: ['channel', 'note'] },
            {
                id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
                options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }], acceptTypedValue: false
            },
            {
                id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' },
                '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/note' } } }, message: 'A note is required.' }]
            }
        ],
        dataModel: { channel: [], note: '' }
    },
    ...extra
});

const panel = () => ({
    title: 'Results',
    surface: {
        components: [
            { id: 'root', component: 'DashboardGrid', children: ['total', 'rows'] },
            { id: 'total', component: 'KpiCard', label: 'Total', data: 'totals', field: 'count', span: 4 },
            { id: 'rows', component: 'DataTable', title: 'Rows', data: 'rows', columns: ['name'] }
        ]
    },
    data: { totals: [{ count: 2 }], rows: [{ name: 'a' }, { name: 'b' }] }
});

const answer = (action, data) => ({ action, data, by: 'local user', at: new Date().toISOString(), channel: 'studio' });

function recorder() {
    const opened = [];
    const closed = [];
    const panels = [];
    return {
        opened, closed, panels,
        services: {
            dialog: { async opened(request) { opened.push(request); }, async closed(runId, nodeId, value) { closed.push({ runId, nodeId, value }); } },
            panel: { async shown(runId, shown) { panels.push({ runId, shown }); } }
        }
    };
}

test('the screen tool specs describe both tools and the binding rules', () => {
    const specs = screenToolSpecs();
    assert.deepEqual(specs.map(spec => spec.name), ['ask_person', 'show_panel']);
    for (const spec of specs) {
        assert.match(spec.description, /"@path"/);
        assert.match(spec.description, /"@call"/);
        assert.match(spec.description, /dataModel/);
        assert.deepEqual(spec.inputSchema.required, ['title']);
    }
    assert.match(specs[0].description, /"variant"/);
    assert.ok('data' in specs[1].inputSchema.properties);
});

test('ask_person pauses with a dialog checkpoint; a valid answer goes back to the model and the step finishes', async () => {
    const { adapter, calls } = scriptedAdapter([[{ id: 'use-1', name: 'ask_person', input: question() }]]);
    const rec = recorder();
    const g = graph();
    const waiting = await runFlowStudioGraph({ graph: g, runnerAdapters: { fake: adapter }, services: rec.services });
    assert.equal(waiting.status, 'waiting', waiting.error);
    assert.equal(waiting.waiting.kind, 'dialog');
    assert.equal(waiting.waiting.nodeId, 'agent');
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    assert.equal(checkpoint.reason, 'dialog');
    assert.equal(checkpoint.nodeId, 'agent');
    assert.deepEqual(checkpoint.metadata.source, { kind: 'tool', tool: 'ask_person', useId: 'use-1' });
    assert.equal(checkpoint.metadata.dialog.title, 'Which channel?');
    assert.deepEqual(checkpoint.metadata.dialog.actions.map(action => action.id), ['submit']);
    assert.deepEqual(checkpoint.metadata.dialog.channels, ['studio', 'app']);
    assert.equal(checkpoint.metadata.loop.awaiting, 'use-1');
    assert.equal(checkpoint.metadata.loop.pending.uses[0].id, 'use-1');
    assert.equal(checkpoint.metadata.generatedScreens, 1);
    assert.equal(rec.opened.length, 1);
    assert.equal(rec.opened[0].nodeId, 'agent');
    assert.ok(waiting.events.some(event => event.kind === 'screen.generated' && event.detail.kind === 'dialog' && event.detail.useId === 'use-1'));
    assert.ok(waiting.events.some(event => event.kind === 'dialog.opened' && event.detail.source.kind === 'tool'));
    assert.equal(calls.length, 1);

    const invalid = await runFlowStudioGraph({ graph: g, runId: waiting.runId, runnerAdapters: { fake: adapter }, services: rec.services, resume: { checkpoint, answer: answer('submit', { channel: ['podcast'], note: 'x' }) } });
    assert.equal(invalid.status, 'waiting', 'an invalid answer is refused and the question stays open');
    assert.deepEqual(invalid.waiting.detail.answerErrors.map(error => error.field), ['channel']);
    assert.equal(calls.length, 1, 'the model is not called with a refused answer');

    const done = await runFlowStudioGraph({ graph: g, runId: waiting.runId, runnerAdapters: { fake: adapter }, services: rec.services, resume: { checkpoint, answer: answer('submit', { channel: ['blog'], note: 'ok' }) } });
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.finalContext.answer, 'done');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].turns[0].results, [{ useId: 'use-1', content: JSON.stringify({ action: 'submit', data: { channel: ['blog'], note: 'ok' } }) }]);
    assert.ok(done.events.some(event => event.kind === 'dialog.answered' && event.nodeId === 'agent' && event.detail.useId === 'use-1'));
    assert.ok(done.artifacts.some(artifact => artifact.kind === 'evidence' && artifact.payload.action === 'submit'));
    assert.equal(rec.closed.length, 1);
    assert.ok(done.visited.includes('end'));
});

test('invalid screens go back to the model with their problems', async () => {
    const many = { title: 'Many', surface: { components: [{ id: 'root', component: 'Column', children: Array.from({ length: 60 }, (_, i) => `t${i}`) }, ...Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, component: 'Text', text: `${i}` }))] } };
    assert.equal(many.surface.components.length, 61);
    const noVariant = question();
    delete noVariant.surface.components[1].variant;
    const unknown = { title: 'Unknown', surface: { components: [{ id: 'root', component: 'Gauge' }] } };
    const { adapter, calls } = scriptedAdapter([[
        { id: 'u-unknown', name: 'ask_person', input: unknown },
        { id: 'u-variant', name: 'ask_person', input: noVariant },
        { id: 'u-many', name: 'ask_person', input: many },
        { id: 'u-both', name: 'ask_person', input: { ...question(), describe: 'a form' } }
    ]]);
    const result = await runFlowStudioGraph({ graph: graph(), runnerAdapters: { fake: adapter }, services: recorder().services });
    assert.equal(result.status, 'completed', result.error);
    const results = calls[1].turns[0].results;
    assert.ok(results.every(item => item.isError), JSON.stringify(results));
    assert.match(results[0].content, /not valid/);
    assert.match(results[0].content, /Gauge/);
    assert.match(results[1].content, /variant/);
    assert.match(results[2].content, /61 components; the limit is 60/);
    assert.match(results[3].content, /exactly one of "surface" and "describe"/);
    assert.ok(!result.events.some(event => event.kind === 'screen.generated'), 'an invalid screen is never shown');
});

test('the tool is refused without ui:generate, and when it needs approval', async () => {
    for (const permissions of [{ allow: ['runner:invoke', 'tool:read'] }, { allow: ['runner:invoke', 'tool:read'], requireApproval: ['ui:generate'] }]) {
        const { adapter, calls } = scriptedAdapter([[{ id: 'u', name: 'ask_person', input: question() }]]);
        const result = await runFlowStudioGraph({ graph: graph({}, permissions), runnerAdapters: { fake: adapter }, services: recorder().services });
        assert.equal(result.status, 'completed', result.error);
        assert.match(calls[1].turns[0].results[0].content, /"ui:generate"/);
    }
});

test('show_panel emits panel.shown without waiting; the sixth screen of a run is refused', async () => {
    const uses = Array.from({ length: FLOW_MAX_GENERATED_SCREENS + 1 }, (_, i) => ({ id: `p${i}`, name: 'show_panel', input: panel() }));
    const { adapter, calls } = scriptedAdapter([uses]);
    const rec = recorder();
    const result = await runFlowStudioGraph({ graph: graph({ maxToolCalls: 10 }), runnerAdapters: { fake: adapter }, services: rec.services });
    assert.equal(result.status, 'completed', result.error);
    const shown = result.events.filter(event => event.kind === 'panel.shown');
    assert.equal(shown.length, FLOW_MAX_GENERATED_SCREENS);
    assert.equal(shown[0].detail.generated, true);
    assert.equal(shown[0].detail.useId, 'p0');
    assert.deepEqual(shown[0].detail.run.data.rows.rows.map(row => row.name), ['a', 'b']);
    assert.equal(rec.panels.length, FLOW_MAX_GENERATED_SCREENS);
    const results = calls[1].turns[0].results;
    assert.match(results[0].content, /panel "Results" is shown/);
    assert.equal(results[FLOW_MAX_GENERATED_SCREENS].isError, true);
    assert.match(results[FLOW_MAX_GENERATED_SCREENS].content, /already showed 5 generated screens/);

    const { adapter: one, calls: oneCalls } = scriptedAdapter([[{ id: 'a', name: 'show_panel', input: panel() }, { id: 'b', name: 'show_panel', input: panel() }]]);
    const limited = await runFlowStudioGraph({ graph: graph({}, ALLOW, { budget: { maxGeneratedScreens: 1 } }), runnerAdapters: { fake: one }, services: rec.services });
    assert.equal(limited.status, 'completed', limited.error);
    assert.match(oneCalls[1].turns[0].results[1].content, /already showed 1 generated screens/);
});

test('describe asks the screens service with the step binding; the limit counts it once', async () => {
    const requests = [];
    const services = {
        ...recorder().services,
        screens: { async generate(request) { requests.push(request); return { ok: true, recipe: { jgenui: 1, kind: 'dashboard', title: 'Gen', surface: panel().surface } }; } }
    };
    const { adapter, calls } = scriptedAdapter([[{ id: 'd', name: 'show_panel', input: { title: 'Generated', describe: 'a table of rows', data: panel().data } }]]);
    const result = await runFlowStudioGraph({ graph: graph(), runnerAdapters: { fake: adapter }, services });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'dashboard');
    assert.equal(requests[0].description, 'a table of rows');
    assert.equal(requests[0].binding.providerId, 'fake');
    assert.match(calls[1].turns[0].results[0].content, /is shown/);
    assert.equal(result.events.filter(event => event.kind === 'panel.shown').length, 1);
});

test('the generator usage counts against the run, failed screens included, and its limits stop the run', async () => {
    const screens = ok => ({
        async generate() {
            const usage = { inputTokens: 700, outputTokens: 300, costUsd: 0.5 };
            return ok ? { ok: true, recipe: { jgenui: 1, kind: 'dashboard', title: 'Gen', surface: panel().surface }, usage } : { ok: false, message: 'no recipe', usage };
        }
    });
    const turn = [{ id: 'd', name: 'show_panel', input: { title: 'Generated', describe: 'a table of rows', data: panel().data } }];
    const failed = scriptedAdapter([turn]);
    const counted = await runFlowStudioGraph({ graph: graph(), runnerAdapters: { fake: failed.adapter }, services: { ...recorder().services, screens: screens(false) } });
    assert.equal(counted.status, 'completed', counted.error);
    assert.ok(counted.usage.inputTokens >= 700, 'a refused describe still counts its tokens');
    assert.ok(counted.usage.costUsd >= 0.5);
    const limited = scriptedAdapter([turn]);
    const stopped = await runFlowStudioGraph({ graph: graph({}, ALLOW, { budget: { maxCostUsd: 0.1 } }), runnerAdapters: { fake: limited.adapter }, services: { ...recorder().services, screens: screens(true) } });
    assert.equal(stopped.status, 'failed');
    assert.match(stopped.error, /0\.1/);
});

test('limits: depth and size of a surface', () => {
    const deep = { components: Array.from({ length: FLOW_SCREEN_MAX_DEPTH + 1 }, (_, i) => i === FLOW_SCREEN_MAX_DEPTH ? { id: `c${i}`, component: 'Text', text: 'x' } : { id: i === 0 ? 'root' : `c${i}`, component: 'Card', child: `c${i + 1}` }) };
    assert.equal(surfaceDepth(deep), FLOW_SCREEN_MAX_DEPTH + 1);
    const result = generatedDialog({ title: 'Deep', surface: deep });
    assert.equal(result.ok, false);
    assert.match(result.problems.join(' '), /9 levels deep; the limit is 8/);
    assert.equal(generatedDialog(question()).ok, true);
    assert.equal(generatedPanel(panel()).ok, true);
});

test('keepScreen inserts a Dialog and a Panel after the step, and the graph validates', () => {
    const g = graph();
    const dialog = generatedDialog(question());
    const kept = keepScreen(g, { kind: 'dialog', afterNodeId: 'agent', title: dialog.dialog.title, message: dialog.dialog.message, surface: dialog.dialog.surface });
    assert.equal(kept.nodeId, 'kept-1');
    const node = kept.graph.nodes.find(item => item.id === 'kept-1');
    assert.equal(node.type, 'dialog');
    assert.deepEqual(node.dialog.channels, ['studio', 'app']);
    assert.equal(node.dialog.outputPath, 'screens.kept-1');
    assert.deepEqual(node.dialog.actions.map(action => action.id), ['submit']);
    assert.deepEqual(node.position, { x: 0, y: 360 });
    assert.deepEqual(node.dialog.surface, question().surface);
    assert.ok(kept.graph.edges.some(edge => edge.from === 'agent' && edge.to === 'kept-1'));
    assert.ok(kept.graph.edges.some(edge => edge.from === 'kept-1' && edge.to === 'end'));
    assert.ok(!kept.graph.edges.some(edge => edge.from === 'agent' && edge.to === 'end'));
    assert.equal(g.nodes.length, 3, 'the given graph is not changed');
    const valid = validateFlowStudioGraph(kept.graph);
    assert.equal(valid.valid, true, JSON.stringify(valid.errors));

    const keptPanel = keepScreen(kept.graph, { kind: 'panel', afterNodeId: 'start', title: 'Results', surface: panel().surface, data: ['totals', 'rows', 'unused'] });
    assert.equal(keptPanel.nodeId, 'kept-2');
    const panelNode = keptPanel.graph.nodes.find(item => item.id === 'kept-2');
    assert.equal(panelNode.type, 'panel');
    assert.deepEqual(panelNode.panel.data, { totals: 'totals', rows: 'rows' });
    assert.equal(keptPanel.graph.nodes.find(item => item.id === 'start').next, 'kept-2');
    assert.equal(panelNode.next, 'agent');
    const validPanel = validateFlowStudioGraph(keptPanel.graph);
    assert.equal(validPanel.valid, true, JSON.stringify(validPanel.errors));
});

test('a simulated step shows one sample screen per listed screen tool, then answers', async () => {
    const rec = recorder();
    const g = graph({ runner: { providerId: 'openai' } });
    const waiting = await runFlowStudioGraph({ graph: g, simulationMode: true, services: rec.services });
    assert.equal(waiting.status, 'waiting', waiting.error);
    assert.equal(rec.panels.length, 1, 'the sample panel is shown first');
    assert.equal(rec.opened.length, 1);
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    const choice = checkpoint.metadata.dialog.surface.components.find(component => component.component === 'ChoicePicker');
    assert.equal(choice.variant, 'mutuallyExclusive');
    const done = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, services: rec.services, resume: { checkpoint, answer: answer('submit', { choice: ['a'], comment: '' }) } });
    assert.equal(done.status, 'completed', done.error);
    assert.ok(done.visited.includes('end'));
});
