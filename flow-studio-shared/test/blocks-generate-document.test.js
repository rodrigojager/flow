'use strict';

// The Generate document block (D3): validation per format, the tool form, simulation, the sheets and templates it
// builds, and a real run against a fake documents service.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    FLOW_GRAPH_FORMAT,
    blockHandlerFor,
    blockToolForms,
    documentSheets,
    fillDocumentTemplate,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

function graph(generateDocument, extra = {}) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'generate', name: 'Generate', start: 'gen',
        nodes: [
            { id: 'gen', type: 'generate_document', label: 'Generate', generateDocument, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['*'] },
        ...extra
    };
}

function errorsOf(config) {
    return validateFlowStudioGraph(graph(config)).errors.filter(issue => issue.code.startsWith('generate_document.'));
}

test('validation: pdf, docx and pptx need a template or a .md templatePath, xlsx needs sheets, the target its extension', () => {
    assert.deepEqual(errorsOf({ format: 'pdf', template: '# Report\n\n{{total}}', target: 'out/report.pdf', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ format: 'docx', templatePath: 'templates/report.md', target: 'out/{{name}}', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ format: 'pptx', template: '', target: 'out/deck.pptx', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ format: 'xlsx', sheets: [{ name: 'Rows', from: 'rows' }], target: 'out/rows.xlsx', outputPath: 'doc' }), []);

    const noTemplate = errorsOf({ format: 'pptx', target: 'out/deck.pptx', outputPath: 'doc' });
    assert.deepEqual(noTemplate.map(issue => [issue.code, issue.message]), [['generate_document.template', t('blocks.generate_document.templateRequired', { nodeId: 'gen', format: 'pptx' })]]);
    const noSheets = errorsOf({ format: 'xlsx', template: '# x', target: 'out/rows.xlsx', outputPath: 'doc' });
    assert.deepEqual(noSheets.map(issue => issue.code), ['generate_document.sheets']);
    assert.deepEqual(errorsOf({ format: 'pdf', templatePath: 'templates/report.docx', target: 'out/r.pdf', outputPath: 'doc' }).map(issue => issue.code), ['generate_document.templatePath']);
    const extension = errorsOf({ format: 'docx', template: '# x', target: 'out/report.pdf', outputPath: 'doc' });
    assert.deepEqual(extension.map(issue => [issue.code, issue.message]), [['generate_document.target', t('blocks.generate_document.targetExtension', { target: 'out/report.pdf', format: 'docx' })]]);
    assert.ok(validateFlowStudioGraph(graph({ format: 'odt', template: 'x', target: 'a.odt', outputPath: 'doc' })).errors.some(issue => issue.code === 'generate_document.config'));
});

test('sheets take rows from the state, columns default to the first row, and templates fill placeholders', () => {
    const state = { invoices: [{ number: 'A-1', total: 10 }, { number: 'A-2', total: 12.5, extra: true }], tags: ['x', 'y'], input: { sheets: [{ rows: [{ a: 1 }] }] } };
    assert.deepEqual(documentSheets([{ name: 'Invoices', from: 'invoices' }], state), [{
        name: 'Invoices', columns: [{ key: 'number', label: 'number' }, { key: 'total', label: 'total' }], rows: state.invoices
    }]);
    assert.deepEqual(documentSheets([{ name: 'I', from: 'invoices', columns: [{ key: 'total', label: 'Total' }, { key: 'number' }] }], state)[0].columns,
        [{ key: 'total', label: 'Total' }, { key: 'number', label: 'number' }]);
    assert.deepEqual(documentSheets([{ name: 'Tags', from: 'tags' }], state)[0], { name: 'Tags', columns: [{ key: 'value', label: 'value' }], rows: [{ value: 'x' }, { value: 'y' }] });
    assert.deepEqual(documentSheets([{ name: 'Nested', from: 'input.sheets.0.rows' }], state)[0].rows, [{ a: 1 }]);
    assert.deepEqual(documentSheets([{ name: 'Empty', rows: [] }], state)[0], { name: 'Empty', columns: [], rows: [] });
    assert.throws(() => documentSheets([{ name: 'Bad', from: 'invoices.0.number' }], state), new RegExp(t('blocks.generate_document.rowsInvalid', { sheet: 'Bad', from: 'invoices.0.number' })));
    assert.equal(fillDocumentTemplate('# {{title}}\n\nTotal {{sum.total}} {{missing}}- {{list}}', { title: 'Report', sum: { total: 3 }, list: [1, 2] }), '# Report\n\nTotal 3 - [1,2]');
});

test('the tool form "generate_document": schema, and config reading the markdown, rows and target from toolInput', () => {
    const handler = blockHandlerFor('generate_document');
    assert.equal(handler.effect, 'write');
    const form = blockToolForms().find(entry => entry.handler.type === 'generate_document').form;
    assert.equal(form.name, 'generate_document');
    assert.deepEqual(form.inputSchema.required, ['format', 'target']);
    assert.deepEqual(Object.keys(form.inputSchema.properties), ['format', 'markdown', 'sheets', 'target']);
    assert.deepEqual(form.toConfig({ format: 'pdf', markdown: '# {{secret}}', target: 'out/a.pdf' }, {}),
        { format: 'pdf', template: '{{toolInput.markdown}}', target: '{{toolInput.target}}', outputPath: 'toolResult' });
    assert.deepEqual(form.toConfig({ format: 'xlsx', sheets: [{ name: 'A', rows: [] }, { name: 'B', rows: [], columns: [{ key: 'k' }] }], target: 'a.xlsx' }, { target: 'fixed/out.xlsx', outputPath: 'x' }), {
        format: 'xlsx',
        sheets: [{ name: 'A', from: 'toolInput.sheets.0.rows' }, { name: 'B', from: 'toolInput.sheets.1.rows', columns: [{ key: 'k' }] }],
        target: 'fixed/out.xlsx', outputPath: 'toolResult'
    });
});

test('in simulation the block writes a deterministic sample without a service', async () => {
    const result = await runFlowStudioGraph({ graph: graph({ format: 'pptx', template: '# Deck', target: 'out/deck.pptx', outputPath: 'doc' }), input: {}, simulationMode: true });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.doc, { format: 'pptx', path: 'out/deck.pptx', bytes: 0 });
});

test('a real run fills the template, reads a templatePath, collects sheets and writes once as an effect with an artifact', async () => {
    const calls = [];
    const documents = {
        async read(request) {
            calls.push(['read', request]);
            return { format: 'md', path: request.path, text: '## {{title}}\n\n![chart]({{charts.main.png}})', warnings: [] };
        },
        async convert() { throw new Error('not used'); },
        async generate(request) {
            calls.push(['generate', request]);
            return { format: request.format, path: request.target, bytes: 99 };
        }
    };
    const workspaceRoot = process.cwd();
    const roots = { workspaceRoot, graph: [workspaceRoot] };
    const input = { title: 'Sales', name: 'q1', charts: { main: { png: 'charts/main.png' } }, rows: [{ region: 'North', total: 5 }] };

    const pdf = await runFlowStudioGraph({
        graph: graph({ format: 'pdf', template: '# {{title}} report', target: 'out/{{name}}.pdf', outputPath: 'written' }),
        input, workspaceRoot, services: { documents }
    });
    assert.equal(pdf.status, 'completed', pdf.error);
    assert.deepEqual(calls.shift(), ['generate', { format: 'pdf', markdown: '# Sales report', target: 'out/q1.pdf', roots }]);
    assert.deepEqual(pdf.finalContext.written, { format: 'pdf', path: 'out/q1.pdf', bytes: 99 });
    const artifact = pdf.artifacts.find(item => item.nodeId === 'gen' && item.kind === 'file');
    assert.equal(artifact.name, 'q1.pdf');
    assert.ok(pdf.events.some(event => event.kind === 'effect.completed'), 'the write is an effect');

    const pptx = await runFlowStudioGraph({
        graph: graph({ format: 'pptx', templatePath: 'templates/{{name}}.md', target: 'out/deck.pptx', outputPath: 'written' }),
        input, workspaceRoot, services: { documents }
    });
    assert.equal(pptx.status, 'completed', pptx.error);
    assert.deepEqual(calls.shift(), ['read', { path: 'templates/q1.md', roots }]);
    assert.deepEqual(calls.shift(), ['generate', { format: 'pptx', markdown: '## Sales\n\n![chart](charts/main.png)', target: 'out/deck.pptx', roots }]);

    const xlsx = await runFlowStudioGraph({
        graph: graph({ format: 'xlsx', sheets: [{ name: 'Totals', from: 'rows', columns: [{ key: 'region', label: 'Region' }] }], target: 'out/totals.xlsx', outputPath: 'written' }),
        input, workspaceRoot, services: { documents }
    });
    assert.equal(xlsx.status, 'completed', xlsx.error);
    assert.deepEqual(calls.shift(), ['generate', { format: 'xlsx', sheets: [{ name: 'Totals', columns: [{ key: 'region', label: 'Region' }], rows: input.rows }], target: 'out/totals.xlsx', roots }]);

    const badTarget = await runFlowStudioGraph({
        graph: graph({ format: 'pdf', template: '# x', target: '{{name}}.docx', outputPath: 'written' }),
        input, workspaceRoot, services: { documents }
    });
    assert.equal(badTarget.status, 'failed');
    assert.equal(badTarget.error, t('blocks.generate_document.targetExtension', { target: 'q1.docx', format: 'pdf' }));
    assert.equal(calls.length, 0, 'the service is not called for a target of another format');

    const noService = await runFlowStudioGraph({ graph: graph({ format: 'pdf', template: '# x', target: 'a.pdf', outputPath: 'doc' }), input: {}, workspaceRoot, services: { documents: { read: documents.read, convert: documents.convert } } });
    assert.equal(noService.error, t('blocks.serviceMissing', { type: 'generate_document', service: 'documents' }));
});
