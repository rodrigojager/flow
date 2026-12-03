'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runFlowStudioGraph, setLocale, t: message } = require('../../flow-studio-shared/lib');
const { createBlockServices, createFeatureContext } = require('../lib/features/index');
const { FlowStudioEChartsChartService } = require('../lib/features/chart/index');

setLocale('en');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function tempWorkspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-chart-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return root;
}

function chartGraph(chart) {
    return {
        version: 'flow-studio/v2',
        id: 'news-chart',
        name: 'News chart',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'chart' },
            { id: 'chart', type: 'chart', label: 'By source', chart, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

const NEWS = [
    { source: 'BBC', lang: 'en' }, { source: 'G1', lang: 'pt' }, { source: 'BBC', lang: 'pt' }, { source: 'Reuters', lang: 'en' }
];

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function pngSize(bytes) {
    assert.ok(bytes.subarray(0, 8).equals(PNG_SIGNATURE), 'PNG signature');
    assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR');
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('a run writes PNG, SVG and HTML files and lists them as artifacts with digests', async t => {
    const root = await tempWorkspace(t);
    const result = await runFlowStudioGraph({
        graph: chartGraph({ kind: 'bar', data: 'news', groupBy: 'source', series: 'lang', title: 'News by source', formats: ['png', 'svg', 'html'], outputPath: 'charts.bySource' }),
        input: { news: NEWS },
        workspaceRoot: root,
        services: createBlockServices(createFeatureContext(root, {}))
    });
    assert.equal(result.status, 'completed', result.error);

    const artifacts = result.artifacts.filter(artifact => artifact.nodeId === 'chart' && artifact.kind === 'file');
    assert.deepEqual(artifacts.map(artifact => artifact.mimeType), ['image/png', 'image/svg+xml', 'text/html']);
    for (const artifact of artifacts) {
        assert.equal(path.dirname(artifact.uri), path.join(root, '.flow-studio', 'artifacts', result.runId));
        assert.equal(artifact.digest, sha256(await fs.readFile(artifact.uri)), `${artifact.name} digest`);
    }
    const output = result.finalContext.charts.bySource;
    assert.deepEqual(output.files.map(file => file.artifactId), artifacts.map(artifact => artifact.id));

    assert.deepEqual(pngSize(await fs.readFile(output.png)), { width: 1200, height: 700 });

    const svg = await fs.readFile(output.svg, 'utf8');
    assert.match(svg, /^<svg[^>]*width="1200"[^>]*height="700"/);
    assert.ok(svg.includes('News by source'));
    assert.ok(svg.includes('Reuters'));

    const html = await fs.readFile(output.html, 'utf8');
    assert.match(html, /^<!doctype html>/);
    assert.ok(html.includes('<title>News by source</title>'));
    assert.ok(html.includes('echarts.init(document.getElementById'), 'boots ECharts');
    assert.ok(html.includes('"Reuters"'), 'embeds the option');
    assert.ok(!/<script[^>]+src=/.test(html), 'self-contained: no external script');
    assert.ok(html.includes('prefers-color-scheme'), 'follows light and dark');
});

test('pie, line, area and table charts render; a table HTML is a plain table', async t => {
    const root = await tempWorkspace(t);
    const service = new FlowStudioEChartsChartService({ workspaceRoot: root });
    const points = [{ group: 'BBC', value: 2 }, { group: 'G1', value: 1 }];
    for (const kind of ['pie', 'line', 'area']) {
        const [svg, png] = await service.render({ kind, data: 'x', formats: ['svg', 'png'], width: 400, height: 300, outputPath: 'o' }, points, 'run-kinds');
        assert.ok((await fs.readFile(svg.path, 'utf8')).includes('BBC'), `${kind} svg`);
        assert.deepEqual(pngSize(await fs.readFile(png.path)), { width: 400, height: 300 });
    }
    const rows = [{ title: '<b>&', score: 3 }, ...Array.from({ length: 40 }, (_, index) => ({ title: `row ${index}`, score: index }))];
    const [svg, html] = await service.render({ kind: 'table', data: 'x', title: 'Scores', formats: ['svg', 'html'], width: 600, height: 300, outputPath: 'o' }, rows, 'run-table');
    const svgText = await fs.readFile(svg.path, 'utf8');
    assert.ok(svgText.includes('&lt;b&gt;&amp;'), 'escapes cell text');
    assert.ok(svgText.includes(message('chart.moreRows', { count: 37 })), 'summarizes rows that do not fit');
    const htmlText = await fs.readFile(html.path, 'utf8');
    assert.ok(htmlText.includes('<td>row 39</td>'));
    assert.ok(!htmlText.includes('echarts.init'));
});

test('a simulated run with the real service writes the SVG only', async t => {
    const root = await tempWorkspace(t);
    const result = await runFlowStudioGraph({
        graph: chartGraph({ kind: 'bar', data: 'news', groupBy: 'source', formats: ['png', 'html'], outputPath: 'chart' }),
        input: { news: NEWS },
        workspaceRoot: root,
        services: createBlockServices(createFeatureContext(root, {})),
        simulationMode: true
    });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.chart.files.map(file => file.format), ['svg']);
    const files = await fs.readdir(path.join(root, '.flow-studio', 'artifacts', result.runId));
    assert.deepEqual(files.map(file => path.extname(file)), ['.svg']);
});
