'use strict';

// The Documents block (D1): validation of operations and conversion pairs, its effect, the tool form, simulation,
// and a real run against a fake documents service.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    FLOW_GRAPH_FORMAT,
    blockHandlerFor,
    blockToolForms,
    documentConversionSupported,
    documentFormatOf,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

function graph(documents, extra = {}) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'documents', name: 'Documents', start: 'doc',
        nodes: [
            { id: 'doc', type: 'documents', label: 'Documents', documents, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['*'] },
        ...extra
    };
}

function errorsOf(documents) {
    return validateFlowStudioGraph(graph(documents)).errors.filter(issue => issue.code.startsWith('documents.'));
}

test('formats by extension and the conversion pairs', () => {
    assert.equal(documentFormatOf('inbox/Invoice.PDF'), 'pdf');
    assert.equal(documentFormatOf('notes.markdown'), 'md');
    assert.equal(documentFormatOf('page.htm'), 'html');
    assert.equal(documentFormatOf('deck.pptx'), undefined);
    assert.equal(documentFormatOf('no-extension'), undefined);
    const pairs = { md: ['pdf', 'docx'], html: ['pdf', 'docx'], xlsx: ['csv'], csv: ['xlsx'], pdf: [], docx: [], txt: [] };
    for (const [from, allowed] of Object.entries(pairs)) {
        for (const to of ['pdf', 'docx', 'csv', 'xlsx']) assert.equal(documentConversionSupported(from, to), allowed.includes(to), `${from} -> ${to}`);
    }
});

test('validation: convert needs "to", a literal path needs a readable format and a compatible pair', () => {
    assert.deepEqual(errorsOf({ operation: 'read', path: 'inbox/invoice.pdf', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'read', path: 'inbox/{{file}}', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'convert', path: 'notes.md', to: 'pdf', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'convert', path: 'page.html', to: 'docx', target: 'out/page.docx', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'convert', path: 'sales.xlsx', to: 'csv', sheet: 'Q2', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'convert', path: 'rows.csv', to: 'xlsx', outputPath: 'doc' }), []);
    assert.deepEqual(errorsOf({ operation: 'convert', path: '{{file}}', to: 'pdf', outputPath: 'doc' }), []);

    const missingTo = errorsOf({ operation: 'convert', path: 'notes.md', outputPath: 'doc' });
    assert.deepEqual(missingTo.map(issue => [issue.code, issue.message]), [['documents.to', t('blocks.documents.toRequired', { nodeId: 'doc' })]]);
    const pair = errorsOf({ operation: 'convert', path: 'report.docx', to: 'pdf', outputPath: 'doc' });
    assert.deepEqual(pair.map(issue => [issue.code, issue.message]), [['documents.path', t('blocks.documents.pairUnsupported', { from: 'docx', to: 'pdf' })]]);
    assert.equal(errorsOf({ operation: 'convert', path: 'sales.xlsx', to: 'pdf', outputPath: 'doc' }).length, 1);
    assert.equal(errorsOf({ operation: 'convert', path: 'rows.csv', to: 'csv', outputPath: 'doc' }).length, 1);
    assert.equal(errorsOf({ operation: 'read', path: 'deck.pptx', outputPath: 'doc' })[0].code, 'documents.path');
    assert.ok(validateFlowStudioGraph(graph({ operation: 'convert', path: 'notes.md', to: 'pptx', outputPath: 'doc' })).errors.some(issue => issue.code === 'documents.config'));
});

test('the effect is read for read and write for convert or an unchosen operation', () => {
    const handler = blockHandlerFor('documents');
    const node = documents => ({ id: 'd', type: 'documents', label: 'd', documents });
    assert.equal(handler.effect, 'write');
    assert.equal(handler.effectOf(node({ operation: 'read', path: 'a.pdf', outputPath: 'x' })), 'read');
    assert.equal(handler.effectOf(node({ operation: 'convert', path: 'a.md', to: 'pdf', outputPath: 'x' })), 'write');
    assert.equal(handler.effectOf(node(undefined)), 'write');
});

test('the tool form "documents": its schema, and its config reads the paths from toolInput with the listing winning', () => {
    const form = blockToolForms().find(entry => entry.handler.type === 'documents').form;
    assert.equal(form.name, 'documents');
    assert.deepEqual(form.inputSchema.required, ['operation', 'path']);
    assert.deepEqual(Object.keys(form.inputSchema.properties), ['operation', 'path', 'to', 'target', 'sheet']);
    assert.equal(form.requiredConfig, undefined);
    assert.deepEqual(form.toConfig({ operation: 'read', path: 'inbox/a.pdf' }, {}), { operation: 'read', path: '{{toolInput.path}}', outputPath: 'toolResult' });
    assert.deepEqual(
        form.toConfig({ operation: 'convert', path: 'a.xlsx', to: 'csv', target: 'b.csv', sheet: 'Q1' }, {}),
        { operation: 'convert', to: 'csv', sheet: 'Q1', path: '{{toolInput.path}}', target: '{{toolInput.target}}', outputPath: 'toolResult' }
    );
    assert.deepEqual(form.toConfig({ operation: 'convert', path: 'a.md', to: 'docx' }, { operation: 'read', outputPath: 'elsewhere' }), { operation: 'read', to: 'docx', path: '{{toolInput.path}}', outputPath: 'toolResult' });
});

test('in simulation a read and a conversion write deterministic samples without a service', async () => {
    const read = await runFlowStudioGraph({ graph: graph({ operation: 'read', path: 'inbox/a.pdf', outputPath: 'doc' }), input: {}, simulationMode: true });
    assert.equal(read.status, 'completed', read.error);
    assert.deepEqual(read.finalContext.doc, { format: 'txt', path: 'inbox/a.pdf', text: 'Simulated document text.', warnings: [] });
    const convert = await runFlowStudioGraph({ graph: graph({ operation: 'convert', path: 'notes.md', to: 'docx', outputPath: 'doc' }), input: {}, simulationMode: true });
    assert.deepEqual(convert.finalContext.doc, { format: 'docx', path: 'notes.docx', bytes: 0 });
});

test('a real run passes the resolved path and the file roots to the service, and converts as a write effect', async () => {
    const calls = [];
    const documents = {
        async read(request) {
            calls.push(['read', request]);
            return { format: 'pdf', path: request.path, text: 'Hello', pages: [{ number: 1, text: 'Hello' }], warnings: [] };
        },
        async convert(request) {
            calls.push(['convert', request]);
            return { format: request.to, path: request.target || 'notes.pdf', bytes: 42 };
        }
    };
    const workspaceRoot = process.cwd();
    const read = await runFlowStudioGraph({
        graph: graph({ operation: 'read', path: 'inbox/{{file}}', sheet: 'S', outputPath: 'doc' }),
        input: { file: 'a.pdf' }, workspaceRoot, services: { documents }
    });
    assert.equal(read.status, 'completed', read.error);
    assert.deepEqual(calls[0], ['read', { path: 'inbox/a.pdf', sheet: 'S', roots: { workspaceRoot, graph: [workspaceRoot] } }]);
    assert.equal(read.finalContext.doc.text, 'Hello');

    const converted = await runFlowStudioGraph({
        graph: graph({ operation: 'convert', path: 'notes.md', to: 'pdf', target: 'out/{{name}}.pdf', outputPath: 'written' }),
        input: { name: 'n' }, workspaceRoot, services: { documents }
    });
    assert.equal(converted.status, 'completed', converted.error);
    assert.deepEqual(calls[1], ['convert', { path: 'notes.md', to: 'pdf', target: 'out/n.pdf', roots: { workspaceRoot, graph: [workspaceRoot] } }]);
    assert.deepEqual(converted.finalContext.written, { format: 'pdf', path: 'out/n.pdf', bytes: 42 });
    assert.equal(converted.artifacts.filter(artifact => artifact.nodeId === 'doc' && artifact.kind === 'file').length, 1);

    const resolvedBadPair = await runFlowStudioGraph({
        graph: graph({ operation: 'convert', path: '{{file}}', to: 'pdf', outputPath: 'written' }),
        input: { file: 'report.docx' }, workspaceRoot, services: { documents }
    });
    assert.equal(resolvedBadPair.status, 'failed');
    assert.equal(resolvedBadPair.error, t('blocks.documents.pairUnsupported', { from: 'docx', to: 'pdf' }));
    assert.equal(calls.length, 2, 'the service is not called for an unsupported pair');

    const noService = await runFlowStudioGraph({ graph: graph({ operation: 'read', path: 'a.pdf', outputPath: 'doc' }), input: {}, workspaceRoot });
    assert.equal(noService.error, t('blocks.serviceMissing', { type: 'documents', service: 'documents' }));
});
