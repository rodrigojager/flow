import { t, FLOW_RUN_SUMMARY_FORMAT, FLOW_STUDIO_TRIGGER_KINDS, type FlowStudioRunStatus, type FlowStudioTriggerKind } from 'flow-studio-shared';
import type { FlowStudioRunRecord } from './run-store';

/** What started a run; a trigger's `name` is its trigger id, `event` the event summary, `test` a Test run. */
export type FlowRunOrigin = { kind: 'manual' } | { kind: 'api' }
    | { kind: 'failure' | FlowStudioTriggerKind; name: string; event?: string; test?: boolean };

/** The person a waiting run waits for: a form to fill, a review to read, or a gate to decide. */
export interface FlowRunWaitingItem {
    kind: 'form' | 'review' | 'gate';
    title: string;
    stepId: string;
    stepLabel: string;
    since: string;
    dueAt?: string;
}

/** One row of the runs list: computed when a run is saved, so a page never parses full records. */
export interface FlowRunSummary {
    format: typeof FLOW_RUN_SUMMARY_FORMAT;
    runId: string;
    flowId: string;
    flowName: string;
    status: FlowStudioRunStatus;
    origin: FlowRunOrigin;
    startedAt: string;
    updatedAt: string;
    durationMs: number;
    stepsDone: number;
    stepsTotal: number;
    costUsd: number;
    tokens: number;
    waiting?: FlowRunWaitingItem;
    error?: string;
}

export interface FlowRunSummaryQuery {
    status?: FlowStudioRunStatus[];
    flowId?: string;
    origin?: FlowRunOrigin['kind'];
    /** ISO times; a run is kept when `from <= startedAt <= to`. */
    from?: string;
    to?: string;
    /** Matched case-insensitively against the flow name and the run id. */
    text?: string;
    limit?: number;
    cursor?: string;
}

export interface FlowRunSummaryPage {
    runs: FlowRunSummary[];
    /** Per status, under every filter except `status`. */
    counts: Record<FlowStudioRunStatus, number>;
    /** Rows matching every filter, across all pages. */
    total: number;
    nextCursor?: string;
}

export const FLOW_RUN_STATUSES: readonly FlowStudioRunStatus[] = ['running', 'waiting', 'completed', 'failed', 'cancelled'];
export const FLOW_RUN_ORIGINS: readonly FlowRunOrigin['kind'][] = ['manual', 'api', 'failure', ...FLOW_STUDIO_TRIGGER_KINDS];
export const FLOW_RUN_SUMMARY_PAGE_DEFAULT = 50;
export const FLOW_RUN_SUMMARY_PAGE_MAX = 200;

export function summarizeRun(record: FlowStudioRunRecord): FlowRunSummary {
    const result = record.result;
    const startedAt = record.createdAt;
    const endedAt = result?.finishedAt || record.updatedAt;
    const visited = result?.visited || record.checkpoints[record.checkpoints.length - 1]?.visited || [];
    const usage = result?.usage;
    const waiting = waitingItemOf(record);
    const error = firstLine(record.error ?? result?.error);
    return {
        format: FLOW_RUN_SUMMARY_FORMAT,
        runId: record.id,
        flowId: record.graph.id,
        flowName: record.graph.name || record.graph.id,
        status: record.status,
        origin: originOf(record),
        startedAt,
        updatedAt: record.updatedAt,
        durationMs: Math.max(0, (Date.parse(endedAt) || 0) - (Date.parse(startedAt) || 0)),
        stepsDone: new Set(visited).size,
        stepsTotal: record.graph.nodes.length,
        costUsd: finiteNumber(usage?.costUsd),
        tokens: finiteNumber(usage?.inputTokens) + finiteNumber(usage?.outputTokens),
        ...(waiting ? { waiting } : {}),
        ...(error ? { error } : {})
    };
}

export function queryRunSummaries(summaries: FlowRunSummary[], query: FlowRunSummaryQuery): FlowRunSummaryPage {
    const from = query.from ? Date.parse(query.from) : Number.NaN;
    const to = query.to ? Date.parse(query.to) : Number.NaN;
    const text = query.text?.trim().toLowerCase();
    const filtered = summaries.filter(summary => {
        if (query.flowId && summary.flowId !== query.flowId) return false;
        if (query.origin && summary.origin.kind !== query.origin) return false;
        const started = Date.parse(summary.startedAt);
        if (Number.isFinite(from) && !(started >= from)) return false;
        if (Number.isFinite(to) && !(started <= to)) return false;
        if (text && !summary.flowName.toLowerCase().includes(text) && !summary.runId.toLowerCase().includes(text)) return false;
        return true;
    });
    const counts = Object.fromEntries(FLOW_RUN_STATUSES.map(status => [status, 0])) as Record<FlowStudioRunStatus, number>;
    for (const summary of filtered) if (summary.status in counts) counts[summary.status] += 1;
    const statuses = query.status?.length ? new Set(query.status) : undefined;
    const matching = (statuses ? filtered.filter(summary => statuses.has(summary.status)) : filtered).sort(compareNewestFirst);
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const remaining = after ? matching.filter(summary => compareNewestFirst(summary, after) > 0) : matching;
    const limit = clampLimit(query.limit);
    const runs = remaining.slice(0, limit);
    const last = runs[runs.length - 1];
    return {
        runs,
        counts,
        total: matching.length,
        ...(remaining.length > limit && last ? { nextCursor: encodeCursor(last) } : {})
    };
}

function originOf(record: FlowStudioRunRecord): FlowRunOrigin {
    const trigger = record.trigger;
    if (!trigger || trigger.kind === 'manual') return { kind: 'manual' };
    if (trigger.kind === 'api') return { kind: 'api' };
    return {
        kind: trigger.kind,
        name: trigger.triggerId || '',
        ...(trigger.summary ? { event: trigger.summary } : {}),
        ...(trigger.test ? { test: true } : {})
    };
}

function waitingItemOf(record: FlowStudioRunRecord): FlowRunWaitingItem | undefined {
    const waiting = record.result?.waiting;
    if (record.status !== 'waiting' || !waiting || (waiting.kind !== 'dialog' && waiting.kind !== 'gate')) return undefined;
    const node = record.graph.nodes.find(item => item.id === waiting.nodeId);
    const detail = waiting.detail || {};
    const checkpoint = record.checkpoints.find(item => item.id === waiting.checkpointId);
    const since = stringOf(detail.openedAt) || checkpoint?.createdAt || record.updatedAt;
    const stepLabel = node?.label || waiting.nodeId;
    if (waiting.kind === 'gate') {
        const timeoutMs = node?.gate?.timeoutMs;
        const dueAt = stringOf(detail.dueAt)
            || (timeoutMs && Number.isFinite(Date.parse(since)) ? new Date(Date.parse(since) + timeoutMs).toISOString() : undefined);
        return { kind: 'gate', title: stepLabel, stepId: waiting.nodeId, stepLabel, since, ...(dueAt ? { dueAt } : {}) };
    }
    const resolved = detail.dialog && typeof detail.dialog === 'object' ? stringOf((detail.dialog as Record<string, unknown>).title) : undefined;
    const config = node?.dialog;
    const viewers = Array.isArray(detail.show) ? detail.show.length : config?.show?.length || 0;
    const dueAt = stringOf(detail.dueAt);
    return {
        kind: viewers > 0 ? 'review' : 'form',
        title: resolved || config?.title || stepLabel,
        stepId: waiting.nodeId,
        stepLabel,
        since,
        ...(dueAt ? { dueAt } : {})
    };
}

function compareNewestFirst(left: Pick<FlowRunSummary, 'startedAt' | 'runId'>, right: Pick<FlowRunSummary, 'startedAt' | 'runId'>): number {
    const byStart = (Date.parse(right.startedAt) || 0) - (Date.parse(left.startedAt) || 0);
    if (byStart !== 0) return byStart;
    return left.runId < right.runId ? 1 : left.runId > right.runId ? -1 : 0;
}

function encodeCursor(summary: FlowRunSummary): string {
    return Buffer.from(JSON.stringify([summary.startedAt, summary.runId]), 'utf-8').toString('base64url');
}

function decodeCursor(cursor: string): Pick<FlowRunSummary, 'startedAt' | 'runId'> {
    try {
        const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'));
        if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
            return { startedAt: parsed[0], runId: parsed[1] };
        }
    } catch { /* reported below */ }
    throw new Error(t('runs.list.invalidCursor'));
}

function clampLimit(limit: number | undefined): number {
    if (limit === undefined || !Number.isFinite(limit)) return FLOW_RUN_SUMMARY_PAGE_DEFAULT;
    return Math.min(FLOW_RUN_SUMMARY_PAGE_MAX, Math.max(1, Math.floor(limit)));
}

function firstLine(text: string | undefined): string | undefined {
    const line = text?.split(/\r?\n/).map(item => item.trim()).find(Boolean);
    return line || undefined;
}

function stringOf(value: unknown): string | undefined {
    return typeof value === 'string' && value ? value : undefined;
}

function finiteNumber(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
