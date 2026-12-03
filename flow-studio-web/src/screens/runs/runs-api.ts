import type { FlowStudioRunStatus, FlowStudioTriggerKind } from 'flow-studio-shared';
import { api } from '../../app/session';

export type RunStatus = FlowStudioRunStatus;
/**
 * What started a run; mirrors `FlowRunOrigin` of the CLI. A trigger's `name` is its trigger id, `event` the event
 * summary and `test` marks a Test run.
 */
export type RunOrigin = { kind: 'manual' } | { kind: 'api' }
    | { kind: 'failure' | FlowStudioTriggerKind; name: string; event?: string; test?: boolean };
export type RunOriginKind = RunOrigin['kind'];
/** Every origin, in the order the filter offers them (the CLI's `FLOW_RUN_ORIGINS`). */
export const RUN_ORIGINS = ['manual', 'api', 'failure', 'schedule', 'webhook', 'folder', 'run', 'email', 'git', 'logon', 'telegram'] as const satisfies readonly RunOriginKind[];
/** Fails to compile when an origin kind is missing from the list. */
const ALL_ORIGINS_LISTED: [Exclude<RunOriginKind, (typeof RUN_ORIGINS)[number]>] extends [never] ? true : false = true;
void ALL_ORIGINS_LISTED;

/** What a waiting run waits on; mirrors `FlowRunWaitingItem` of the CLI's run summaries. */
export interface RunWaitingItem {
    kind: 'form' | 'review' | 'gate';
    title: string;
    stepId: string;
    stepLabel: string;
    since: string;
    dueAt?: string;
}

/** One row of the runs list; mirrors `FlowRunSummary` of `flow-studio-cli/src/run-summary.ts`. */
export interface RunSummary {
    runId: string;
    flowId: string;
    flowName: string;
    status: RunStatus;
    origin: RunOrigin;
    startedAt: string;
    updatedAt: string;
    durationMs: number;
    stepsDone: number;
    stepsTotal: number;
    costUsd: number;
    tokens: number;
    waiting?: RunWaitingItem;
    error?: string;
}

export interface RunSummaryPage {
    ok: boolean;
    runs: RunSummary[];
    /** Per status, under every filter except `status`. */
    counts: Record<RunStatus, number>;
    /** Rows matching every filter, across all pages. */
    total: number;
    nextCursor?: string;
}

/** The filters of `GET /api/run-summaries`; `from` and `to` are ISO times. */
export interface RunSummaryQuery {
    status?: RunStatus;
    flow?: string;
    origin?: RunOriginKind;
    from?: string;
    to?: string;
    q?: string;
    limit?: number;
    cursor?: string;
}

/** Routes of the `runs` feature of the CLI (`flow-studio-cli/src/features/runs/`). */
export const runsApi = {
    /** One page of run summaries, newest first, with the counts per status under the same filters. */
    page: (query: RunSummaryQuery) => api().request<RunSummaryPage>('GET', '/api/run-summaries', { query: { ...query } })
};
