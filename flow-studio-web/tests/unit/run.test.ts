import { describe, expect, it } from 'vitest';
import type { FlowStudioGraph, FlowStudioRunEvent } from '@cybervinci/flow-shared';
import type { RunRecord } from '../../src/api/client';
import { chartSeries } from '../../src/dialog/chart-data';
import { collectMemoryCandidates, focusNode, nodeStatuses, openInteraction, runGraphState, runMetrics } from '../../src/screens/run/runState';

const graph: FlowStudioGraph = {
    version: 'flow-studio/v2',
    id: 'g',
    name: 'G',
    start: 'a',
    budget: { maxSteps: 10 },
    nodes: [
        { id: 'a', type: 'input', label: 'A' },
        { id: 'b', type: 'agent', label: 'B' },
        { id: 'c', type: 'dialog', label: 'C' },
        { id: 'd', type: 'end', label: 'D' }
    ],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'cd', from: 'c', to: 'd' }]
};

let step = 0;
const event = (kind: FlowStudioRunEvent['kind'], nodeId?: string, detail?: Record<string, unknown>): FlowStudioRunEvent =>
    ({ kind, nodeId, runId: 'r', message: kind, step: step++, at: new Date(1_000 * step).toISOString(), ...(detail ? { detail } : {}) });

function record(status: RunRecord['status'], events: FlowStudioRunEvent[], extra: Partial<RunRecord> = {}): RunRecord {
    return { version: '1', id: 'r', graph, input: {}, status, createdAt: new Date(0).toISOString(), updatedAt: new Date(5_000).toISOString(), events, checkpoints: [], effects: [], ...extra };
}

describe('run state', () => {
    it('marks done (including blocks without node.success), running, needs-you and pending', () => {
        const events = [
            event('node.enter', 'a'), event('checkpoint.created', 'a', { reason: 'node-complete' }),
            event('node.enter', 'b'), event('node.success', 'b'), event('checkpoint.created', 'b', { reason: 'node-complete' }),
            event('node.enter', 'c')
        ];
        expect(nodeStatuses(graph, events, 'running')).toEqual({ a: 'completed', b: 'completed', c: 'running', d: 'pending' });
        const waiting = [...events, event('dialog.opened', 'c')];
        const state = runGraphState(graph, record('waiting', waiting));
        expect(state.nodes).toEqual({ a: 'completed', b: 'completed', c: 'waiting', d: 'pending' });
        expect(state.activeEdges).toEqual(['bc']);
        expect(focusNode(record('waiting', waiting), state.nodes)).toBe('c');
        expect(nodeStatuses(graph, [...waiting, event('dialog.answered', 'c'), event('node.enter', 'd')], 'cancelled')).toMatchObject({ c: 'cancelled', d: 'cancelled' });
    });

    it('measures steps, tokens, cost and budget used', () => {
        const metrics = runMetrics(record('running', [event('node.enter', 'a'), event('node.enter', 'b'), event('budget.updated', 'b', { usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01 } })]), 4_000);
        expect(metrics).toMatchObject({ steps: 2, maxSteps: 10, inputTokens: 10, outputTokens: 5, costUsd: 0.01, durationMs: 4_000, budgetUsed: 0.2 });
    });

    it('reads the open interaction of a waiting run', () => {
        const waiting = record('waiting', [], {
            graph: { ...graph, nodes: graph.nodes.map(node => (node.id === 'c' ? { ...node, type: 'wait', wait: { kind: 'event', eventName: 'go' } } : node)) },
            result: { runId: 'r', graphId: 'g', status: 'waiting', startedAt: '', visited: [], artifacts: [], finalContext: {}, events: [], checkpoints: [], effects: [], usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0 }, waiting: { nodeId: 'c', kind: 'wait', checkpointId: 'k', detail: { interaction: { type: 'wait', kind: 'event', eventName: 'go', dueAt: '2030-01-01T00:00:00.000Z' } } } }
        });
        expect(openInteraction(waiting)).toMatchObject({ kind: 'wait', nodeId: 'c', label: 'C', waitKind: 'event', eventName: 'go', dueAt: '2030-01-01T00:00:00.000Z' });
    });

    it('finds memory candidates once, with their path', () => {
        const candidate = { id: 'm', revision: 1, status: 'candidate', value: 'x', scope: 'workflow' };
        expect(collectMemoryCandidates({ memory: { list: [candidate] } }, { again: candidate }).map(item => item.path)).toEqual(['checkpoint.context.memory.list[0]']);
    });
});

describe('chart viewer data', () => {
    it('reads Chart block points with series', () => {
        expect(chartSeries([{ group: 'A', value: 1, series: 'x' }, { group: 'B', value: 2, series: 'x' }, { group: 'A', value: 3, series: 'y' }])).toEqual({
            kind: 'bar', title: undefined, categories: ['A', 'B'], series: [{ name: 'x', values: [1, 2] }, { name: 'y', values: [3, 0] }]
        });
    });

    it('reads plain rows, counts rows without numbers and keeps the declared kind', () => {
        expect(chartSeries({ kind: 'pie', rows: [{ source: 'Blog' }, { source: 'Blog' }, { source: 'News' }] })).toMatchObject({ kind: 'pie', categories: ['Blog', 'News'], series: [{ values: [2, 1] }] });
        expect(chartSeries([{ source: 'Blog', items: 3 }])).toMatchObject({ categories: ['Blog'], series: [{ name: 'items', values: [3] }] });
        expect(chartSeries([])).toBeUndefined();
    });
});
