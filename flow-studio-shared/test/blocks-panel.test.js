'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runFlowStudioGraph, setLocale, validateFlowStudioGraph,
    latestPanels, panelRecipe, panelRunResult, FLOW_PANEL_MAX_ROWS, FLOW_PANEL_SOURCE
} = require('../lib');

setLocale('en');

function graph(nodes) {
    const ids = nodes.map(node => node.id);
    return {
        format: 'flow',
        id: 'blocks-panel',
        name: 'Panel block',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

const SALES = {
    id: 'sales', title: 'Sales of {{month}}',
    surface: {
        components: [
            { id: 'root', component: 'DashboardGrid', children: ['revenue', 'byRegion', 'orders'] },
            { id: 'revenue', component: 'KpiCard', label: 'Revenue in {{month}}', data: 'totals', field: 'revenue', format: 'currency', span: 4 },
            { id: 'byRegion', component: 'ChartPanel', title: 'By region', kind: 'bar', data: 'orders', x: 'region', y: ['amount'], span: 8 },
            { id: 'orders', component: 'DataTable', title: 'Orders', data: 'orders', columns: ['region', 'amount'] }
        ]
    },
    data: { totals: 'sales.totals', orders: 'sales.orders' }
};

const INPUT = {
    month: 'May',
    sales: {
        totals: { revenue: 300 },
        orders: [{ region: 'North', amount: 100 }, { region: 'South', amount: 200 }]
    }
};

function fakePanels(fail) {
    const shown = [];
    return { shown, service: { async shown(runId, panel) { shown.push({ runId, panel }); if (fail) throw new Error('host offline'); } } };
}

test('a table, a chart and a KPI panel are built from state rows', async () => {
    const panels = fakePanels();
    const result = await runFlowStudioGraph({ graph: graph([{ id: 'show', type: 'panel', panel: SALES }]), input: INPUT, services: { panel: panels.service } });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(panels.shown.length, 1);
    const { runId, panel } = panels.shown[0];
    assert.equal(runId, result.runId);
    assert.equal(panel.panelId, 'sales');
    assert.equal(panel.nodeId, 'show');
    assert.equal(panel.title, 'Sales of May');
    assert.deepEqual(panel.channels, ['studio', 'app']);
    assert.equal(panel.recipe.kind, 'dashboard');
    assert.equal(panel.recipe.catalog, 'jgenui-base@0.1.0');
    assert.deepEqual(panel.recipe.data.orders, { source: FLOW_PANEL_SOURCE, query: { language: 'state-path', text: 'sales.orders' } });
    assert.equal(panel.recipe.surface.components[1].label, 'Revenue in May');
    assert.deepEqual(panel.run.data.totals.rows, [{ revenue: 300 }]);
    assert.deepEqual(panel.run.data.orders.rows, INPUT.sales.orders);
    assert.equal(panel.run.data.orders.truncated, false);
    assert.deepEqual(panel.run.data.orders.columns.map(column => column.key), ['region', 'amount']);
    const event = result.events.find(item => item.kind === 'panel.shown');
    assert.ok(event, 'panel.shown event');
    assert.equal(event.nodeId, 'show');
    assert.deepEqual(event.detail, panel);
    assert.equal(result.finalContext.panel, undefined);
    assert.deepEqual(result.finalContext.sales, INPUT.sales);
});

test('a missing path gives no rows and more than 500 rows are cut', () => {
    const recipe = panelRecipe('T', { components: [{ id: 'root', component: 'DataTable', data: 'rows' }] }, { rows: 'rows', empty: 'nothing' });
    const many = Array.from({ length: FLOW_PANEL_MAX_ROWS + 20 }, (_, index) => ({ n: index }));
    const run = panelRunResult(recipe, { rows: many });
    assert.equal(run.data.rows.rows.length, FLOW_PANEL_MAX_ROWS);
    assert.equal(run.data.rows.truncated, true);
    assert.deepEqual(run.data.empty.rows, []);
});

test('a second Panel node with the same id replaces the first in latestPanels, and the run keeps both versions', async () => {
    const panels = fakePanels();
    const later = { ...SALES, title: 'Sales updated', data: { totals: 'sales.totals', orders: 'sales.orders' } };
    const other = { id: 'other', title: 'Other', surface: { components: [{ id: 'root', component: 'DataTable', data: 'rows' }] }, data: { rows: 'sales.orders' }, channels: ['studio'] };
    const result = await runFlowStudioGraph({
        graph: graph([{ id: 'first', type: 'panel', panel: SALES }, { id: 'second', type: 'panel', panel: other }, { id: 'third', type: 'panel', panel: later }]),
        input: INPUT, services: { panel: panels.service }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.events.filter(event => event.kind === 'panel.shown').length, 3);
    const latest = latestPanels(result.events);
    assert.deepEqual(latest.map(panel => [panel.panelId, panel.nodeId, panel.title]), [['sales', 'third', 'Sales updated'], ['other', 'second', 'Other']]);
    assert.deepEqual(latest[1].channels, ['studio']);
});

test('validation refuses an unknown component and a data name the surface does not use', () => {
    const unknown = graph([{ id: 'show', type: 'panel', panel: { title: 'T', surface: { components: [{ id: 'root', component: 'Gauge' }] } } }]);
    const unknownIssues = validateFlowStudioGraph(unknown).errors.filter(issue => issue.code === 'panel.surface');
    assert.equal(unknownIssues.length, 1, JSON.stringify(unknownIssues));
    assert.match(unknownIssues[0].message, /Gauge/);

    const unused = graph([{ id: 'show', type: 'panel', panel: { ...SALES, data: { ...SALES.data, extra: 'x' } } }]);
    const unusedIssues = validateFlowStudioGraph(unused).errors.filter(issue => issue.code === 'panel.data');
    assert.equal(unusedIssues.length, 1, JSON.stringify(unusedIssues));
    assert.match(unusedIssues[0].message, /"extra"/);

    const undeclared = graph([{ id: 'show', type: 'panel', panel: { ...SALES, data: { totals: 'sales.totals' } } }]);
    assert.ok(validateFlowStudioGraph(undeclared).errors.some(issue => issue.code === 'panel.surface'));

    assert.deepEqual(validateFlowStudioGraph(graph([{ id: 'show', type: 'panel', panel: SALES }])).errors, []);
});

test('the run continues without waiting, and a failing panel service is a warning', async () => {
    const panels = fakePanels(true);
    const result = await runFlowStudioGraph({
        graph: graph([{ id: 'show', type: 'panel', panel: SALES }, { id: 'after', type: 'panel', panel: { ...SALES, id: 'after' } }]),
        input: INPUT, services: { panel: panels.service }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(panels.shown.map(item => item.panel.nodeId), ['show', 'after']);
    assert.ok(result.events.some(event => event.kind === 'node.output' && /host offline/.test(event.message)));
    assert.ok(!result.events.some(event => event.kind === 'dialog.opened'));
});

test('simulation emits the same event with the sample rows it finds and calls no service', async () => {
    const panels = fakePanels();
    const result = await runFlowStudioGraph({ graph: graph([{ id: 'show', type: 'panel', panel: SALES }]), input: INPUT, services: { panel: panels.service }, simulationMode: true });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(panels.shown.length, 0);
    const event = result.events.find(item => item.kind === 'panel.shown');
    assert.deepEqual(event.detail.run.data.orders.rows, INPUT.sales.orders);
});
