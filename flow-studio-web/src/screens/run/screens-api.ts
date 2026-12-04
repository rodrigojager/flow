/** `POST /api/screens/keep`: keeps a generated screen of a run as a node of its workspace graph (ADR-0002). */
import { api } from '../../app/session';

export interface KeepScreenAnswer {
    ok: boolean;
    nodeId: string;
    /** Workspace-relative, forward slashes. */
    graphPath: string;
}

export function keepScreen(runId: string, useId: string): Promise<KeepScreenAnswer> {
    return api().request<KeepScreenAnswer>('POST', '/api/screens/keep', { body: { runId, useId } });
}
