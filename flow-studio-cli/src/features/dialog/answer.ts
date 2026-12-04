import {
    isRecord, t, validateDialogAnswer,
    type FlowDialogFieldError, type FlowDialogViewer, type FlowStudioDialogAnswer, type FlowStudioDialogConfig, type FlowStudioDialogSource
} from 'flow-studio-shared';
import type { FlowLaunchBuilder } from '../../launch';
import type { FlowStudioRunManager } from '../../run-manager';
import type { FlowStudioRunRecord } from '../../run-store';

/** `by` for every answer given on this machine (app, Studio, terminal). */
export const LOCAL_USER = 'local user';

export interface FlowDialogServer {
    manager: FlowStudioRunManager;
    launch: FlowLaunchBuilder;
}

/**
 * The dialog a waiting run shows: `dialog` is resolved (placeholders filled); `config` is what answers are validated
 * against: the graph's own for a Dialog node, the wait's resolved dialog for a dialog of another source.
 */
export interface FlowOpenDialog {
    runId: string;
    nodeId: string;
    checkpointId: string;
    graphId: string;
    dialog: FlowStudioDialogConfig;
    config: FlowStudioDialogConfig;
    show: FlowDialogViewer[];
    /** Who opened it: a Dialog node (also when the wait names no source), a tool call or a block. */
    source: FlowStudioDialogSource;
    openedAt?: string;
    dueAt?: string;
}

const isDialogConfig = (value: unknown): value is FlowStudioDialogConfig => isRecord(value) && isRecord(value.surface) && Array.isArray(value.actions);

/** The open dialog of a run that waits on a dialog (a Dialog node, a tool call or a block); undefined otherwise. */
export function openDialogOf(record: FlowStudioRunRecord): FlowOpenDialog | undefined {
    const waiting = record.result?.waiting;
    if (record.status !== 'waiting' || waiting?.kind !== 'dialog') return undefined;
    const detail = waiting.detail || {};
    const source: FlowStudioDialogSource = isRecord(detail.source) && typeof detail.source.kind === 'string'
        ? detail.source as unknown as FlowStudioDialogSource
        : { kind: 'node' };
    const config = source.kind === 'node'
        ? record.graph.nodes.find(node => node.id === waiting.nodeId)?.dialog
        : isDialogConfig(detail.dialog) ? detail.dialog : undefined;
    if (!config) return undefined;
    return {
        runId: record.id,
        nodeId: waiting.nodeId,
        checkpointId: waiting.checkpointId,
        graphId: record.graph.id,
        dialog: isDialogConfig(detail.dialog) ? detail.dialog : config,
        config,
        source,
        show: Array.isArray(detail.show) ? detail.show as FlowDialogViewer[] : [],
        ...(typeof detail.openedAt === 'string' ? { openedAt: detail.openedAt } : {}),
        ...(typeof detail.dueAt === 'string' ? { dueAt: detail.dueAt } : {})
    };
}

/** The latest recorded answer of a run (optionally of one node), read from its `dialog.answered` events. */
export function lastDialogAnswer(record: FlowStudioRunRecord, nodeId?: string): FlowStudioDialogAnswer | undefined {
    const event = [...record.events].reverse().find(item => item.kind === 'dialog.answered' && (!nodeId || item.nodeId === nodeId));
    return event?.detail as FlowStudioDialogAnswer | undefined;
}

export type FlowDialogSubmitResult =
    | { status: 'accepted'; run: FlowStudioRunRecord; answer: FlowStudioDialogAnswer }
    | { status: 'invalid'; errors: FlowDialogFieldError[] }
    | { status: 'conflict'; message: string; answered?: Pick<FlowStudioDialogAnswer, 'by' | 'at' | 'channel' | 'action'> };

export interface FlowDialogSubmission {
    action: string;
    data?: Record<string, unknown>;
    channel: FlowStudioDialogAnswer['channel'];
    by: string;
    /** When set, the answer is for this node only (a channel that showed an older dialog gets a conflict). */
    nodeId?: string;
}

function conflict(record: FlowStudioRunRecord | undefined, claimed?: FlowStudioDialogAnswer): FlowDialogSubmitResult {
    const answered = claimed || (record ? lastDialogAnswer(record) : undefined);
    if (answered) {
        return {
            status: 'conflict',
            message: t('dialog.alreadyAnswered', { by: answered.by, at: answered.at, channel: answered.channel }),
            answered: { by: answered.by, at: answered.at, channel: answered.channel, action: answered.action }
        };
    }
    return { status: 'conflict', message: t('dialog.notWaiting', { id: record?.id || '', status: record?.status || 'unknown' }) };
}

/**
 * Takes answers for waiting dialogs, first answer wins. Inside one process the first valid answer claims the
 * dialog's checkpoint at once; across processes the run manager's lease decides (a run that is no longer waiting
 * answers 409 with who answered, when and through which channel).
 */
export class FlowDialogAnswerDesk {
    private readonly claims = new Map<string, FlowStudioDialogAnswer>();
    /** The last answer this process resumed each run with, reported before the run record shows it. */
    private readonly lastAccepted = new Map<string, FlowStudioDialogAnswer>();

    async submit(server: FlowDialogServer, runId: string, submission: FlowDialogSubmission): Promise<FlowDialogSubmitResult> {
        const record = await server.manager.status(runId);
        const open = openDialogOf(record);
        if (!open || (submission.nodeId && submission.nodeId !== open.nodeId)) {
            const persisted = lastDialogAnswer(record);
            const claimed = this.lastAccepted.get(runId);
            return conflict(record, claimed && (!persisted || claimed.at > persisted.at) ? claimed : persisted);
        }
        const key = `${runId}:${open.checkpointId}`;
        const claimed = this.claims.get(key);
        if (claimed) return conflict(record, claimed);
        const validation = validateDialogAnswer(open.config, { action: submission.action, data: submission.data ?? {} });
        if (!validation.valid) return { status: 'invalid', errors: validation.errors };
        const answer: FlowStudioDialogAnswer = {
            action: submission.action, data: validation.data, channel: submission.channel, by: submission.by, at: new Date().toISOString(),
            ...(validation.typed ? { typed: validation.typed } : {})
        };
        this.claims.set(key, answer);
        if (this.claims.size > 1000) this.claims.delete(this.claims.keys().next().value as string);
        try {
            const launch = await server.launch.build(record.graph, { input: record.input });
            const run = await server.manager.resume(runId, { ...launch, checkpointId: open.checkpointId, answer });
            this.lastAccepted.delete(runId);
            this.lastAccepted.set(runId, answer);
            if (this.lastAccepted.size > 1000) this.lastAccepted.delete(this.lastAccepted.keys().next().value as string);
            return { status: 'accepted', run, answer };
        } catch (error) {
            this.claims.delete(key);
            const current = await server.manager.status(runId).catch(() => undefined);
            const stillOpen = current ? openDialogOf(current) : undefined;
            if (!stillOpen || stillOpen.checkpointId !== open.checkpointId) return conflict(current);
            throw error;
        }
    }

    /** Resumes a due dialog without an answer, so the engine applies its `onTimeout` action. */
    async expire(server: FlowDialogServer, runId: string, checkpointId: string): Promise<'expired' | 'not-due' | 'gone'> {
        const record = await server.manager.status(runId).catch(() => undefined);
        const open = record ? openDialogOf(record) : undefined;
        if (!record || !open || open.checkpointId !== checkpointId) return record?.status === 'running' ? 'not-due' : 'gone';
        if (open.dueAt && Date.parse(open.dueAt) > Date.now()) return 'not-due';
        const key = `${runId}:${checkpointId}`;
        if (this.claims.has(key)) return 'gone';
        try {
            const launch = await server.launch.build(record.graph, { input: record.input });
            await server.manager.resume(runId, { ...launch, checkpointId });
            return 'expired';
        } catch {
            return 'gone';
        }
    }
}
