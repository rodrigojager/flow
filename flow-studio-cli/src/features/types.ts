import type http from 'node:http';
import type { FlowMessageBundles, FlowStudioBlockServices, FlowStudioDialogAnswer, FlowStudioGraph, FlowStudioRunEvent } from 'flow-studio-shared';
import type { FlowStudioCliOptions } from '../cli';
import type { FlowLaunchBuilder } from '../launch';
import type { FlowStudioRunManager } from '../run-manager';
import type { FlowStudioRunRecord } from '../run-store';

export interface FlowFeatureSecrets {
    get(name: string): Promise<string | undefined>;
    set(name: string, value: string): Promise<void>;
}

export interface FlowFeatureContext {
    workspaceRoot: string;
    options: FlowStudioCliOptions;
    secrets: FlowFeatureSecrets;
}

export interface FlowRouteContext {
    request: http.IncomingMessage;
    response: http.ServerResponse;
    parsed: URL;
    method: string;
    pathname: string;
    manager: FlowStudioRunManager;
    graphPath: string;
    launch: FlowLaunchBuilder;
    feature: FlowFeatureContext;
    sendJson(status: number, payload: unknown): void;
    body(): Promise<Record<string, unknown> | undefined>;
}

/** Runs after the token check and before the 404; resolves true when it answered the request. */
export type FlowRouteHandler = (ctx: FlowRouteContext) => Promise<boolean>;

/** How a waiting run can be answered: `resume` (set by `flow run`) resumes it with a dialog answer. */
export interface FlowRunWaitingMode {
    interactive: boolean;
    resume?(answer: FlowStudioDialogAnswer): Promise<FlowStudioRunRecord>;
}

export type FlowFeatureCommand =(remaining: string[], ctx: FlowFeatureContext) => Promise<void>;

/** One CLI feature: its messages, the services it gives to blocks, its commands, routes and hooks. */
export interface FlowFeature {
    id: string;
    /** Registered under the namespace `id` (keys are `<id>.<key>`). */
    messages?: FlowMessageBundles;
    services?(ctx: FlowFeatureContext): Partial<FlowStudioBlockServices>;
    commands?: Record<string, FlowFeatureCommand>;
    routes?: FlowRouteHandler[];
    resolveRunInput?(graph: FlowStudioGraph, input: Record<string, unknown> | undefined, mode: { interactive: boolean }, ctx: FlowFeatureContext): Promise<Record<string, unknown>>;
    onRunWaiting?(record: FlowStudioRunRecord, mode: FlowRunWaitingMode, ctx: FlowFeatureContext): Promise<'answered' | 'not-handled'>;
    onServerStart?(server: { manager: FlowStudioRunManager; launch: FlowLaunchBuilder }, ctx: FlowFeatureContext): Promise<void>;
    /** After a run's terminal record is saved; the events returned are appended to that run. */
    onRunFinished?(record: FlowStudioRunRecord, host: { manager: FlowStudioRunManager }, ctx: FlowFeatureContext): Promise<FlowStudioRunEvent[]>;
}
