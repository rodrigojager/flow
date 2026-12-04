'use strict';

// Extract block (slice D2): fields with confidences from a replayed model answer, the review dialog of the fields
// under the threshold, its resume through the handler, the tool form and the simulation.
const test = require('node:test');
const assert = require('node:assert/strict');

const { runFlowStudioGraph, setLocale, validateFlowStudioGraph, blockHandlerFor, dialogSurfaceProblems, validateDialogAnswer } = require('../lib');

setLocale('en');

const ALLOW = { allow: ['runner:invoke', 'tool:read'] };
const SCHEMA = {
    type: 'object',
    properties: {
        number: { type: 'string', title: 'Invoice number' },
        total: { type: 'number' },
        issued: { type: 'string', format: 'date' },
        currency: { enum: ['BRL', 'USD', 'EUR'] }
    },
    required: ['number', 'total']
};
const DOCUMENT = { format: 'txt', path: 'inbox/invoice.txt', text: 'Invoice INV-7 issued 2026-11-30, total 1,250.00 BRL.', warnings: [] };

function graph(extract = {}, extra = {}) {
    return {
        format: 'flow', id: 'extract', name: 'Extract', start: 'start', permissions: ALLOW,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'extract', position: { x: 0, y: 0 } },
            {
                id: 'extract', type: 'extract', label: 'Invoice fields', position: { x: 0, y: 200 },
                extract: { schema: SCHEMA, from: 'document', provider: { providerId: 'fake' }, outputPath: 'invoice', ...extract }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ],
        edges: [{ id: 'extract-end', from: 'extract', to: 'end' }],
        ...extra
    };
}

/** An adapter replaying one extraction answer; every call is kept. */
function replay(fields) {
    const calls = [];
    const adapter = async args => {
        calls.push(args);
        return { output: { extraction: { fields } }, summary: 'extracted', usage: { inputTokens: 40, outputTokens: 12 } };
    };
    return { adapter, calls };
}

function recorder() {
    const opened = [];
    const closed = [];
    return {
        opened, closed,
        services: { dialog: { async opened(request) { opened.push(request); }, async closed(runId, nodeId, value) { closed.push({ runId, nodeId, value }); } } }
    };
}

const answer = (data, action = 'save') => ({ action, data, by: 'local user', at: new Date().toISOString(), channel: 'studio' });
const sure = (value, confidence = 0.97) => ({ value, confidence });
const run = (g, adapter, services, more = {}) => runFlowStudioGraph({ graph: g, input: { document: DOCUMENT }, runnerAdapters: { fake: adapter }, services, ...more });

test('the config accepts strings, dates, numbers, integers, booleans and enums, and refuses anything else', () => {
    assert.equal(validateFlowStudioGraph(graph()).valid, true, JSON.stringify(validateFlowStudioGraph(graph()).errors));
    const errorsOf = schema => validateFlowStudioGraph(graph({ schema })).errors.map(error => error.message).join('\n');
    assert.match(errorsOf({ type: 'array' }), /schema of type "object"/);
    assert.match(errorsOf({ type: 'object', properties: { tags: { type: 'array' } } }), /field "tags" must be/);
    assert.match(errorsOf({ type: 'object', properties: { mail: { type: 'string', format: 'email' } } }), /format "email"/);
    assert.match(errorsOf({ type: 'object', properties: { a: { type: 'string' } }, required: ['b'] }), /requires "b"/);
    assert.match(errorsOf({ type: 'object', properties: { a: { enum: [1, 2] } } }), /field "a" must be/);
    assert.ok(validateFlowStudioGraph(graph({ threshold: 1.5 })).errors.some(error => /threshold/.test(error.path || error.message)));
});

test('every field above the threshold: fields with confidences, no wait, usage counted', async () => {
    const { adapter, calls } = replay({ number: sure('INV-7'), total: sure(1250), issued: sure('2026-11-30', 0.9), currency: sure('BRL', 0.85) });
    const rec = recorder();
    const result = await run(graph(), adapter, rec.services);
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.invoice, {
        fields: { number: 'INV-7', total: 1250, issued: '2026-11-30', currency: 'BRL' },
        confidence: { number: 0.97, total: 0.97, issued: 0.9, currency: 0.85 },
        reviewed: [], corrected: []
    });
    assert.equal(rec.opened.length, 0, 'no dialog is opened');
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0].node.outputs), ['extraction'], 'the model is asked for the extraction output only');
    assert.match(calls[0].prompt, /Invoice INV-7 issued 2026-11-30/, 'the text of the document content is sent');
    assert.match(calls[0].prompt, /"currency"/, 'the schema is sent');
    assert.equal(result.usage.inputTokens, 40, 'the model turn counts in the run usage');
});

test('a field under the threshold pauses with only that field, prefilled; the answer merges into fields and corrected', async () => {
    const { adapter } = replay({ number: sure('INV-7'), total: sure(1250, 0.4), issued: sure('2026-11-30'), currency: sure('BRL') });
    const rec = recorder();
    const g = graph();
    const waiting = await run(g, adapter, rec.services);
    assert.equal(waiting.status, 'waiting', waiting.error);
    assert.equal(waiting.waiting.kind, 'dialog');
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    assert.equal(checkpoint.nodeId, 'extract');
    assert.deepEqual(checkpoint.metadata.source, { kind: 'block', type: 'extract' });
    assert.deepEqual(checkpoint.metadata.saved.confidence.total, 0.4);
    const dialog = checkpoint.metadata.dialog;
    const inputs = dialog.surface.components.filter(component => component.id !== 'root');
    assert.equal(inputs.length, 1, 'one input: the uncertain field');
    assert.deepEqual(inputs[0].value, { '@path': '/total' });
    assert.equal(inputs[0].variant, 'number');
    assert.ok(inputs[0]['@checks'].some(check => check.condition['@call'] === 'required'), 'required when the schema requires it');
    assert.equal(dialog.surface.dataModel.total, '1250', 'prefilled with the extracted value');
    assert.equal(dialog.surface.dataModel.number, 'INV-7', 'every field is declared in the data model');
    assert.deepEqual(dialog.actions.map(action => [action.id, action.style]), [['save', 'primary']]);
    assert.deepEqual(dialogSurfaceProblems(dialog), []);
    assert.equal(rec.opened.length, 1);
    assert.equal(rec.opened[0].nodeId, 'extract');
    assert.ok(waiting.events.some(event => event.kind === 'dialog.opened' && event.detail.source.kind === 'block'));

    const done = await run(g, adapter, rec.services, { runId: waiting.runId, resume: { checkpoint, answer: answer({ ...dialog.surface.dataModel, total: '1350.5' }) } });
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(done.finalContext.invoice.fields, { number: 'INV-7', total: 1350.5, issued: '2026-11-30', currency: 'BRL' });
    assert.deepEqual(done.finalContext.invoice.reviewed, ['total']);
    assert.deepEqual(done.finalContext.invoice.corrected, ['total']);
    assert.equal(rec.closed.length, 1, 'the dialog service hears the answer');
    assert.ok(done.events.some(event => event.kind === 'dialog.answered' && event.nodeId === 'extract'));
    assert.ok(done.artifacts.some(artifact => artifact.kind === 'evidence' && artifact.nodeId === 'extract'));
});

test('a value that fails its property goes to the review with confidence 0; an enum is a single choice, unwrapped on resume', async () => {
    const { adapter } = replay({ number: sure('INV-7'), total: sure('about a thousand', 0.99), currency: sure('YEN', 0.99) });
    const g = graph();
    const rec = recorder();
    const waiting = await run(g, adapter, rec.services);
    assert.equal(waiting.status, 'waiting', waiting.error);
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    assert.equal(checkpoint.metadata.saved.confidence.total, 0);
    assert.equal(checkpoint.metadata.saved.confidence.currency, 0);
    assert.deepEqual(checkpoint.metadata.saved.reviewed, ['total', 'issued', 'currency'], 'a missing value has confidence 0 too');
    const dialog = checkpoint.metadata.dialog;
    const picker = dialog.surface.components.find(component => component.component === 'ChoicePicker');
    assert.equal(picker.variant, 'mutuallyExclusive');
    assert.equal(picker.acceptTypedValue, false);
    assert.deepEqual(dialog.surface.dataModel.currency, ['YEN']);
    const date = dialog.surface.components.find(component => component.component === 'DateTimeInput');
    assert.equal(date.enableTime, false);

    const refused = validateDialogAnswer(dialog, { action: 'save', data: { ...dialog.surface.dataModel, total: 'abc', currency: ['USD'] } });
    assert.equal(refused.valid, false, 'the review refuses a number field that is not a number');

    const done = await run(g, adapter, rec.services, { runId: waiting.runId, resume: { checkpoint, answer: answer({ ...dialog.surface.dataModel, total: '990', currency: ['USD'], issued: '' }) } });
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(done.finalContext.invoice.fields, { number: 'INV-7', total: 990, currency: 'USD' });
    assert.deepEqual(done.finalContext.invoice.corrected, ['total', 'currency']);
});

test('a resume whose result still fails the schema fails the step', async () => {
    const { adapter } = replay({ number: sure('INV-7', 0.2), total: sure(1250) });
    const g = graph();
    const rec = recorder();
    const waiting = await run(g, adapter, rec.services);
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    // The dialog would refuse an empty required field; the handler checks the whole result again anyway.
    const handler = blockHandlerFor('extract');
    const node = g.nodes.find(item => item.id === 'extract');
    const runtime = { t: (key, params) => `${key} ${JSON.stringify(params)}` };
    await assert.rejects(handler.resume(node, {}, answer({ number: '' }), checkpoint.metadata.saved, runtime), /blocks\.extract\.invalid/);
});

test('review false writes without waiting, and an invalid value then fails the step', async () => {
    const low = replay({ number: sure('INV-7', 0.1), total: sure(1250, 0.1) });
    const written = await run(graph({ review: false }), low.adapter, recorder().services);
    assert.equal(written.status, 'completed', written.error);
    assert.deepEqual(written.finalContext.invoice.confidence, { number: 0.1, total: 0.1, issued: 0, currency: 0 });
    const invalid = replay({ number: sure('INV-7'), total: sure('n/a') });
    const failed = await run(graph({ review: false }), invalid.adapter, recorder().services);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /do not match its schema/);
});

test('the tool form: the listing schema wins, review is off, and an invalid value fails the call', async () => {
    const form = blockHandlerFor('extract').tool;
    assert.equal(form.name, 'extract');
    const config = form.toConfig({ text: 'x', schema: { type: 'object', properties: { other: { type: 'string' } } } }, { schema: SCHEMA, threshold: 0.5 });
    assert.deepEqual(config, { schema: SCHEMA, threshold: 0.5, from: 'toolInput.text', review: false, outputPath: 'toolResult' });

    const turns = [];
    const adapter = async args => {
        if (args.node.outputs && 'extraction' in args.node.outputs) return { output: { extraction: { fields: { number: sure('INV-7'), total: sure('not a number') } } }, usage: { inputTokens: 7, outputTokens: 3 } };
        turns.push(args.turns || []);
        if (turns.length === 1) return { output: {}, toolUses: [{ id: 'use-1', name: 'extract', input: { text: DOCUMENT.text } }], usage: { inputTokens: 10, outputTokens: 2 } };
        return { output: { answer: 'done' }, summary: 'done', usage: { inputTokens: 5, outputTokens: 1 } };
    };
    const g = {
        format: 'flow', id: 'extract-tool', name: 'Extract tool', start: 'start', permissions: ALLOW,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'agent', position: { x: 0, y: 0 } },
            {
                id: 'agent', type: 'agent', label: 'Agent', prompt: 'Read the invoice', runner: { providerId: 'fake' }, next: 'end',
                outputs: { answer: 'answer' }, agentTools: [{ use: 'extract', config: { schema: SCHEMA, provider: { providerId: 'fake' } } }], position: { x: 0, y: 200 }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ],
        edges: []
    };
    assert.equal(validateFlowStudioGraph(g).valid, true, JSON.stringify(validateFlowStudioGraph(g).errors));
    const result = await runFlowStudioGraph({ graph: g, runnerAdapters: { fake: adapter }, services: recorder().services });
    assert.equal(result.status, 'completed', result.error);
    const failed = result.events.find(event => event.kind === 'tool.completed' && event.detail.useId === 'use-1');
    assert.equal(failed.detail.isError, true);
    assert.match(failed.detail.error, /do not match its schema/);
    assert.equal(turns[1][0].results[0].isError, true, 'the model hears the failure');
    assert.equal(result.usage.inputTokens, 22, 'the extraction turn counts in the agent step');
});

test('simulation fills each field from its default, first enum value or a sample of its type, with confidence 1', async () => {
    const schema = { type: 'object', properties: { a: { type: 'string', default: 'x' }, b: { enum: ['p', 'q'] }, c: { type: 'integer' }, d: { type: 'boolean' }, e: { type: 'string', format: 'date' } } };
    const result = await runFlowStudioGraph({ graph: graph({ schema }), input: { document: DOCUMENT }, simulationMode: true });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.invoice, {
        fields: { a: 'x', b: 'p', c: 1, d: false, e: '2026-01-01' },
        confidence: { a: 1, b: 1, c: 1, d: 1, e: 1 }, reviewed: [], corrected: []
    });
});

test('a dialog checkpoint of a block without resume fails the run with blockCannotResume', async () => {
    const { adapter } = replay({ number: sure('INV-7', 0.2), total: sure(1250) });
    const g = graph();
    g.nodes.splice(2, 0, { id: 'save', type: 'store', label: 'Save', position: { x: 0, y: 300 }, store: { collection: 'k', operation: 'find', outputPath: 'stored' } });
    const rec = recorder();
    const waiting = await run(g, adapter, rec.services);
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    const moved = { ...checkpoint, nodeId: 'save', metadata: { ...checkpoint.metadata, source: { kind: 'block', type: 'store' } } };
    const failed = await run(g, adapter, rec.services, { runId: waiting.runId, resume: { checkpoint: moved, answer: answer({ ...checkpoint.metadata.dialog.surface.dataModel, number: 'INV-8' }) } });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /paused with a dialog but cannot resume/);
});
