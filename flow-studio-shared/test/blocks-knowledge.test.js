'use strict';

// The Knowledge block (D4): validation of both operations, its read effect, the tool form (ask only), simulation,
// and real runs against a fake knowledge service.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    FLOW_GRAPH_FORMAT,
    blockHandlerFor,
    blockToolForms,
    runFlowStudioGraph,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

function graph(knowledge, extra = {}) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'knowledge', name: 'Knowledge', start: 'kb',
        nodes: [
            { id: 'kb', type: 'knowledge', label: 'Knowledge', knowledge, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['*'] },
        ...extra
    };
}

function errorsOf(knowledge) {
    return validateFlowStudioGraph(graph(knowledge)).errors.filter(issue => issue.code.startsWith('knowledge.'));
}

test('validation: an index name, a folder to index, a question to ask, a limit from 1 to 50', () => {
    assert.deepEqual(errorsOf({ operation: 'index', index: 'manuals', folder: 'docs', patterns: ['*.pdf'], outputPath: 'out' }), []);
    assert.deepEqual(errorsOf({ operation: 'index', index: 'manuals', folder: 'docs', embeddings: { providerId: 'p', modelId: 'm' }, outputPath: 'out' }), []);
    assert.deepEqual(errorsOf({ operation: 'ask', index: 'manuals', question: '{{q}}', limit: 50, outputPath: 'out' }), []);

    const noFolder = errorsOf({ operation: 'index', index: 'manuals', outputPath: 'out' });
    assert.deepEqual(noFolder.map(issue => [issue.code, issue.message]), [['knowledge.folder', t('blocks.knowledge.folderRequired', { nodeId: 'kb' })]]);
    const noQuestion = errorsOf({ operation: 'ask', index: 'manuals', outputPath: 'out' });
    assert.deepEqual(noQuestion.map(issue => [issue.code, issue.message]), [['knowledge.question', t('blocks.knowledge.questionRequired', { nodeId: 'kb' })]]);
    for (const bad of [
        { operation: 'ask', index: 'Manuals', question: 'q', outputPath: 'out' },
        { operation: 'ask', index: '-manuals', question: 'q', outputPath: 'out' },
        { operation: 'ask', index: 'manuals', question: 'q', limit: 0, outputPath: 'out' },
        { operation: 'ask', index: 'manuals', question: 'q', limit: 51, outputPath: 'out' },
        { operation: 'search', index: 'manuals', question: 'q', outputPath: 'out' }
    ]) {
        assert.ok(errorsOf(bad).some(issue => issue.code === 'knowledge.config'), JSON.stringify(bad));
    }
    for (const locale of ['en', 'pt-BR']) {
        setLocale(locale);
        for (const key of ['summary', 'folderRequired', 'questionRequired', 'questionEmpty']) assert.notEqual(t(`blocks.knowledge.${key}`), `blocks.knowledge.${key}`);
    }
    setLocale('en');
});

test('the effect is read for both operations', () => {
    const handler = blockHandlerFor('knowledge');
    assert.equal(handler.effect, 'read');
    assert.equal(handler.effectOf, undefined);
});

test('the tool form "knowledge" asks only, reads the question from toolInput and the listing wins', () => {
    const form = blockToolForms().find(entry => entry.handler.type === 'knowledge').form;
    assert.equal(form.name, 'knowledge');
    assert.deepEqual(form.inputSchema.required, ['index', 'question']);
    assert.deepEqual(Object.keys(form.inputSchema.properties).sort(), ['index', 'limit', 'question']);
    assert.deepEqual(form.toConfig({ index: 'manuals', question: 'What {{secret}}?', limit: 3 }, {}),
        { index: 'manuals', question: '{{toolInput.question}}', limit: 3, operation: 'ask', outputPath: 'toolResult' });
    assert.deepEqual(form.toConfig({ index: 'other', question: 'q' }, { index: 'manuals', operation: 'index', limit: 2 }),
        { index: 'manuals', question: '{{toolInput.question}}', limit: 2, operation: 'ask', outputPath: 'toolResult' });
});

test('simulation writes a sample without calling the service', async () => {
    let calls = 0;
    const services = { knowledge: { async index() { calls += 1; }, async ask() { calls += 1; } } };
    const asked = await runFlowStudioGraph({ graph: graph({ operation: 'ask', index: 'manuals', question: 'q', outputPath: 'out' }), input: {}, simulationMode: true, services });
    assert.equal(asked.status, 'completed', asked.error);
    assert.equal(asked.finalContext.out.mode, 'words');
    assert.equal(asked.finalContext.out.passages.length, 1);
    const indexed = await runFlowStudioGraph({ graph: graph({ operation: 'index', index: 'manuals', folder: 'docs', outputPath: 'out' }), input: {}, simulationMode: true, services });
    assert.equal(indexed.finalContext.out.files, 0);
    assert.equal(calls, 0);
});

test('a real run calls the service with the roots, the resolved question and the default limit', async () => {
    const requests = [];
    const services = {
        knowledge: {
            async index(request) { requests.push(['index', request]); return { index: request.index, folder: request.folder, files: 2, passages: 3, added: 2, changed: 0, removed: 0, embeddings: Boolean(request.embeddings) }; },
            async ask(request) { requests.push(['ask', request]); return { index: request.index, question: request.question, mode: 'words', passages: [], refreshed: { added: 0, changed: 0, removed: 0 } }; }
        }
    };
    const workspaceRoot = process.cwd();
    const indexed = await runFlowStudioGraph({
        graph: graph({ operation: 'index', index: 'manuals', folder: '{{dir}}', embeddings: { providerId: 'p', modelId: 'm' }, outputPath: 'out' }),
        input: { dir: 'docs' }, workspaceRoot, services
    });
    assert.equal(indexed.status, 'completed', indexed.error);
    assert.equal(indexed.finalContext.out.files, 2);
    const [, indexRequest] = requests[0];
    assert.equal(indexRequest.folder, 'docs');
    assert.deepEqual(indexRequest.patterns, []);
    assert.deepEqual(indexRequest.embeddings, { providerId: 'p', modelId: 'm' });
    assert.deepEqual(indexRequest.roots, { workspaceRoot, graph: [workspaceRoot] });

    const asked = await runFlowStudioGraph({ graph: graph({ operation: 'ask', index: 'manuals', question: 'About {{topic}}', outputPath: 'out' }), input: { topic: 'toner' }, workspaceRoot, services });
    assert.equal(asked.status, 'completed', asked.error);
    assert.deepEqual([requests[1][1].question, requests[1][1].limit], ['About toner', 5]);

    const empty = await runFlowStudioGraph({ graph: graph({ operation: 'ask', index: 'manuals', question: '{{topic}}', outputPath: 'out' }), input: {}, workspaceRoot, services });
    assert.equal(empty.status, 'failed');
    assert.equal(empty.error, t('blocks.knowledge.questionEmpty', { nodeId: 'kb' }));

    const missing = await runFlowStudioGraph({ graph: graph({ operation: 'ask', index: 'manuals', question: 'q', outputPath: 'out' }), input: {}, workspaceRoot });
    assert.equal(missing.status, 'failed');
    assert.equal(missing.error, t('blocks.serviceMissing', { type: 'knowledge', service: 'knowledge' }));
});
