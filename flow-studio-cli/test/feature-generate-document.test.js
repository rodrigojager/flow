'use strict';

// The Generate document block and `flow documents generate` (D3): a graph whose Chart block renders a PNG and whose
// Generate document blocks write PDF, Word, Excel and PowerPoint files from one template and the state, read back.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FLOW_GRAPH_FORMAT, runFlowStudioGraph, setLocale, t: message } = require('../../flow-studio-shared/lib');
const { createBlockServices, createFeatureContext } = require('../lib/features/index');
const { FlowDocumentsService, plainImageDestinations, readDocument } = require('../lib/features/documents/index');

setLocale('en');

const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const LIB = path.join(__dirname, '..', 'lib');
const signal = new AbortController().signal;

const TEMPLATE = [
    '# {{report.title}}',
    '',
    'Prepared for {{report.customer}}.',
    '',
    '## Summary',
    '',
    'Total revenue: {{report.total}}.',
    '',
    '- North leads',
    '- South follows',
    '',
    '## Regions',
    '',
    '| Region | Revenue |',
    '| --- | --- |',
    '| North | 1200 |',
    '| South | 950 |',
    '',
    '## Chart',
    '',
    'Revenue by region, drawn by the Chart block.',
    '',
    '![Revenue by region]({{charts.main.png}})',
    ''
].join('\n');

const STATE = {
    report: { title: 'Quarterly report', customer: 'Ação Supplies', total: 2150 },
    sales: [{ region: 'North', revenue: 1200 }, { region: 'South', revenue: 950 }]
};

async function workspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-generate-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, 'templates'));
    await fs.writeFile(path.join(root, 'templates', 'report.md'), TEMPLATE);
    return root;
}

function reportGraph() {
    const generate = (id, format, next) => ({
        id, type: 'generate_document', label: `Write ${format}`, next,
        generateDocument: format === 'xlsx'
            ? { format, sheets: [{ name: 'Sales', from: 'sales', columns: [{ key: 'region', label: 'Region' }, { key: 'revenue', label: 'Revenue' }] }], target: 'reports/report.xlsx', outputPath: `written.${format}` }
            : { format, templatePath: 'templates/report.md', target: `reports/report.${format}`, outputPath: `written.${format}` }
    });
    return {
        format: FLOW_GRAPH_FORMAT, id: 'report', name: 'Report', start: 'chart',
        nodes: [
            { id: 'chart', type: 'chart', label: 'Chart', chart: { kind: 'bar', data: 'sales', groupBy: 'region', value: 'revenue', title: 'Revenue', formats: ['png'], width: 600, height: 400, outputPath: 'charts.main' }, next: 'pdf' },
            generate('pdf', 'pdf', 'docx'),
            generate('docx', 'docx', 'xlsx'),
            generate('xlsx', 'xlsx', 'pptx'),
            generate('pptx', 'pptx', 'end'),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['*'] },
        budget: { maxSteps: 20, maxDurationMs: 120_000 }
    };
}

/** The distinct entry names of a zip archive matching `pattern` (names are stored uncompressed in the headers). */
function zipEntries(bytes, pattern) {
    return [...new Set(bytes.toString('latin1').match(pattern) || [])].sort();
}

test('Markdown image destinations survive Windows paths and spaces', () => {
    assert.equal(plainImageDestinations('![a](C:\\Users\\x\\.flow-studio\\c.png) ![b](<my dir/c.png> "Title") [link](a\\b)'),
        '![a](<C:/Users/x/.flow-studio/c.png>) ![b](<my dir/c.png> "Title") [link](a\\b)');
});

test('a graph draws a chart and writes PDF, Word, Excel and PowerPoint from one template and the state', async t => {
    const root = await workspace(t);
    const result = await runFlowStudioGraph({ graph: reportGraph(), input: STATE, workspaceRoot: root, services: createBlockServices(createFeatureContext(root, {})) });
    assert.equal(result.status, 'completed', result.error);
    const png = result.finalContext.charts.main.png;
    assert.ok(path.isAbsolute(png) && png.endsWith('.png'), png);

    const written = result.finalContext.written;
    for (const format of ['pdf', 'docx', 'xlsx', 'pptx']) {
        assert.equal(written[format].format, format);
        assert.equal(written[format].path, `reports/report.${format}`);
        assert.equal(written[format].bytes, (await fs.stat(path.join(root, 'reports', `report.${format}`))).size);
        const artifact = result.artifacts.find(item => item.nodeId === format && item.kind === 'file');
        assert.equal(artifact.uri, path.join(root, 'reports', `report.${format}`));
    }
    assert.equal(result.events.filter(event => event.kind === 'effect.completed' && ['pdf', 'docx', 'xlsx', 'pptx'].includes(event.nodeId)).length, 4, 'each file is written once as an effect');

    const phrases = ['Quarterly report', 'Prepared for Ação Supplies.', 'Total revenue: 2150.', 'North leads', 'South follows', 'Revenue by region, drawn by the Chart block.'];
    const pdf = await readDocument(path.join(root, 'reports', 'report.pdf'), { signal });
    const pdfText = pdf.text.replace(/\s+/g, ' ');
    for (const phrase of phrases) assert.ok(pdfText.includes(phrase), `the PDF keeps "${phrase}": ${pdfText}`);
    assert.ok(pdfText.includes('North') && pdfText.includes('1200'));
    assert.deepEqual(pdf.warnings, []);
    assert.match((await fs.readFile(path.join(root, 'reports', 'report.pdf'))).toString('latin1'), /\/Subtype\s*\/Image/, 'the PDF embeds the chart');

    const word = await readDocument(path.join(root, 'reports', 'report.docx'), { signal });
    const wordText = word.text.replace(/\s+/g, ' ');
    for (const phrase of phrases) assert.ok(wordText.includes(phrase), `the Word file keeps "${phrase}": ${wordText}`);
    assert.deepEqual(word.tables, [[['Region', 'Revenue'], ['North', '1200'], ['South', '950']]]);
    assert.ok(zipEntries(await fs.readFile(path.join(root, 'reports', 'report.docx')), /word\/media\/[^\s/]+\.png/g).length === 1, 'the Word file embeds the chart');

    const excel = await readDocument(path.join(root, 'reports', 'report.xlsx'), { signal });
    assert.deepEqual(excel.sheets.map(sheet => sheet.name), ['Sales']);
    assert.deepEqual(excel.sheets[0].columns, ['Region', 'Revenue']);
    assert.deepEqual(excel.sheets[0].rows, [{ Region: 'North', Revenue: 1200 }, { Region: 'South', Revenue: 950 }]);

    const deck = await fs.readFile(path.join(root, 'reports', 'report.pptx'));
    const headings = (TEMPLATE.match(/^## /gm) || []).length;
    assert.equal(headings, 3);
    assert.deepEqual(zipEntries(deck, /ppt\/slides\/slide\d+\.xml/g), Array.from({ length: headings + 1 }, (_unused, index) => `ppt/slides/slide${index + 1}.xml`), 'a title slide and one slide per ## heading');
    const media = zipEntries(deck, /ppt\/media\/[^\s/]+?\.png/g);
    assert.equal(media.length, 1, `the deck embeds the chart: ${media}`);
});

test('a generated file outside the roots is refused, and Excel needs rows', async t => {
    const root = await workspace(t);
    const roots = { workspaceRoot: root, graph: [root] };
    const service = new FlowDocumentsService();
    const refused = new RegExp(message('fileRoots.outside', { path: '.*' }).replace(/[()]/g, '\\$&'));
    await assert.rejects(service.generate({ format: 'pdf', markdown: '# x', target: path.join(os.tmpdir(), 'flow-generate-outside.pdf'), roots }, signal), refused);
    await assert.rejects(service.generate({ format: 'xlsx', target: 'a.xlsx', roots }, signal), new RegExp(message('documents.sheetsRequired').replace(/[{}?]/g, '.')));
    const written = await service.generate({ format: 'pptx', markdown: '## Only\n\n![missing](nowhere.png)', target: 'deck.pptx', roots }, signal);
    assert.equal(written.path, 'deck.pptx');
    assert.deepEqual(zipEntries(await fs.readFile(path.join(root, 'deck.pptx')), /ppt\/slides\/slide\d+\.xml/g), ['ppt/slides/slide1.xml'], 'no # heading: no title slide');
});

async function flow(args, cwd) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

test('flow documents generate writes from a template and data or from sheets, prints JSON, and a bad call exits 1', async t => {
    const root = await workspace(t);
    await fs.writeFile(path.join(root, 'data.json'), JSON.stringify(STATE));
    const pdf = await flow(['documents', 'generate', '--format', 'pdf', '--template', 'templates/report.md', '--data', '@data.json', '--target', 'out/report.pdf', '--json', '--workspace', root], root);
    assert.equal(pdf.code, 0, pdf.stderr + pdf.stdout);
    assert.deepEqual(JSON.parse(pdf.stdout).written.path, 'out/report.pdf');
    const back = await readDocument(path.join(root, 'out', 'report.pdf'), { signal });
    assert.match(back.text, /Total revenue: 2150\./);

    const sheets = JSON.stringify([{ name: 'Sales', from: 'sales' }, { name: 'Inline', rows: [{ a: 1, b: 'x' }] }]);
    const xlsx = await flow(['documents', 'generate', '--format', 'xlsx', '--sheets', sheets, '--data', JSON.stringify(STATE), '--target', 'out/sales.xlsx', '--json', '--workspace', root], root);
    assert.equal(xlsx.code, 0, xlsx.stderr + xlsx.stdout);
    const workbook = await readDocument(path.join(root, 'out', 'sales.xlsx'), { signal });
    assert.deepEqual(workbook.sheets.map(sheet => [sheet.name, sheet.columns, sheet.rows.length]), [['Sales', ['region', 'revenue'], 2], ['Inline', ['a', 'b'], 1]]);

    const both = await flow(['documents', 'generate', '--format', 'pdf', '--target', 'x.pdf', '--json', '--workspace', root], root);
    assert.equal(both.code, 1);
    assert.equal(JSON.parse(both.stdout).ok, false);
    const format = await flow(['documents', 'generate', '--format', 'odt', '--template', 'templates/report.md', '--target', 'x.odt', '--json', '--workspace', root], root);
    assert.equal(format.code, 1);
    assert.equal(JSON.parse(format.stdout).error, message('documents.formatInvalid', { format: 'odt' }));
    const badJson = await flow(['documents', 'generate', '--format', 'xlsx', '--sheets', '[oops', '--target', 'x.xlsx', '--json', '--workspace', root], root);
    assert.equal(badJson.code, 1);
    assert.match(JSON.parse(badJson.stdout).error, /--sheets/);
});

test('pptxgenjs loads only when the first PowerPoint file is written', async t => {
    const root = await workspace(t);
    const script = [
        `const { loadedHeavyModules } = require(${JSON.stringify(path.join(LIB, 'heavy-modules.js'))});`,
        `const { FlowDocumentsService } = require(${JSON.stringify(path.join(LIB, 'features', 'documents', 'index.js'))});`,
        `const roots = { workspaceRoot: ${JSON.stringify(root)}, graph: [${JSON.stringify(root)}] };`,
        '(async () => {',
        '  const before = loadedHeavyModules();',
        '  await new FlowDocumentsService().generate({ format: "pptx", markdown: "# Deck", target: "deck.pptx", roots }, new AbortController().signal);',
        '  process.stdout.write("LOADED " + JSON.stringify({ before, after: loadedHeavyModules() }) + "\\n");',
        '})().catch(error => { console.error(error); process.exitCode = 1; });'
    ].join('\n');
    const output = execFileSync(process.execPath, ['-e', script], { cwd: root, encoding: 'utf8', windowsHide: true });
    const line = output.split(/\r?\n/).find(text => text.startsWith('LOADED '));
    const { before, after } = JSON.parse(line.slice('LOADED '.length));
    assert.ok(!before.includes('pptxgenjs'), JSON.stringify(before));
    assert.ok(after.includes('pptxgenjs'), JSON.stringify(after));
});
