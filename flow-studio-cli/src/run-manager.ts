import { randomBytes } from 'node:crypto';
import {
    locale,
    processLocale,
    runFlowStudioGraph,
    t,
    withLocale,
    type FlowStudioCheckpoint,
    type FlowStudioContext,
    type FlowStudioDialogAnswer,
    type FlowStudioEffectRecord,
    type FlowStudioGateResult,
    type FlowStudioGraph,
    type FlowStudioInteractionEnvelope,
    type FlowStudioRunEvent,
    type FlowStudioRunRequest,
    type FlowStudioRunResult,
    type FlowStudioToolDecision,
    FLOW_RUN_FORMAT
} from 'flow-studio-shared';
import {
    FlowStudioFileRunStore,
    type FlowStudioRunLease,
    type FlowStudioRunRecord,
    type FlowStudioRunTrigger
} from './run-store';
import './messages/runs';

const MAX_ACTIVE_RUNS = 64;

export interface FlowStudioRunLaunchOptions extends Omit<FlowStudioRunRequest, 'graph' | 'input' | 'runId' | 'resume' | 'onEvent' | 'onCheckpoint' | 'onEffect'> {
    graph: FlowStudioGraph;
    input?: FlowStudioContext;
    /** What started the run; stored on the record (manual when absent). */
    trigger?: FlowStudioRunTrigger;
    /**
     * Called once the terminal record is saved and before its lease is released; the events it returns are
     * appended to the record and saved. It never changes the run's status.
     */
    onFinished?(record: FlowStudioRunRecord, manager: FlowStudioRunManager): Promise<FlowStudioRunEvent[]>;
}

export class FlowStudioRunConflictError extends Error {}
export class FlowStudioRunRequestError extends Error {}

export class FlowStudioRunManager {
    private readonly active = new Map<string, AbortController>();
    private readonly completions = new Map<string, Promise<FlowStudioRunRecord>>();
    private readonly transitions = new Map<string, Promise<void>>();
    private pendingStarts = 0;

    constructor(readonly store: FlowStudioFileRunStore) {}

    async recoverInterruptedRuns(): Promise<number> {
        const records = await this.store.list(500);
        let recovered = 0;
        for (const record of records) {
            if (record.status !== 'running') continue;
            const lease = await this.store.claimRunLease(record.id);
            if (!lease) continue;
            try {
                const current = await this.store.get(record.id);
                if (!current || current.status !== 'running') continue;
                const now = new Date().toISOString();
                current.status = 'failed';
                current.error = t('runs.interrupted');
                current.updatedAt = now;
                current.events.push({
                    kind: 'run.failed',
                    runId: current.id,
                    message: current.error,
                    detail: { recoverable: current.checkpoints.length > 0, reason: 'process-restart' },
                    step: current.events.length,
                    at: now
                });
                await lease.assertOwned();
                await this.store.save(current);
                recovered += 1;
            } finally {
                await lease.release();
            }
        }
        return recovered;
    }

    async start(options: FlowStudioRunLaunchOptions, parentRunId?: string): Promise<FlowStudioRunRecord> {
        return this.startInternal(options, parentRunId);
    }

    private async startInternal(options: FlowStudioRunLaunchOptions, parentRunId?: string, resume?: FlowStudioRunRequest['resume'], effectLedger?: FlowStudioEffectRecord[]): Promise<FlowStudioRunRecord> {
        if (this.active.size + this.pendingStarts >= MAX_ACTIVE_RUNS) {
            throw new FlowStudioRunConflictError(t('runs.activeLimit', { max: String(MAX_ACTIVE_RUNS) }));
        }
        this.pendingStarts += 1;
        try {
            const runId = randomBytes(16).toString('hex');
            const now = new Date().toISOString();
            const record: FlowStudioRunRecord = {
                format: FLOW_RUN_FORMAT,
                id: runId,
                graph: clone(options.graph),
                input: clone(options.input || {}),
                status: 'running',
                createdAt: now,
                updatedAt: now,
                parentRunId,
                locale: locale(),
                ...(options.trigger ? { trigger: clone(options.trigger) } : {}),
                events: [],
                checkpoints: [],
                effects: clone(effectLedger || [])
            };
            assertTerminalReceiptCapacity(record, this.store.limits.recordBytes);
            const lease = await this.store.claimRunLease(runId);
            if (!lease) throw new FlowStudioRunConflictError(t('runs.leaseHeld', { id: runId }));
            let launched = false;
            try {
                await lease.assertOwned();
                await this.store.save(record);
                this.launch(record, options, resume, lease);
                launched = true;
                return clone(record);
            } finally {
                if (!launched) await lease.release();
            }
        } finally {
            this.pendingStarts -= 1;
        }
    }

    async runAndWait(options: FlowStudioRunLaunchOptions): Promise<FlowStudioRunRecord> {
        const record = await this.start(options);
        return this.wait(record.id);
    }

    async resume(runId: string, options: Omit<FlowStudioRunLaunchOptions, 'graph' | 'input'> & {
        checkpointId?: string;
        gate?: FlowStudioGateResult;
        /** Answer to the open dialog of a 'dialog' checkpoint. */
        answer?: FlowStudioDialogAnswer;
        resumeSignal?: Record<string, unknown>;
        fork?: boolean;
    }): Promise<FlowStudioRunRecord> {
        return this.withRunTransition(runId, async () => {
            const source = await this.require(runId);
            if (options.fork) {
                const sourceLease = await this.store.claimRunLease(runId);
                if (!sourceLease) throw new FlowStudioRunConflictError(t('runs.stillRunningReplay', { id: runId }));
                try {
                    const current = await this.require(runId);
                    if (current.status === 'running') {
                        throw new FlowStudioRunConflictError(t('runs.stillRunningReplay', { id: runId }));
                    }
                    const checkpoint = selectCheckpoint(current, options.checkpointId);
                    validateResumeRequest(current, checkpoint, options.gate);
                    await sourceLease.assertOwned();
                    return this.startInternal(
                        { ...options, graph: current.graph, input: current.input },
                        current.id,
                        { checkpoint, gate: options.gate, answer: options.answer, signal: options.resumeSignal, forkRun: true },
                        current.effects
                    );
                } finally {
                    await sourceLease.release();
                }
            }
            const checkpoint = selectAuthoritativeCheckpoint(source, options.checkpointId);
            validateResumeRequest(source, checkpoint, options.gate);
            const lease = await this.store.claimRunLease(runId);
            if (!lease) throw new FlowStudioRunConflictError(t('runs.leaseHeld', { id: runId }));
            let launched = false;
            try {
                const current = await this.require(runId);
                if (current.status === 'running') throw new FlowStudioRunConflictError(t('runs.stillRunning', { id: runId }));
                if (current.status === 'completed') throw new FlowStudioRunConflictError(t('runs.alreadyCompleted', { id: runId }));
                const currentCheckpoint = selectAuthoritativeCheckpoint(current, options.checkpointId);
                validateResumeRequest(current, currentCheckpoint, options.gate);
                const record: FlowStudioRunRecord = { ...current, status: 'running', updatedAt: new Date().toISOString(), error: undefined };
                assertTerminalReceiptCapacity(record, this.store.limits.recordBytes);
                await lease.assertOwned();
                await this.store.save(record);
                this.launch(record, { ...options, graph: current.graph, input: current.input }, { checkpoint: currentCheckpoint, gate: options.gate, answer: options.answer, signal: options.resumeSignal }, lease);
                launched = true;
                return clone(record);
            } finally {
                if (!launched) await lease.release();
            }
        });
    }

    async replay(runId: string, checkpointId?: string, options?: Omit<FlowStudioRunLaunchOptions, 'graph' | 'input'>): Promise<FlowStudioRunRecord> {
        return this.resume(runId, { ...(options || {}), checkpointId, fork: true });
    }

    async wait(runId: string): Promise<FlowStudioRunRecord> {
        const completion = this.completions.get(runId);
        return completion ? completion : this.require(runId);
    }

    async status(runId: string): Promise<FlowStudioRunRecord> {
        return this.require(runId);
    }

    async list(limit?: number): Promise<FlowStudioRunRecord[]> {
        return this.store.list(limit);
    }

    cancel(runId: string): boolean {
        const controller = this.active.get(runId);
        if (!controller) return false;
        controller.abort();
        return true;
    }

    private async withRunTransition<T>(runId: string, operation: () => Promise<T>): Promise<T> {
        const predecessor = this.transitions.get(runId) || Promise.resolve();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const tail = predecessor.then(() => held);
        this.transitions.set(runId, tail);
        await predecessor;
        try {
            return await operation();
        } finally {
            release();
            if (this.transitions.get(runId) === tail) this.transitions.delete(runId);
        }
    }

    private launch(record: FlowStudioRunRecord, options: FlowStudioRunLaunchOptions, resume: FlowStudioRunRequest['resume'], lease: FlowStudioRunLease): void {
        const controller = new AbortController();
        this.active.set(record.id, controller);
        // The whole execution, including a resume, produces its texts in the language the run started with.
        const completion = withLocale(record.locale ?? processLocale(), () => (async (): Promise<FlowStudioRunRecord> => {
            let current = clone(record);
            let persistence = Promise.resolve();
            let persistenceFailure: unknown;
            const persist = async (): Promise<void> => {
                const snapshot = clone(current);
                const attempt = persistence.catch(() => undefined).then(async () => {
                    await lease.assertOwned();
                    await this.store.save(snapshot);
                });
                persistence = attempt.catch(() => undefined);
                try {
                    await attempt;
                } catch (error) {
                    persistenceFailure ??= error;
                    throw error;
                }
            };
            const onLeaseLost = (): void => controller.abort(lease.signal.reason);
            lease.signal.addEventListener('abort', onLeaseLost, { once: true });
            const { trigger: _trigger, onFinished, ...runOptions } = options;
            try {
                const result = await runFlowStudioGraph({
                    ...runOptions,
                    graph: clone(record.graph),
                    input: clone(record.input),
                    runId: record.id,
                    resume,
                    // A replay starts from an older state checkpoint, but it must keep the
                    // complete source-run effect ledger. Otherwise an external effect that
                    // happened after that checkpoint could be executed a second time.
                    effects: current.effects,
                    signal: controller.signal,
                    onEvent: event => {
                        current.events.push(event);
                    },
                    onEffect: async effect => {
                        const index = current.effects.findIndex(item => item.id === effect.id);
                        if (index >= 0) current.effects[index] = effect;
                        else current.effects.push(effect);
                        current.updatedAt = new Date().toISOString();
                        await persist();
                    },
                    onCheckpoint: async checkpoint => {
                        current.checkpoints.push(checkpoint);
                        current.effects = clone(checkpoint.effects);
                        current.updatedAt = new Date().toISOString();
                        await persist();
                    }
                });
                current = mergeResult(current, result);
            } catch (error) {
                current.status = lease.signal.aborted ? 'failed' : controller.signal.aborted ? 'cancelled' : 'failed';
                current.error = error instanceof Error ? error.message : String(error);
                current.updatedAt = new Date().toISOString();
            } finally {
                for (const service of Object.values(runOptions.services || {})) await (service as { endRun?(): Promise<void> }).endRun?.().catch(() => undefined);
                if (persistenceFailure) {
                    const message = persistenceFailure instanceof Error ? persistenceFailure.message : String(persistenceFailure);
                    current.status = 'failed';
                    current.error = t('runs.persistFailed', { message });
                    current.updatedAt = new Date().toISOString();
                    appendFailureEvent(current, current.error, 'persistence-failure');
                }
                try {
                    await persist();
                    if (onFinished) await this.appendFinishedEvents(current, onFinished, persist);
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    current.status = 'failed';
                    current.error = t('runs.persistFailed', { message });
                    current.updatedAt = new Date().toISOString();
                    appendFailureEvent(current, current.error, 'persistence-failure');
                    if (!lease.signal.aborted) {
                        try {
                            await lease.assertOwned();
                            const receipt = terminalPersistenceReceipt(current, current.error, this.store.limits.recordBytes);
                            await this.store.save(receipt);
                            current = receipt;
                        } catch (finalError) {
                            current.error = t('runs.terminalReceiptFailed', { error: current.error, message: finalError instanceof Error ? finalError.message : String(finalError) });
                        }
                    }
                } finally {
                    lease.signal.removeEventListener('abort', onLeaseLost);
                    this.active.delete(record.id);
                    this.completions.delete(record.id);
                    await lease.release().catch(() => undefined);
                }
            }
            return clone(current);
        })());
        this.completions.set(record.id, completion);
    }

    /** Runs the launch's `onFinished` on a saved terminal record; its failures are never the run's. */
    private async appendFinishedEvents(current: FlowStudioRunRecord, onFinished: NonNullable<FlowStudioRunLaunchOptions['onFinished']>, persist: () => Promise<void>): Promise<void> {
        let events: FlowStudioRunEvent[];
        try {
            events = await onFinished(clone(current), this);
        } catch {
            return;
        }
        if (!events.length) return;
        current.events.push(...events);
        current.updatedAt = new Date().toISOString();
        await persist().catch(() => undefined);
    }

    private async require(runId: string): Promise<FlowStudioRunRecord> {
        const record = await this.store.get(runId);
        if (!record) throw new Error(t('runs.notFound', { id: runId }));
        return record;
    }
}

function selectCheckpoint(record: FlowStudioRunRecord, checkpointId?: string): FlowStudioCheckpoint {
    const replayable = [...record.checkpoints].reverse().filter(item => item.metadata?.replayable !== false);
    const checkpoint = checkpointId
        ? record.checkpoints.find(item => item.id === checkpointId)
        : replayable.find(item => item.reason === 'gate' || item.reason === 'wait' || item.reason === 'dialog' || item.reason === 'failure') || replayable[0];
    if (!checkpoint) {
        if (checkpointId) throw new Error(t('runs.checkpointNotFound', { checkpoint: checkpointId, id: record.id }));
        const blocked = [...record.checkpoints].reverse().find(item => item.metadata?.replayable === false);
        if (blocked) {
            throw new Error(typeof blocked.metadata?.replayBlockedReason === 'string'
                ? blocked.metadata.replayBlockedReason
                : t('runs.onlyNonReplayable', { id: record.id }));
        }
        throw new Error(t('runs.noCheckpoint', { id: record.id }));
    }
    if (checkpoint.metadata?.replayable === false) {
        throw new Error(typeof checkpoint.metadata.replayBlockedReason === 'string'
            ? checkpoint.metadata.replayBlockedReason
            : t('runs.internalCheckpoint'));
    }
    return clone(checkpoint);
}

function selectAuthoritativeCheckpoint(record: FlowStudioRunRecord, checkpointId?: string): FlowStudioCheckpoint {
    if (record.status === 'running') throw new FlowStudioRunConflictError(t('runs.stillRunning', { id: record.id }));
    if (record.status !== 'waiting') {
        throw new FlowStudioRunRequestError(t('runs.noActiveWait', { id: record.id, status: record.status }));
    }
    const waitingCheckpointId = record.result?.waiting?.checkpointId;
    if (!waitingCheckpointId) {
        throw new FlowStudioRunRequestError(t('runs.waitingWithoutCheckpoint', { id: record.id }));
    }
    const authoritative = record.checkpoints.find(item => item.id === waitingCheckpointId);
    if (!authoritative) {
        throw new FlowStudioRunRequestError(t('runs.authoritativeNotFound', { checkpoint: waitingCheckpointId, id: record.id }));
    }
    if (checkpointId && checkpointId !== authoritative.id) {
        throw new FlowStudioRunRequestError(t('runs.notAuthoritative', { checkpoint: checkpointId, id: record.id }));
    }
    if (authoritative.metadata?.replayable === false) return selectCheckpoint(record, authoritative.id);
    return clone(authoritative);
}

function validateResumeRequest(record: FlowStudioRunRecord, checkpoint: FlowStudioCheckpoint, gate: FlowStudioGateResult | undefined): void {
    if (!gate) return;
    if (checkpoint.reason !== 'gate') {
        throw new FlowStudioRunRequestError(t('runs.notGateCheckpoint', { checkpoint: checkpoint.id }));
    }
    const interaction = resumeInteraction(record, checkpoint);
    if (interaction && !['gate', 'permission'].includes(interaction.type)) {
        throw new FlowStudioRunRequestError(t('runs.invalidGateInteraction', { checkpoint: checkpoint.id }));
    }
    const node = interaction ? undefined : record.graph.nodes.find(item => item.id === checkpoint.nodeId);
    if (!interaction && !node) throw new FlowStudioRunRequestError(t('runs.gateNodeNotFound', { checkpoint: checkpoint.id }));
    const gateId = interaction?.nodeId || node!.id;
    if (!gate.decisionId?.trim()) throw new FlowStudioRunRequestError(t('runs.decisionIdRequired', { gate: gateId }));
    if (gate.action !== undefined && !['continue', 'wait', 'fail'].includes(gate.action)) {
        throw new FlowStudioRunRequestError(t('runs.invalidAction', { action: gate.action, gate: gateId }));
    }
    const decisions: FlowStudioToolDecision[] = interaction?.decisions?.length ? interaction.decisions : node?.gateDecisions?.length ? node.gateDecisions : [
        { id: 'continue', label: t('runs.decision.continue'), decision: 'continue' as const, toNodeId: node?.next },
        { id: 'wait', label: t('runs.decision.wait'), decision: 'wait' as const },
        { id: 'fail', label: t('runs.decision.fail'), decision: 'fail' as const }
    ];
    const decision = decisions.find(item => item.id === gate.decisionId);
    if (!decision) throw new FlowStudioRunRequestError(t('runs.decisionNotFound', { decision: gate.decisionId, gate: gateId }));
    const requireEvidence = interaction?.requireEvidence === true || node?.gate?.requireEvidence === true;
    if (requireEvidence && decision.decision === 'continue' && !gate.evidence?.length) {
        throw new FlowStudioRunRequestError(t('runs.evidenceRequired', { gate: gateId, decision: decision.id }));
    }
    if (gate.toNodeId !== undefined && gate.toNodeId !== decision.toNodeId) {
        throw new FlowStudioRunRequestError(t('runs.targetNotInDecision', { target: gate.toNodeId, decision: decision.id, gate: gateId }));
    }
}

function resumeInteraction(record: FlowStudioRunRecord, checkpoint: FlowStudioCheckpoint): FlowStudioInteractionEnvelope | undefined {
    const checkpointInteraction = parseInteraction(checkpoint.metadata?.interaction);
    if (checkpointInteraction) return checkpointInteraction;
    const waiting = record.result?.waiting;
    return waiting?.checkpointId === checkpoint.id ? parseInteraction(waiting.detail?.interaction) : undefined;
}

function parseInteraction(value: unknown): FlowStudioInteractionEnvelope | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const candidate = value as Partial<FlowStudioInteractionEnvelope>;
    return ['gate', 'permission', 'wait'].includes(String(candidate.type))
        && typeof candidate.graphId === 'string'
        && typeof candidate.nodeId === 'string'
        ? clone(candidate as FlowStudioInteractionEnvelope)
        : undefined;
}

function appendFailureEvent(record: FlowStudioRunRecord, message: string, reason: string): void {
    record.events.push({
        kind: 'run.failed',
        runId: record.id,
        message,
        detail: { recoverable: record.checkpoints.length > 0, reason },
        step: record.events.length,
        at: new Date().toISOString()
    });
}

function terminalPersistenceReceipt(record: FlowStudioRunRecord, error: string, recordBytes: number): FlowStudioRunRecord {
    const failureEvent = record.events.slice().reverse().find(event => event.kind === 'run.failed');
    const terminalEvent = failureEvent ? compactEvent(failureEvent) : {
        kind: 'run.failed' as const,
        runId: record.id,
        message: truncate(error, 2_048),
        detail: { recoverable: false, reason: 'persistence-failure' },
        step: record.events.length,
        at: record.updatedAt
    };
    const receipt: FlowStudioRunRecord = {
        format: record.format,
        id: record.id,
        graph: clone(record.graph),
        input: clone(record.input),
        status: 'failed',
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        parentRunId: record.parentRunId,
        events: [terminalEvent],
        checkpoints: record.checkpoints.slice(-2).map(compactCheckpoint),
        effects: record.effects.map(compactEffect),
        error: truncate(error, 4_096)
    };
    if (serializedBytes(receipt) <= recordBytes) return receipt;
    // Checkpoint contexts are the likeliest remaining source of growth. The
    // compact form is useful for diagnostics but is deliberately expendable in
    // a terminal receipt whose primary job is to replace a stale `running`
    // record and preserve the effect ledger.
    receipt.checkpoints = [];
    if (serializedBytes(receipt) <= recordBytes) return receipt;
    throw new Error(t('runs.noReceiptSpace', { id: record.id, limit: String(recordBytes) }));
}

function assertTerminalReceiptCapacity(record: FlowStudioRunRecord, recordBytes: number): void {
    try {
        terminalPersistenceReceipt(record, `Reserva para falha persistente: ${'x'.repeat(4_096)}`, recordBytes);
    } catch (error) {
        throw new FlowStudioRunRequestError(error instanceof Error ? error.message : String(error));
    }
}

function compactEvent(event: FlowStudioRunRecord['events'][number]): FlowStudioRunRecord['events'][number] {
    return {
        kind: event.kind,
        runId: event.runId,
        nodeId: event.nodeId,
        edgeId: event.edgeId,
        message: truncate(event.message, 2_048),
        detail: event.kind === 'run.failed' ? { recoverable: false, reason: 'persistence-failure' } : undefined,
        step: event.step,
        at: event.at
    };
}

function compactCheckpoint(checkpoint: FlowStudioCheckpoint): FlowStudioCheckpoint {
    return {
        id: checkpoint.id,
        runId: checkpoint.runId,
        graphId: checkpoint.graphId,
        graphFormat: checkpoint.graphFormat,
        graphDigest: checkpoint.graphDigest,
        nodeId: checkpoint.nodeId,
        nextNodeId: checkpoint.nextNodeId,
        reason: checkpoint.reason,
        context: { receiptNotice: t('runs.contextOmitted') },
        visited: checkpoint.visited.slice(-256),
        effects: checkpoint.effects.map(compactEffect),
        artifacts: [],
        usage: clone(checkpoint.usage),
        createdAt: checkpoint.createdAt,
        wait: checkpoint.wait ? clone(checkpoint.wait) : undefined,
        metadata: {
            replayable: false,
            replayBlockedReason: t('runs.contextTruncated')
        }
    };
}

function compactEffect(effect: FlowStudioEffectRecord): FlowStudioEffectRecord {
    return {
        id: effect.id,
        idempotencyKey: effect.idempotencyKey,
        runId: effect.runId,
        nodeId: effect.nodeId,
        toolId: effect.toolId,
        kind: effect.kind,
        status: effect.status,
        startedAt: effect.startedAt,
        finishedAt: effect.finishedAt,
        inputDigest: effect.inputDigest,
        error: effect.error ? truncate(effect.error, 2_048) : undefined
    };
}

function serializedBytes(record: FlowStudioRunRecord): number {
    return Buffer.byteLength(`${JSON.stringify(record, null, 2)}\n`);
}

function truncate(value: string, maxLength: number): string {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;
}

function mergeResult(record: FlowStudioRunRecord, result: FlowStudioRunResult): FlowStudioRunRecord {
    const eventKeys = new Set(record.events.map(event => `${event.runId}:${event.at}:${event.step}:${event.kind}`));
    for (const event of result.events) {
        const key = `${event.runId}:${event.at}:${event.step}:${event.kind}`;
        if (!eventKeys.has(key)) record.events.push(event);
    }
    const checkpointIds = new Set(record.checkpoints.map(item => item.id));
    for (const checkpoint of result.checkpoints) if (!checkpointIds.has(checkpoint.id)) record.checkpoints.push(checkpoint);
    return {
        ...record,
        status: result.status,
        updatedAt: new Date().toISOString(),
        effects: clone(result.effects),
        result: clone(result),
        error: result.error
    };
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}
