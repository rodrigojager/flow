'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    FLOW_STUDIO_CHART_DEFAULT_SIZE,
    FLOW_STUDIO_SCHEMA_VERSION,
    aggregateChartRows,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

const MIME = { png: 'image/png', svg: 'image/svg+xml', html: 'text/html' };

/** Records what the block asks for and answers with one fake file per requested format. */
function fakeChartService() {
    const calls = [];
    return {
        calls,
        async render(spec, rows, runId) {
            calls.push({ spec, rows, runId });
            return spec.formats.map(format => ({ format, path: `/artifacts/${runId}/chart.${format}`, digest: `digest-${format}`, mimeType: MIME[format] }));
        }
    };
}

function chartGraph(chart) {
    return {
        version: FLOW_STUDIO_SCHEMA_VERSION,
        id: 'chart-graph',
        name: 'Chart graph',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'chart' },
            { id: 'chart', type: 'chart', label: 'Chart', chart, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

const NEWS = [
    { source: 'BBC', lang: 'en', words: 120 },
    { source: 'G1', lang: 'pt', words: 300 },
    { source: 'BBC', lang: 'pt', words: 80 },
    { source: 'BBC', lang: 'en', words: 50 }
];

test('rows aggregate by groupBy with counts, sums and series, keeping first-seen order', () => {
    assert.deepEqual(aggregateChartRows({ groupBy: 'source' }, NEWS), [{ group: 'BBC', value: 3 }, { group: 'G1', value: 1 }]);
    assert.deepEqual(aggregateChartRows({ groupBy: 'source', value: 'words' }, NEWS), [{ group: 'BBC', value: 250 }, { group: 'G1', value: 300 }]);
    assert.deepEqual(aggregateChartRows({ groupBy: 'source', value: 'count', series: 'lang' }, NEWS), [
        { group: 'BBC', series: 'en', value: 2 }, { group: 'G1', series: 'pt', value: 1 }, { group: 'BBC', series: 'pt', value: 1 }
    ]);
    assert.deepEqual(aggregateChartRows({ value: 'words' }, NEWS.slice(0, 2)), [{ group: '1', value: 120 }, { group: '2', value: 300 }]);
    assert.deepEqual(aggregateChartRows({ groupBy: 'missing' }, [{}]), [{ group: t('blocks.chart.noValue'), value: 1 }]);
});

test('the Chart block validates its config and what each kind needs', () => {
    const ok = validateFlowStudioGraph(chartGraph({ kind: 'bar', data: 'news', groupBy: 'source', formats: ['png'], outputPath: 'charts.bySource' }));
    assert.deepEqual(ok.errors, []);
    const codes = chart => validateFlowStudioGraph(chartGraph(chart)).errors.map(issue => issue.code);
    assert.ok(codes({ kind: 'bar', data: 'news', formats: ['png'], outputPath: 'out' }).includes('chart.value'));
    assert.ok(codes({ kind: 'bar', data: 'news', groupBy: 'source', formats: ['gif'], outputPath: 'out' }).includes('chart.config'));
    assert.ok(codes({ kind: 'bar', data: 'news', groupBy: 'source', formats: [], outputPath: 'out' }).includes('chart.config'));
    assert.deepEqual(codes({ kind: 'table', data: 'news', formats: ['html'], outputPath: 'out' }), []);
    const pie = validateFlowStudioGraph(chartGraph({ kind: 'pie', data: 'news', groupBy: 'source', series: 'lang', formats: ['svg'], outputPath: 'out' }));
    assert.ok(pie.warnings.some(issue => issue.code === 'chart.series'));
});

test('a run renders through the chart service and lists every file as an artifact with its digest', async () => {
    const chart = fakeChartService();
    const result = await runFlowStudioGraph({
        graph: chartGraph({ kind: 'bar', data: 'news', groupBy: 'source', value: 'count', title: 'By source', formats: ['png', 'svg', 'html'], outputPath: 'charts.bySource' }),
        input: { news: NEWS },
        services: { chart }
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(chart.calls.length, 1);
    const [call] = chart.calls;
    assert.equal(call.runId, result.runId);
    assert.deepEqual(call.rows, [{ group: 'BBC', value: 3 }, { group: 'G1', value: 1 }]);
    assert.equal(call.spec.width, FLOW_STUDIO_CHART_DEFAULT_SIZE.width);
    assert.equal(call.spec.height, FLOW_STUDIO_CHART_DEFAULT_SIZE.height);
    assert.deepEqual([FLOW_STUDIO_CHART_DEFAULT_SIZE.width, FLOW_STUDIO_CHART_DEFAULT_SIZE.height], [1200, 700]);

    const files = result.artifacts.filter(artifact => artifact.nodeId === 'chart' && artifact.kind === 'file');
    assert.deepEqual(files.map(artifact => [artifact.name, artifact.digest, artifact.mimeType]), [
        ['chart.png', 'digest-png', 'image/png'], ['chart.svg', 'digest-svg', 'image/svg+xml'], ['chart.html', 'digest-html', 'text/html']
    ]);
    const output = result.finalContext.charts.bySource;
    assert.equal(output.points, 2);
    assert.equal(output.png, `/artifacts/${result.runId}/chart.png`);
    assert.equal(output.html, `/artifacts/${result.runId}/chart.html`);
    assert.deepEqual(output.files.map(file => file.artifactId), files.map(artifact => artifact.id));
    assert.ok(result.effects.some(effect => effect.toolId === 'block:chart' && effect.kind === 'write' && effect.status === 'completed'));
});

test('a table without groupBy passes the raw rows', async () => {
    const chart = fakeChartService();
    const result = await runFlowStudioGraph({ graph: chartGraph({ kind: 'table', data: 'news', formats: ['svg'], outputPath: 'table' }), input: { news: NEWS.slice(0, 2) }, services: { chart } });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(chart.calls[0].rows, NEWS.slice(0, 2));
});

test('simulation renders the SVG only; a missing service fails real runs and simulates with no file', async () => {
    const graph = chartGraph({ kind: 'line', data: 'news', groupBy: 'source', formats: ['png', 'html'], width: 800, height: 400, outputPath: 'chart' });
    const chart = fakeChartService();
    const simulated = await runFlowStudioGraph({ graph, input: { news: NEWS }, services: { chart }, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    assert.deepEqual(chart.calls[0].spec.formats, ['svg']);
    assert.equal(chart.calls[0].spec.width, 800);
    assert.deepEqual(simulated.finalContext.chart.files.map(file => file.format), ['svg']);

    const real = await runFlowStudioGraph({ graph, input: { news: NEWS } });
    assert.equal(real.status, 'failed');
    assert.equal(real.error, t('blocks.serviceMissing', { type: 'chart', service: 'chart' }));

    const offline = await runFlowStudioGraph({ graph, input: { news: NEWS }, simulationMode: true });
    assert.equal(offline.status, 'completed', offline.error);
    assert.deepEqual(offline.finalContext.chart, { files: [], points: 2 });
    assert.equal(offline.artifacts.filter(artifact => artifact.kind === 'file').length, 0);
});

test('data that is not a list of rows fails the node', async () => {
    const result = await runFlowStudioGraph({ graph: chartGraph({ kind: 'bar', data: 'news', groupBy: 'source', formats: ['svg'], outputPath: 'out' }), input: { news: 'text' }, services: { chart: fakeChartService() } });
    assert.equal(result.status, 'failed');
    assert.equal(result.error, t('blocks.chart.dataNotRows', { nodeId: 'chart', data: 'news' }));
});
