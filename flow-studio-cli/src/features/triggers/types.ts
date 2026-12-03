import type { FlowStudioGraph, FlowStudioTrigger, FlowStudioTriggerKind, FlowStudioTriggerOf } from 'flow-studio-shared';
import type { FlowStudioFileRunStore, FlowStudioRunRecord } from '../../run-store';
import type { FlowScheduleClock } from '../schedule/daemon';
import type { FlowScheduleHistoryEntry, FlowTriggerState } from '../schedule/registry';
import type { FlowFeatureCommand, FlowFeatureSecrets } from '../types';

/** One event of a trigger source: the payload becomes `input.event` of the run. */
export interface FlowTriggerEvent {
    payload: Record<string, unknown>;
    /** One line for the Runs list and the history; never a secret. */
    summary: string;
    /** ISO; default: the host clock at fire. */
    at?: string;
}

// The payload of each kind; samples.ts returns one of each and every source produces exactly these shapes.
export interface FlowScheduleEventPayload { scheduledFor: string }
export interface FlowWebhookEventPayload {
    method: string;
    path: string;
    headers: Record<string, string>;
    query: Record<string, string | string[]>;
    body: unknown;
    bodyType: 'json' | 'form' | 'text' | 'empty';
    receivedAt: string;
}
export interface FlowFolderEventPayload { path: string; relativePath: string; name: string; size: number; modifiedAt: string }
export interface FlowRunEventPayload {
    runId: string;
    graphId: string;
    status: 'completed' | 'failed' | 'cancelled';
    error?: string;
    result: { finishedAt: string; durationMs: number; costUsd: number };
    state: Record<string, unknown>;
    chain: string[];
}
export interface FlowEmailEventPayload {
    messageId: string;
    from: string;
    to: string[];
    cc: string[];
    subject: string;
    date: string;
    text: string;
    attachments: Array<{ name: string; path: string; size: number; contentType: string }>;
}
export interface FlowGitEventPayload {
    repository: string;
    branch: string;
    oldHead: string;
    newHead: string;
    commits: Array<{ hash: string; author: string; date: string; subject: string }>;
}
export interface FlowLogonEventPayload { at: string; user: string }
export interface FlowTelegramEventPayload { command: string; text: string; from: { id: number; username?: string; name: string }; chatId: string; messageId: number }

/** One trigger of one graph of a registered workspace, as the daemon sees it on a tick. */
export interface FlowTriggerTarget<T extends FlowStudioTrigger = FlowStudioTrigger> {
    workspaceRoot: string;
    /** Workspace-relative, forward slashes. */
    graphPath: string;
    graph: FlowStudioGraph;
    trigger: T;
    /** `<graphPath>#<trigger id>`, the subject of log lines. */
    subject: string;
    /** Persisted in schedule-state.json. */
    state: FlowTriggerState;
}

/** What the daemon gives to its modules. */
export interface FlowTriggerHost {
    readonly clock: FlowScheduleClock;
    readonly startedAt: string;
    /** `flow daemon run --logon`. */
    readonly startedAtLogon: boolean;
    readonly secrets: FlowFeatureSecrets;
    paused(): boolean;
    /** Valid targets of the kind, enabled or not, as of the last tick. */
    targets<K extends FlowStudioTriggerKind>(kind: K): Array<FlowTriggerTarget<FlowStudioTriggerOf<K>>>;
    /** Applies pause and overlap, then starts the run; the returned entry (already in the history) says what happened. */
    fire(target: FlowTriggerTarget, event: FlowTriggerEvent, decision?: 'ran' | 'caught-up' | 'run-now'): Promise<FlowScheduleHistoryEntry>;
    /** Records a decision that started nothing: missed, refused, error, dropped. */
    record(target: FlowTriggerTarget, entry: Omit<FlowScheduleHistoryEntry, 'at'>): Promise<void>;
    runStore(workspaceRoot: string): FlowStudioFileRunStore;
    log(decision: string, subject: string, message: string): Promise<void>;
}

export interface FlowDaemonModuleStatus {
    state: 'off' | 'on' | 'error';
    detail?: string;
    [key: string]: unknown;
}

/** A part of the daemon: a trigger source or the tunnel. */
export interface FlowDaemonModule {
    /** Key under `modules` of the daemon status, and in POST /modules/<name>/<action>. */
    name: string;
    start?(host: FlowTriggerHost): Promise<void>;
    /** Inside the serial queue, after the workspaces were read. */
    tick?(host: FlowTriggerHost, now: Date): Promise<void>;
    stop?(): Promise<void>;
    status?(): FlowDaemonModuleStatus;
    control?: Record<string, (body: Record<string, unknown>, host: FlowTriggerHost) => Promise<Record<string, unknown>>>;
}

/** The source of one trigger kind. */
export interface FlowTriggerSource<K extends FlowStudioTriggerKind = FlowStudioTriggerKind> extends FlowDaemonModule {
    /** `name` equals `kind`. */
    kind: K;
    runEnded?(target: FlowTriggerTarget<FlowStudioTriggerOf<K>>, record: FlowStudioRunRecord, host: FlowTriggerHost): Promise<void>;
    /** Extra `flow triggers <action>` actions. */
    actions?: Record<string, FlowFeatureCommand>;
}
