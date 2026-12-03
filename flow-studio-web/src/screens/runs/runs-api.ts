import type { FlowStudioRunStatus } from 'flow-studio-shared';
import { api } from '../../app/session';

export type RunStatus = FlowStudioRunStatus;
export type RunOrigin = { kind: 'manual' } | { kind: 'schedule'; name: string } | { kind: 'api' };
export type RunOriginKind = RunOrigin['kind'];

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
    waiting?: { kind: 'form' | 'review' | 'gate'; title: string; stepId: string; stepLabel: string; since: string; dueAt?: string };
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
