'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    applyEntryDefaults,
    entryFields,
    flowStudioInputKind,
    setLocale,
    validateEntrySchema,
    validateFlowStudioGraph,
    validateFlowStudioInput
} = require('../lib');

setLocale('en');

function graphWith(schema, outputs) {
    return {
        version: 'flow-studio/v2',
        id: 'entry-schema',
        name: 'Entry schema',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'end', ...(schema === undefined ? {} : { input: { schema } }), ...(outputs ? { outputs } : {}) },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 10_000 }
    };
}

const FORM_SCHEMA = {
    type: 'object',
    required: ['topic', 'when', 'count'],
    properties: {
        topic: { type: 'string', title: 'Topic', maxLength: 20 },
        when: { type: 'string', format: 'date' },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        tone: { enum: ['formal', 'casual'], default: 'formal' },
        tags: { type: 'array', items: { enum: ['a', 'b'] } },
        notes: { type: 'string', 'x-flow-widget': 'textarea' },
        source: { type: 'string', 'x-flow-widget': 'file' },
        site: { type: 'string', format: 'uri' },
        urgent: { type: 'boolean', default: false }
    }
};

test('input kinds: one click, prompt and form', () => {
    assert.equal(flowStudioInputKind(graphWith(undefined)), 'one-click', 'no schema');
    assert.equal(flowStudioInputKind(graphWith({ type: 'object', properties: {} })), 'one-click', 'no properties');
    assert.equal(flowStudioInputKind(graphWith({ type: 'object', properties: { a: { type: 'string', default: 'x' }, b: { type: 'number', default: 2 } } })), 'one-click', 'all defaults');
    assert.equal(flowStudioInputKind(graphWith({ type: 'object', properties: { brief: { type: 'string', 'x-flow-widget': 'textarea' }, n: { type: 'number', default: 1 } } })), 'prompt');
    assert.equal(flowStudioInputKind(graphWith({ type: 'object', properties: { brief: { type: 'string' } } })), 'form', 'a short text is a form');
    assert.equal(flowStudioInputKind(graphWith(FORM_SCHEMA)), 'form');
});

test('entryFields reads widgets in declaration order', () => {
    const fields = entryFields(FORM_SCHEMA);
    assert.deepEqual(fields.map(field => [field.name, field.widget, field.required, field.hasDefault]), [
        ['topic', 'text', true, false], ['when', 'date', true, false], ['count', 'integer', true, false],
        ['tone', 'select', false, true], ['tags', 'multiselect', false, false], ['notes', 'textarea', false, false],
        ['source', 'file', false, false], ['site', 'uri', false, false], ['urgent', 'boolean', false, true]
    ]);
});

test('validateFlowStudioInput reports each failing field', () => {
    const graph = graphWith(FORM_SCHEMA);
    const missing = validateFlowStudioInput(graph, { topic: 'x' });
    assert.equal(missing.valid, false);
    assert.deepEqual(missing.errors.map(error => [error.field, error.code]).sort(), [['count', 'required'], ['when', 'required']]);
    assert.equal(missing.errors[0].message, 'This field is required.');

    const wrong = validateFlowStudioInput(graph, {
        topic: 'a'.repeat(21), when: '2026-13-45', count: 9, tone: 'loud', tags: ['c'], source: '../secret.txt', site: 'not a url'
    });
    const byField = Object.fromEntries(wrong.errors.map(error => [error.field, error.code]));
    assert.deepEqual(byField, { topic: 'maxLength', when: 'format', count: 'maximum', tone: 'enum', 'tags.0': 'enum', source: 'file', site: 'format' });

    const ok = validateFlowStudioInput(graph, applyEntryDefaults(graph, { topic: 'news', when: '2026-12-02', count: 3, source: 'docs/a.pdf', site: 'https://example.test/' }));
    assert.deepEqual(ok, { valid: true, errors: [] });
});

test('graphs without an Entry schema keep accepting any input', () => {
    assert.deepEqual(validateFlowStudioInput(graphWith(undefined), { anything: [1, 2], goal: 'x' }), { valid: true, errors: [] });
    assert.deepEqual(applyEntryDefaults(graphWith(undefined), { goal: 'x' }), { goal: 'x' });
});

test('applyEntryDefaults fills absent fields only', () => {
    const graph = graphWith(FORM_SCHEMA);
    assert.deepEqual(applyEntryDefaults(graph, { tone: 'casual' }), { tone: 'casual', urgent: false });
});

test('validateEntrySchema rejects unsupported schemas and the graph validator reports them', () => {
    const issues = [];
    validateEntrySchema({
        type: 'object', required: ['ghost'],
        properties: { a: { type: 'object' }, b: { type: 'string', format: 'email' }, c: { type: 'string', 'x-flow-widget': 'color' }, d: { type: 'array', items: { type: 'string' } }, e: { type: 'integer', default: 'x' } }
    }, (kind, code, message, path) => issues.push({ kind, code, path }));
    assert.deepEqual(issues.map(issue => `${issue.code}@${issue.path}`), [
        'input.schema.type@properties/a/type', 'input.schema.format@properties/b/format', 'input.schema.widget@properties/c/x-flow-widget',
        'input.schema.array@properties/d/items', 'input.schema.required@required/0', 'input.schema.default@properties/e/default'
    ]);

    const valid = validateFlowStudioGraph(graphWith(FORM_SCHEMA));
    assert.equal(valid.errors.filter(error => error.code.startsWith('input.schema')).length, 0, JSON.stringify(valid.errors));
    const invalid = validateFlowStudioGraph(graphWith({ type: 'object', properties: { b: { type: 'string', format: 'email' } } }));
    assert.ok(invalid.errors.some(error => error.code === 'input.schema.format' && error.path === 'nodes/0/input/schema/properties/b/format'), JSON.stringify(invalid.errors));
});

test('the Entry outputs mapping is untouched by the schema', () => {
    const graph = graphWith(FORM_SCHEMA, { topic: 'request.topic' });
    assert.deepEqual(graph.nodes[0].outputs, { topic: 'request.topic' });
    assert.equal(validateFlowStudioGraph(graph).errors.filter(error => error.code.startsWith('input.')).length, 0);
});
