import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FlowStudioGraph, FlowStudioRunEvent } from 'flow-studio-shared';
import type { RunRecord } from '../../src/api/client';
import { ON_ERROR_FIELDS, RUN_FIELDS, NODE_FIELDS, fieldLabelKey } from '../../src/screens/editor/fields';
import { normalizeOnError } from '../../src/screens/editor/OnErrorSection';
import { normalizeOnFailure } from '../../src/screens/editor/OnFailureSection';
import { handledErrors, runGraphState } from '../../src/screens/run/runState';

const graph: FlowStudioGraph = {
    format: 'flow', id: 'g', name: 'G', start: 'a',
    nodes: [
        { id: 'a', type: 'input', label: 'A' },
        { id: 'b', type: 'agent', label: 'B' },
        { id: 'c', type: 'transform', label: 'C' },
        { id: 'fix', type: 'transform', label: 'Fix' },
        { id: 'd', type: 'end', label: 'D' }
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'fix', to: 'd' }]
};

let step = 0;
const event = (kind: FlowStudioRunEvent['kind'], nodeId?: string, detail?: Record<string, unknown>): FlowStudioRunEvent =>
    ({ kind, nodeId, runId: 'r', message: kind, step: step++, at: new Date(1_000 * step).toISOString(), ...(detail ? { detail } : {}) });

const catalog = (locale: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../src/i18n/${locale}/editor.json`, import.meta.url)), 'utf-8'));

describe('onError in the inspector', () => {
    it('keeps a retry complete, drops an empty one and the fields the chosen then does not use', () => {
        expect(normalizeOnError({ id: 'x', onError: { retry: { times: 2 } } })).toEqual({ id: 'x', onError: { retry: { times: 2, delayMs: 0 } } });
        expect(normalizeOnError({ id: 'x', onError: { retry: { times: 0, delayMs: 0 }, then: 'stop' } })).toEqual({ id: 'x', onError: { then: 'stop' } });
        expect(normalizeOnError({ id: 'x', onError: { then: 'continue', goto: 'y', output: { a: 1 } } })).toEqual({ id: 'x', onError: { then: 'continue', output: { a: 1 } } });
        expect(normalizeOnError({ id: 'x', onError: { then: 'goto', goto: 'y', output: { a: 1 } } })).toEqual({ id: 'x', onError: { then: 'goto', goto: 'y' } });
        expect(normalizeOnError({ id: 'x', onError: { retry: { times: 0, delayMs: 0 } } })).toEqual({ id: 'x' });
    });

    it('the removed fields are gone from every field list and the On error labels exist in both languages', () => {
        const paths = [...RUN_FIELDS, ...Object.values(NODE_FIELDS).flat()].filter(spec => spec.kind !== 'section').map(spec => (spec as { path: string }).path);
        for (const removed of ['retries', 'retryDelayMs', 'continueOnError', 'command.retries', 'command.retryDelayMs', 'fork.continueOnError']) expect(paths).not.toContain(removed);
        for (const locale of ['en', 'pt-BR']) {
            const editor = catalog(locale);
            for (const spec of ON_ERROR_FIELDS) {
                if (spec.kind === 'section') expect(editor.sections[spec.label], `${locale} section`).toBeTruthy();
                else expect(editor.fields[fieldLabelKey(spec)], `${locale} ${spec.path}`).toBeTruthy();
            }
            for (const then of ['stop', 'continue', 'goto']) expect(editor.onError.help[then]).toBeTruthy();
            expect(editor.onFailure.title).toBeTruthy();
        }
    });
});

describe('onFailure in the flow settings', () => {
    it('keeps only what is set; e-mail recipients only with the e-mail channel', () => {
        expect(normalizeOnFailure({})).toBeUndefined();
        expect(normalizeOnFailure({ notify: [], startFlow: '' })).toBeUndefined();
        expect(normalizeOnFailure({ notify: ['telegram'], email: { to: ['a@b.c'] } })).toEqual({ notify: ['telegram'] });
        expect(normalizeOnFailure({ notify: ['email'], email: { to: ['a@b.c'] }, startFlow: 'incident' })).toEqual({ notify: ['email'], email: { to: ['a@b.c'] }, startFlow: 'incident' });
    });
});

describe('handled errors in the run view', () => {
    it('marks retried, continued and routed nodes and draws one error edge per goto', () => {
        const events = [
            event('node.enter', 'a'), event('node.enter', 'b'),
            event('node.retry', 'b', { attempt: 1, delayMs: 10, error: 'x' }), event('node.success', 'b'),
            event('node.enter', 'c'), event('node.handled', 'c', { then: 'goto', goto: 'fix', attempts: 1, error: 'y' }),
            event('node.enter', 'fix'), event('node.success', 'fix')
        ];
        expect(handledErrors(graph, events)).toEqual({ handled: { b: 'retried', c: 'routed' }, errorEdges: [{ from: 'c', to: 'fix' }] });
        const continued = handledErrors(graph, [event('node.handled', 'c', { then: 'continue', attempts: 2, error: 'z' })]);
        expect(continued).toEqual({ handled: { c: 'continued' }, errorEdges: [] });
        const record: RunRecord = { format: 'flow-run', id: 'r', graph, input: {}, status: 'completed', createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), events, checkpoints: [], effects: [] } as RunRecord;
        const state = runGraphState(graph, record);
        expect(state.handled).toEqual({ b: 'retried', c: 'routed' });
        expect(state.errorEdges).toEqual([{ from: 'c', to: 'fix' }]);
    });
});
