import type { FlowStudioRunStatus } from 'flow-studio-shared';
import { api } from '../../app/session';

/** The answer of `POST /api/triggers/test`: the Test run the server started with a sample event of the kind. */
export interface TriggerTestAnswer {
    ok: true;
    runId: string;
    status: FlowStudioRunStatus;
}

export interface TriggerTestRequest {
    /** Workspace-relative graph path, or the graph id. */
    graph: string;
    /** The trigger id. */
    trigger: string;
    /** Replaces the kind's sample event. */
    event?: Record<string, unknown>;
}

/** The answer of `POST /api/schedule/settings`; `restartNeeded` when the running daemon still listens on the old port. */
export interface DaemonSettingsAnswer {
    ok: boolean;
    webhookPort?: number;
    restartNeeded?: boolean;
    error?: string;
}

/** Routes of the `triggers` feature of the CLI (`flow-studio-cli/src/features/triggers/`). */
export const triggersApi = {
    /** Starts a Test run of the trigger in the server process; a refused trigger answers 400 with the reason. */
    test: (body: TriggerTestRequest) => api().request<TriggerTestAnswer>('POST', '/api/triggers/test', { body }),
    /** Asks the daemon to read the workspaces again now; `running` is false when no daemon runs. */
    refresh: () => api().request<{ ok: boolean; running: boolean }>('POST', '/api/triggers/refresh'),
    /** Changes the webhook listener's port (`flow daemon settings --webhook-port`, in the `schedule` feature). */
    setWebhookPort: (webhookPort: number) => api().request<DaemonSettingsAnswer>('POST', '/api/schedule/settings', { body: { webhookPort } })
};
