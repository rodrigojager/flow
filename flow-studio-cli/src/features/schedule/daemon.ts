import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import {
    isRecord,
    isTriggerKind,
    t,
    validateFlowStudioGraph,
    type FlowStudioGraph,
    type FlowStudioTriggerKind,
    type FlowStudioTriggerOf
} from 'flow-studio-shared';
import type { FlowStudioCliOptions } from '../../cli';
import { createLaunchBuilder, type FlowLaunchBuilder } from '../../launch';
import { FlowStudioRunManager } from '../../run-manager';
import { FlowStudioFileRunStore, type FlowStudioRunRecord } from '../../run-store';
import { vaultSecrets } from '../../secrets';
import { startDialogChannels, stopDialogChannels } from '../dialog/index';
import { findGraphFiles } from '../input/graphs';
import { FlowChannelNotifyService, readChannelSettings } from '../notify/index';
import { DAEMON_MODULES, sourceOf } from '../triggers/sources/index';
import { scheduleEvent } from '../triggers/sources/schedule';
import { startTriggeredRun } from '../triggers/start';
import type { FlowDaemonModuleStatus, FlowTriggerEvent, FlowTriggerHost, FlowTriggerTarget } from '../triggers/types';
import { FlowDaemonControlError, removeControlInfo, startControlServer, writeControlInfo } from './control';
import {
    appendLog,
    listTriggers,
    lockFile,
    pushHistory,
    QUEUE_LIMIT,
    readRegistry,
    readState,
    relativeGraphPath,
    triggerKey,
    workspaceKey,
    writeState,
    type FlowScheduleHistoryEntry,
    type FlowScheduleState
} from './registry';

/** One tick every 30 seconds (decided in the plan). */
export const TICK_MS = 30_000;
/** The wall clock is checked this often, so a resume from sleep ticks at once instead of after a full timer. */
const WAKE_POLL_MS = 5_000;
const TEST_CLOCK_POLL_MS = 50;

/** Where the daemon reads the time: the system clock, or a test clock file (`--clock`, only with `FLOW_TEST_HOOKS=1`). */
export interface FlowScheduleClock {
    readonly kind: 'system' | 'test';
    now(): Date;
}

export const systemClock: FlowScheduleClock = { kind: 'system', now: () => new Date() };

/** A clock read from a file holding one ISO time; the daemon ticks each time the file changes. */
export function fileClock(file: string): FlowScheduleClock {
    let last = new Date(0);
    return {
        kind: 'test',
        now() {
            try {
                const value = new Date(readFileSync(file, 'utf8').trim());
                if (!Number.isNaN(value.getTime())) last = value;
            } catch { /* keep the last readable time */ }
            return new Date(last.getTime());
        }
    };
}

const isActive = (record: FlowStudioRunRecord | undefined): boolean => record?.status === 'running' || record?.status === 'waiting';
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

async function readLockPid(file: string): Promise<number | undefined> {
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as { pid?: unknown };
            if (typeof parsed.pid === 'number') return parsed.pid;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        }
        // Another daemon may be writing its lock right now.
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return undefined;
}

/** The single-instance lock: `daemon.lock` with the owner's PID; a lock whose process is gone is replaced. */
export async function acquireDaemonLock(): Promise<{ release(): Promise<void> } | { heldBy: number }> {
    const file = lockFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            const handle = await fs.open(file, 'wx', 0o600);
            try {
                await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), 'utf8');
            } finally {
                await handle.close();
            }
            return {
                async release() {
                    if (await readLockPid(file) === process.pid) await fs.rm(file, { force: true });
                }
            };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            const pid = await readLockPid(file);
            if (pid !== undefined && pid !== process.pid && processAlive(pid)) return { heldBy: pid };
            await fs.rm(file, { force: true });
        }
    }
    throw new Error(t('schedule.lockFailed', { file }));
}

interface FlowCachedGraph {
    mtimeMs: number;
    graph?: FlowStudioGraph;
    /** Why the graph does not validate; its triggers stay disabled until it does. */
    invalid?: string;
}

interface FlowWorkspaceRuntime {
    root: string;
    store: FlowStudioFileRunStore;
    manager: FlowStudioRunManager;
    launches: Map<string, FlowLaunchBuilder>;
    graphs: Map<string, FlowCachedGraph>;
}

/** A target as the daemon keeps it: the public target plus where it lives and whether its graph validates. */
interface FlowDaemonTarget extends FlowTriggerTarget {
    runtime: FlowWorkspaceRuntime;
    file: string;
    key: string;
    /** Why the graph does not validate. */
    invalid?: string;
}

/**
 * The per-user trigger daemon: on each tick it reads the registered workspaces, refreshes every trigger (its active
 * run, notifications, the next queued event), then lets every module (one source per trigger kind, the tunnel) do its
 * work. Every start goes through `fire`, which applies pause and overlap, and `startTriggeredRun`.
 */
export class FlowScheduleDaemon implements FlowTriggerHost {
    private state: FlowScheduleState = { paused: false, triggers: {} };
    private readonly runtimes = new Map<string, FlowWorkspaceRuntime>();
    private readonly notifiedWaiting = new Set<string>();
    private readonly watched = new Set<string>();
    private readonly inQueue = new AsyncLocalStorage<boolean>();
    private queue: Promise<unknown> = Promise.resolve();
    private current: FlowDaemonTarget[] = [];
    private lastTickAt?: Date;
    private stopped = false;
    private wake?: () => void;
    readonly startedAt = new Date().toISOString();
    readonly startedAtLogon: boolean;
    readonly secrets = vaultSecrets;

    constructor(private readonly options: FlowStudioCliOptions, readonly clock: FlowScheduleClock = systemClock, private readonly tickMs = TICK_MS) {
        this.startedAtLogon = options.logon === true;
    }

    async load(): Promise<void> {
        this.state = await readState();
    }

    /** Runs operations one at a time: ticks, control requests and fires never interleave; a nested call runs directly. */
    private serial<T>(operation: () => Promise<T>): Promise<T> {
        if (this.inQueue.getStore()) return operation();
        const run = (): Promise<T> => this.inQueue.run(true, operation);
        const next = this.queue.then(run, run);
        this.queue = next.catch(() => undefined);
        return next;
    }

    async log(decision: string, subject: string, message: string): Promise<void> {
        await appendLog(`${this.clock.now().toISOString()} ${decision} ${subject} ${message}`).catch(() => undefined);
    }

    paused(): boolean {
        return this.state.paused;
    }

    targets<K extends FlowStudioTriggerKind>(kind: K): Array<FlowTriggerTarget<FlowStudioTriggerOf<K>>> {
        return this.current.filter(target => !target.invalid && target.trigger.kind === kind) as unknown as Array<FlowTriggerTarget<FlowStudioTriggerOf<K>>>;
    }

    runStore(workspaceRoot: string): FlowStudioFileRunStore {
        const runtime = this.runtimes.get(workspaceKey(workspaceRoot));
        return runtime ? runtime.store : new FlowStudioFileRunStore(path.join(path.resolve(workspaceRoot), '.flow-studio', 'runs'));
    }

    async record(target: FlowTriggerTarget, entry: Omit<FlowScheduleHistoryEntry, 'at'>): Promise<void> {
        pushHistory(target.state, { at: this.clock.now().toISOString(), ...entry });
    }

    tick(): Promise<void> {
        return this.serial(() => this.tickOnce(this.clock.now()));
    }

    /** Ticks every `tickMs`, at once after a jump of the wall clock, and on every change of a test clock. */
    async loop(): Promise<void> {
        let seen: number | undefined;
        while (!this.stopped) {
            const now = this.clock.now();
            if (this.clock.kind === 'test') {
                if (seen !== now.getTime()) {
                    seen = now.getTime();
                    await this.tick();
                }
            } else if (!this.lastTickAt || now.getTime() - this.lastTickAt.getTime() >= this.tickMs || now.getTime() < this.lastTickAt.getTime()) {
                await this.tick();
            }
            await new Promise<void>(resolve => {
                const timer = setTimeout(resolve, this.clock.kind === 'test' ? TEST_CLOCK_POLL_MS : WAKE_POLL_MS);
                this.wake = () => {
                    clearTimeout(timer);
                    resolve();
                };
            });
        }
    }

    stop(): void {
        this.stopped = true;
        this.wake?.();
    }

    private async tickOnce(now: Date): Promise<void> {
        if (this.lastTickAt && now.getTime() - this.lastTickAt.getTime() > 2 * this.tickMs) {
            await this.log('resumed', '-', t('schedule.logResumed', { from: this.lastTickAt.toISOString(), to: now.toISOString() }));
        }
        const registry = await readRegistry();
        const targets: FlowDaemonTarget[] = [];
        for (const workspace of registry.workspaces) {
            if (!existsSync(workspace)) continue;
            const runtime = await this.runtimeFor(workspace);
            for (const target of await this.collectTargets(runtime)) {
                targets.push(target);
                try {
                    await this.refresh(target, now);
                } catch (error) {
                    pushHistory(target.state, { at: now.toISOString(), decision: 'failed', reason: errorText(error) });
                    await this.log('failed', target.subject, errorText(error));
                }
            }
        }
        this.current = targets;
        for (const module of DAEMON_MODULES) {
            if (!module.tick) continue;
            try {
                await module.tick(this, now);
            } catch (error) {
                await this.log('failed', module.name, errorText(error));
            }
        }
        this.lastTickAt = now;
        await writeState(this.state);
    }

    private async runtimeFor(workspace: string): Promise<FlowWorkspaceRuntime> {
        const key = workspaceKey(workspace);
        let runtime = this.runtimes.get(key);
        if (!runtime) {
            const root = path.resolve(workspace);
            const store = new FlowStudioFileRunStore(path.join(root, '.flow-studio', 'runs'));
            await store.initialize();
            runtime = { root, store, manager: new FlowStudioRunManager(store), launches: new Map(), graphs: new Map() };
            this.runtimes.set(key, runtime);
            await this.attachDialogChannels(runtime);
        }
        return runtime;
    }

    /**
     * The daemon answers the dialogs of its runs (Telegram polling, timeouts, restore after a restart). A run is
     * resumed simulated when every trigger of its graph is simulated, as it was started.
     */
    private async attachDialogChannels(runtime: FlowWorkspaceRuntime): Promise<void> {
        const graphPath = path.join(runtime.root, 'flow.graph.json');
        const real = createLaunchBuilder({ workspaceRoot: runtime.root, graphPath, options: this.options });
        const simulated = createLaunchBuilder({ workspaceRoot: runtime.root, graphPath, options: { ...this.options, simulate: true } });
        const launch: FlowLaunchBuilder = {
            ...real,
            build: (graph, body) => (graph.triggers?.length && graph.triggers.every(item => item.mode === 'simulate') ? simulated : real).build(graph, body)
        };
        await startDialogChannels({ manager: runtime.manager, launch }, real.feature).catch(error => this.log('failed', runtime.root, errorText(error)));
    }

    /** Stops the dialog channels of every workspace (Telegram polling would keep the process alive). */
    async close(): Promise<void> {
        for (const runtime of this.runtimes.values()) await stopDialogChannels(runtime.root).catch(() => undefined);
    }

    /** Every trigger of the workspace's graphs, of any kind; a graph is read again only when its file changed. */
    private async collectTargets(runtime: FlowWorkspaceRuntime): Promise<FlowDaemonTarget[]> {
        const targets: FlowDaemonTarget[] = [];
        for (const file of await findGraphFiles(runtime.root)) {
            const stat = await fs.stat(file).catch(() => undefined);
            if (!stat) continue;
            let cached = runtime.graphs.get(file);
            if (!cached || cached.mtimeMs !== stat.mtimeMs) {
                cached = await this.readGraph(file, stat.mtimeMs);
                runtime.graphs.set(file, cached);
            }
            const graph = cached.graph;
            if (!graph || !Array.isArray(graph.triggers)) continue;
            const graphPath = relativeGraphPath(runtime.root, file);
            for (const trigger of graph.triggers) {
                if (!isRecord(trigger) || typeof trigger.id !== 'string' || !isTriggerKind(trigger.kind)) continue;
                const key = triggerKey(runtime.root, graphPath, trigger.id);
                const state = this.state.triggers[key] ??= { history: [] };
                targets.push({ runtime, file, key, workspaceRoot: runtime.root, graphPath, graph, trigger, state, subject: `${graphPath}#${trigger.id}`, invalid: cached.invalid });
            }
        }
        return targets;
    }

    private async readGraph(file: string, mtimeMs: number): Promise<FlowCachedGraph> {
        let graph: FlowStudioGraph;
        try {
            graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
        } catch {
            return { mtimeMs };
        }
        if (!isRecord(graph)) return { mtimeMs };
        const validation = validateFlowStudioGraph(graph);
        const invalid = validation.valid ? undefined : validation.errors.slice(0, 3).map(issue => `${issue.path}: ${issue.message}`).join('; ');
        return { mtimeMs, graph, invalid };
    }

    /** The per-target part of a tick: the active run, the validity of the graph, the next queued event. */
    private async refresh(target: FlowDaemonTarget, now: Date): Promise<void> {
        const { state, subject, trigger } = target;
        const nowIso = now.toISOString();
        await this.refreshActive(target);
        if (target.invalid) {
            if (state.invalid !== target.invalid) {
                state.invalid = target.invalid;
                pushHistory(state, { at: nowIso, decision: 'invalid', reason: target.invalid });
                await this.log('invalid', subject, t('schedule.logInvalid', { reason: target.invalid }));
            }
            // A schedule does not accumulate missed times while its graph does not validate.
            if (trigger.kind === 'schedule') state.lastHandled = nowIso;
            return;
        }
        if (state.invalid) {
            state.invalid = undefined;
            await this.log('valid', subject, t('schedule.logValidAgain'));
        }
        await this.startQueued(target);
    }

    /** Starts the queued time (schedules) or the oldest queued event once the trigger's run ended. */
    private async startQueued(target: FlowDaemonTarget): Promise<void> {
        const { state, trigger } = target;
        if (trigger.enabled === false || this.state.paused || await this.activeRun(target)) return;
        if (trigger.kind === 'schedule') {
            if (!state.queued || !state.lastHandled) return;
            const queued = state.queued;
            state.queued = undefined;
            await this.fire(target, scheduleEvent(queued), 'ran');
            return;
        }
        const next = state.queuedEvents?.shift();
        if (!state.queuedEvents?.length) state.queuedEvents = undefined;
        if (next) await this.fire(target, next, 'ran');
    }

    private async activeRun(target: FlowDaemonTarget): Promise<FlowStudioRunRecord | undefined> {
        if (!target.state.activeRunId) return undefined;
        const record = await target.runtime.manager.status(target.state.activeRunId).catch(() => undefined);
        return record && isActive(record) ? record : undefined;
    }

    /** Updates the history of the trigger's last run, notifies, and frees the trigger when the run ended. */
    private async refreshActive(target: FlowDaemonTarget): Promise<void> {
        const { state, subject } = target;
        if (!state.activeRunId) return;
        const record = await target.runtime.manager.status(state.activeRunId).catch(() => undefined);
        if (!record) {
            state.activeRunId = undefined;
            return;
        }
        const entry = [...state.history].reverse().find(item => item.runId === record.id && item.decision !== 'skipped' && item.decision !== 'cancelled-previous' && item.decision !== 'queued' && item.decision !== 'dropped');
        if (entry) {
            entry.runStatus = record.status;
            if (record.status === 'waiting') entry.waited = true;
        }
        if (record.status === 'waiting' && !this.notifiedWaiting.has(record.id)) {
            this.notifiedWaiting.add(record.id);
            await this.log('waiting', subject, t('schedule.logWaiting', { runId: record.id }));
            await this.notify(target, 'needs-you', record.id, t('schedule.notifyNeedsYou', { graph: target.graph.name || target.graph.id }));
        }
        if (isActive(record)) return;
        state.activeRunId = undefined;
        this.notifiedWaiting.delete(record.id);
        await this.log(record.status, subject, t('schedule.logFinished', { runId: record.id, status: record.status }));
        if (record.status === 'failed') {
            await this.notify(target, 'failure', record.id, t('schedule.notifyFailed', { graph: target.graph.name || target.graph.id, error: record.error || record.status }));
        }
        const source = sourceOf(target.trigger.kind);
        if (source?.runEnded) await source.runEnded(target, record, this).catch(error => this.log('failed', subject, errorText(error)));
    }

    /** When a run this daemon started settles, its target is refreshed at once instead of on the next tick. */
    private watch(target: FlowDaemonTarget, runId: string): void {
        if (this.watched.has(runId)) return;
        this.watched.add(runId);
        void target.runtime.manager.wait(runId).catch(() => undefined).then(() => this.serial(async () => {
            this.watched.delete(runId);
            if (this.stopped || target.state.activeRunId !== runId) return;
            await this.refreshActive(target);
            if (!target.invalid) await this.startQueued(target);
            await writeState(this.state);
        })).catch(error => this.log('failed', target.subject, errorText(error)));
    }

    fire(target: FlowTriggerTarget, event: FlowTriggerEvent, decision: 'ran' | 'caught-up' | 'run-now' = 'ran'): Promise<FlowScheduleHistoryEntry> {
        return this.serial(() => this.fireNow(target as FlowDaemonTarget, event, decision));
    }

    /** Refuses while paused, applies the overlap policy, then starts a run; the returned entry says what happened. */
    private async fireNow(target: FlowDaemonTarget, event: FlowTriggerEvent, decision: 'ran' | 'caught-up' | 'run-now'): Promise<FlowScheduleHistoryEntry> {
        const { state, trigger, subject } = target;
        const at = this.clock.now().toISOString();
        const scheduled = trigger.kind === 'schedule' && typeof event.payload.scheduledFor === 'string' ? event.payload.scheduledFor : undefined;
        const when = scheduled ?? event.summary;
        const base = { at, ...(scheduled ? { scheduledFor: scheduled } : {}) };
        const keep = (entry: FlowScheduleHistoryEntry): FlowScheduleHistoryEntry => {
            pushHistory(state, entry);
            return entry;
        };
        if (this.state.paused) {
            await this.log('skipped', subject, t('schedule.logPausedSkip', { scheduledFor: when }));
            return keep({ ...base, decision: 'skipped', reason: 'paused', event: event.summary });
        }
        const active = await this.activeRun(target);
        if (active) {
            const overlap = trigger.overlap || 'skip';
            if (overlap === 'skip') {
                await this.log('skipped', subject, t('schedule.logSkipped', { scheduledFor: when, runId: active.id, status: active.status }));
                return keep({ ...base, decision: 'skipped', runId: active.id, reason: active.status === 'waiting' ? 'waiting' : 'running', event: event.summary });
            }
            if (overlap === 'queue') {
                if (trigger.kind === 'schedule') {
                    state.queued = scheduled;
                } else {
                    const queued = state.queuedEvents ??= [];
                    if (queued.length >= QUEUE_LIMIT) {
                        await this.log('dropped', subject, t('schedule.logDropped', { event: event.summary, limit: QUEUE_LIMIT }));
                        return keep({ ...base, decision: 'dropped', runId: active.id, event: event.summary });
                    }
                    queued.push({ ...event, at: event.at || at });
                }
                await this.log('queued', subject, t('schedule.logQueued', { scheduledFor: when, runId: active.id }));
                return keep({ ...base, decision: 'queued', runId: active.id, event: event.summary });
            }
            await this.cancelRun(target.runtime, active);
            pushHistory(state, { ...base, decision: 'cancelled-previous', runId: active.id });
            await this.log('cancelled-previous', subject, t('schedule.logCancelled', { runId: active.id }));
            state.activeRunId = undefined;
        }
        try {
            const simulate = trigger.mode === 'simulate';
            const record = await startTriggeredRun({ manager: target.runtime.manager, launch: this.launchFor(target, simulate), graph: target.graph, trigger, event, scheduledFor: scheduled });
            state.activeRunId = record.id;
            const entry = keep({ ...base, decision, runId: record.id, runStatus: 'running', event: event.summary });
            await this.log(decision, subject, t('schedule.logStarted', { runId: record.id, scheduledFor: when }));
            this.watch(target, record.id);
            return entry;
        } catch (error) {
            const entry = keep({ ...base, decision: 'failed', reason: errorText(error), event: event.summary });
            await this.log('failed', subject, errorText(error));
            await this.notify(target, 'failure', undefined, t('schedule.notifyFailed', { graph: target.graph.name || target.graph.id, error: errorText(error) }));
            return entry;
        }
    }

    private launchFor(target: FlowDaemonTarget, simulate: boolean): FlowLaunchBuilder {
        const key = `${target.file}|${simulate}`;
        let launch = target.runtime.launches.get(key);
        if (!launch) {
            launch = createLaunchBuilder({ workspaceRoot: target.runtime.root, graphPath: target.file, options: simulate ? { ...this.options, simulate: true } : this.options });
            target.runtime.launches.set(key, launch);
        }
        return launch;
    }

    /** Cancels a run of this daemon, or marks a waiting run of the workspace as cancelled. */
    private async cancelRun(runtime: FlowWorkspaceRuntime, record: FlowStudioRunRecord): Promise<void> {
        if (runtime.manager.cancel(record.id)) {
            await runtime.manager.wait(record.id).catch(() => undefined);
            return;
        }
        const lease = await runtime.store.claimRunLease(record.id);
        if (!lease) return;
        try {
            const current = await runtime.store.get(record.id);
            if (!current || !isActive(current)) return;
            const at = new Date().toISOString();
            const message = t('schedule.cancelledByOverlap');
            current.status = 'cancelled';
            current.updatedAt = at;
            current.error = message;
            current.events.push({ kind: 'run.cancelled', runId: current.id, message, detail: { reason: 'schedule-overlap' }, step: current.events.length, at });
            await lease.assertOwned();
            await runtime.store.save(current);
        } finally {
            await lease.release();
        }
    }

    private async notify(target: FlowDaemonTarget, kind: 'failure' | 'needs-you', runId: string | undefined, body: string): Promise<void> {
        if (!target.trigger.notifyOn?.includes(kind)) return;
        try {
            const feature = this.launchFor(target, target.trigger.mode === 'simulate').feature;
            const settings = await readChannelSettings(target.runtime.root).catch(() => undefined);
            const channels: Array<'windows' | 'telegram'> = settings?.telegram ? ['windows', 'telegram'] : ['windows'];
            await new FlowChannelNotifyService(feature).send({
                channels,
                title: t('schedule.notifyTitle', { trigger: target.trigger.id }),
                body,
                attachments: [],
                actions: [],
                runId: runId || '',
                nodeId: '',
                idempotencyKey: `schedule:${kind}:${target.subject}:${runId || this.clock.now().toISOString()}`
            });
        } catch (error) {
            await this.log('notify-failed', target.subject, errorText(error));
        }
    }

    /** The status of every module, by name. */
    moduleStatuses(): Record<string, FlowDaemonModuleStatus> {
        return Object.fromEntries(DAEMON_MODULES.map(module => {
            let status: FlowDaemonModuleStatus;
            try {
                status = module.status?.() ?? { state: 'off' };
            } catch (error) {
                status = { state: 'error', detail: errorText(error) };
            }
            return [module.name, status];
        }));
    }

    async status(): Promise<Record<string, unknown>> {
        const registry = await readRegistry();
        const now = this.clock.now();
        const modules = this.moduleStatuses();
        const port = modules.webhook?.port;
        return {
            ok: true,
            running: true,
            pid: process.pid,
            startedAt: this.startedAt,
            clock: this.clock.kind,
            now: now.toISOString(),
            lastTickAt: this.lastTickAt?.toISOString() || null,
            paused: this.state.paused,
            workspaces: registry.workspaces,
            triggers: await listTriggers(registry.workspaces, this.state, now, 3, typeof port === 'number' ? port : undefined),
            modules
        };
    }

    setPaused(paused: boolean): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            this.state.paused = paused;
            await writeState(this.state);
            await this.log(paused ? 'paused' : 'resumed-schedules', '-', t(paused ? 'schedule.logPaused' : 'schedule.logResumedAll'));
            return { ok: true, paused };
        });
    }

    /** Ticks now and answers when the tick is done. */
    tickNow(): Promise<Record<string, unknown>> {
        return this.tick().then(() => ({ ok: true, lastTickAt: this.lastTickAt?.toISOString() || null }));
    }

    /** Runs an action of a module (`POST /modules/<name>/<action>`). */
    moduleAction(name: string, action: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            const handler = DAEMON_MODULES.find(module => module.name === name)?.control?.[action];
            if (!handler) throw new FlowDaemonControlError(404, t('schedule.moduleActionUnknown', { name, action }));
            const answer = await handler(body, this);
            await writeState(this.state);
            return answer;
        });
    }

    /** Starts each module once the control server is up; a module that fails to start is logged. */
    async startModules(): Promise<void> {
        for (const module of DAEMON_MODULES) {
            if (module.start) await module.start(this).catch(error => this.log('failed', module.name, errorText(error)));
        }
    }

    async stopModules(): Promise<void> {
        for (const module of DAEMON_MODULES) {
            if (module.stop) await module.stop().catch(error => this.log('failed', module.name, errorText(error)));
        }
    }

    /** Starts a schedule now (`{ workspace, graph, trigger }`, graph as a workspace-relative path or a graph id). */
    runNow(body: Record<string, unknown>): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            const workspace = typeof body.workspace === 'string' ? body.workspace : '';
            const graphRef = typeof body.graph === 'string' ? body.graph.replace(/\\/g, '/') : '';
            const triggerId = typeof body.trigger === 'string' ? body.trigger : '';
            if (!workspace || !graphRef || !triggerId) throw new FlowDaemonControlError(400, t('schedule.runNowUsage'));
            if (!existsSync(workspace)) throw new FlowDaemonControlError(404, t('schedule.workspaceMissing', { workspace }));
            const runtime = await this.runtimeFor(workspace);
            const target = (await this.collectTargets(runtime)).find(item => (item.graphPath === graphRef || item.graph.id === graphRef) && item.trigger.id === triggerId);
            if (!target) throw new FlowDaemonControlError(404, t('schedule.triggerNotFound', { graph: graphRef, trigger: triggerId }));
            if (target.trigger.kind !== 'schedule') throw new FlowDaemonControlError(409, t('schedule.runNowScheduleOnly', { trigger: triggerId }));
            if (target.invalid) throw new FlowDaemonControlError(409, t('schedule.logInvalid', { reason: target.invalid }));
            const now = this.clock.now();
            await this.refreshActive(target);
            const entry = await this.fire(target, scheduleEvent(now.toISOString()), 'run-now');
            await writeState(this.state);
            return { ok: entry.decision === 'run-now', entry };
        });
    }
}

/** `flow daemon run`: one per user; a second start prints the running one's PID and exits 0. */
export async function runDaemon(options: FlowStudioCliOptions, clock: FlowScheduleClock = systemClock): Promise<void> {
    const lock = await acquireDaemonLock();
    if ('heldBy' in lock) {
        process.stdout.write(`${t('schedule.daemonAlreadyRunning', { pid: lock.heldBy })}\n`);
        return;
    }
    const daemon = new FlowScheduleDaemon(options, clock);
    let control: Awaited<ReturnType<typeof startControlServer>> | undefined;
    const stop = (): void => daemon.stop();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        await daemon.load();
        const token = randomBytes(24).toString('base64url');
        control = await startControlServer(token, {
            status: () => daemon.status(),
            pause: () => daemon.setPaused(true),
            resume: () => daemon.setPaused(false),
            runNow: body => daemon.runNow(body),
            tick: () => daemon.tickNow(),
            module: (name, action, body) => daemon.moduleAction(name, action, body),
            stop: async () => {
                setImmediate(stop);
                return { ok: true, stopping: true };
            }
        });
        await daemon.startModules();
        await writeControlInfo({ pid: process.pid, endpoint: control.endpoint, token, startedAt: daemon.startedAt });
        await daemon.log('start', '-', t('schedule.logStart', { pid: process.pid, clock: clock.kind }));
        process.stdout.write(`${t('schedule.daemonStarted', { pid: process.pid })}\n`);
        await daemon.loop();
    } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        await control?.close();
        await daemon.stopModules();
        await daemon.close();
        await removeControlInfo(process.pid);
        await daemon.log('stop', '-', t('schedule.logStop', { pid: process.pid }));
        await lock.release();
    }
}
