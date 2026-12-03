import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import {
    runsBetween,
    t,
    triggerRunBudget,
    validateFlowStudioGraph,
    type FlowStudioGraph,
    type FlowStudioTrigger
} from '@cybervinci/flow-shared';
import type { FlowStudioCliOptions } from '../../cli';
import { createLaunchBuilder, type FlowLaunchBuilder } from '../../launch';
import { FlowStudioRunManager } from '../../run-manager';
import { FlowStudioFileRunStore, type FlowStudioRunRecord } from '../../run-store';
import { startDialogChannels, stopDialogChannels } from '../dialog/index';
import { resolveFeatureRunInput } from '../index';
import { findGraphFiles } from '../input/graphs';
import { findPreset } from '../input/presets';
import { FlowChannelNotifyService, readChannelSettings } from '../notify/index';
import { FlowDaemonControlError, removeControlInfo, startControlServer, writeControlInfo } from './control';
import {
    appendLog,
    listTriggers,
    lockFile,
    pushHistory,
    readRegistry,
    readState,
    relativeGraphPath,
    triggerKey,
    workspaceKey,
    writeState,
    type FlowScheduleHistoryEntry,
    type FlowScheduleState,
    type FlowTriggerState
} from './registry';

/** One tick every 30 seconds (decided in the plan). */
export const TICK_MS = 30_000;
/** The wall clock is checked this often, so a resume from sleep ticks at once instead of after a full timer. */
const WAKE_POLL_MS = 5_000;
const TEST_CLOCK_POLL_MS = 50;
/** A scheduled time older than two ticks when it is seen was missed (the computer was off or asleep). */
const ON_TIME_GRACE_MS = 2 * TICK_MS;
const DUE_BATCH = 1000;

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
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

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

interface FlowTriggerTarget {
    runtime: FlowWorkspaceRuntime;
    file: string;
    graphPath: string;
    graph: FlowStudioGraph;
    trigger: FlowStudioTrigger;
    own: FlowTriggerState;
    subject: string;
    /** Why the graph does not validate. */
    invalid?: string;
}

/**
 * The per-user schedule daemon: on each tick it reads the registered workspaces, computes the due times of every
 * enabled trigger in its time zone, applies the catch-up and overlap policies and starts runs through the run manager.
 */
export class FlowScheduleDaemon {
    private state: FlowScheduleState = { paused: false, triggers: {} };
    private readonly runtimes = new Map<string, FlowWorkspaceRuntime>();
    private readonly notifiedWaiting = new Set<string>();
    private queue: Promise<unknown> = Promise.resolve();
    private lastTickAt?: Date;
    private stopped = false;
    private wake?: () => void;
    readonly startedAt = new Date().toISOString();

    constructor(private readonly options: FlowStudioCliOptions, readonly clock: FlowScheduleClock = systemClock, private readonly tickMs = TICK_MS) {}

    async load(): Promise<void> {
        this.state = await readState();
    }

    /** Runs operations one at a time: ticks and control requests never interleave. */
    private serial<T>(operation: () => Promise<T>): Promise<T> {
        const next = this.queue.then(operation, operation);
        this.queue = next.catch(() => undefined);
        return next;
    }

    async log(decision: string, subject: string, message: string): Promise<void> {
        await appendLog(`${this.clock.now().toISOString()} ${decision} ${subject} ${message}`).catch(() => undefined);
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
        for (const workspace of registry.workspaces) {
            if (!existsSync(workspace)) continue;
            const runtime = await this.runtimeFor(workspace);
            for (const target of await this.targets(runtime)) {
                try {
                    await this.handleTrigger(target, now);
                } catch (error) {
                    pushHistory(target.own, { at: now.toISOString(), decision: 'failed', reason: errorText(error) });
                    await this.log('failed', target.subject, errorText(error));
                }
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

    /** Every trigger of the workspace's graphs; a graph is read again only when its file changed. */
    private async targets(runtime: FlowWorkspaceRuntime): Promise<FlowTriggerTarget[]> {
        const targets: FlowTriggerTarget[] = [];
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
                if (!isRecord(trigger) || typeof trigger.id !== 'string' || !isRecord(trigger.schedule)) continue;
                const key = triggerKey(runtime.root, graphPath, trigger.id);
                const own = this.state.triggers[key] ??= { history: [] };
                targets.push({ runtime, file, graphPath, graph, trigger, own, subject: `${graphPath}#${trigger.id}`, invalid: cached.invalid });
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

    private async handleTrigger(target: FlowTriggerTarget, now: Date): Promise<void> {
        const { own, trigger, subject } = target;
        const nowIso = now.toISOString();
        await this.refreshActive(target);
        if (target.invalid) {
            if (own.invalid !== target.invalid) {
                own.invalid = target.invalid;
                pushHistory(own, { at: nowIso, decision: 'invalid', reason: target.invalid });
                await this.log('invalid', subject, t('schedule.logInvalid', { reason: target.invalid }));
            }
            own.lastHandled = nowIso;
            return;
        }
        if (own.invalid) {
            own.invalid = undefined;
            await this.log('valid', subject, t('schedule.logValidAgain'));
        }
        // Disabled, paused and newly seen triggers do not accumulate missed times.
        if (trigger.enabled === false || this.state.paused || !own.lastHandled) {
            own.lastHandled = nowIso;
            return;
        }
        if (own.queued && !await this.activeRun(target)) {
            const queued = new Date(own.queued);
            own.queued = undefined;
            await this.fire(target, queued, 'ran', now);
        }
        const due = this.dueTimes(trigger, new Date(own.lastHandled), now);
        if (!due.count) return;
        const latest = due.latest!;
        own.lastHandled = latest.toISOString();
        const onTime = now.getTime() - latest.getTime() <= ON_TIME_GRACE_MS;
        const missed = onTime ? due.count - 1 : due.count;
        if (onTime) {
            if (missed > 0) {
                pushHistory(own, { at: nowIso, decision: 'missed', missed });
                await this.log('missed', subject, t('schedule.logMissed', { count: missed }));
            }
            await this.fire(target, latest, 'ran', now);
        } else if ((trigger.catchUp || 'once') === 'once') {
            await this.fire(target, latest, 'caught-up', now, missed);
        } else {
            pushHistory(own, { at: nowIso, decision: 'missed', missed });
            await this.log('missed', subject, t('schedule.logMissed', { count: missed }));
        }
    }

    /** How many scheduled times fall in (after, until], and the latest of them. */
    private dueTimes(trigger: FlowStudioTrigger, after: Date, until: Date): { count: number; latest?: Date } {
        let count = 0;
        let latest: Date | undefined;
        let cursor = after;
        for (let batch = 0; batch < 100; batch++) {
            const found = runsBetween(trigger, cursor, until, DUE_BATCH);
            if (!found.length) break;
            count += found.length;
            latest = found[found.length - 1];
            cursor = latest;
            if (found.length < DUE_BATCH) break;
        }
        return { count, latest };
    }

    private async activeRun(target: FlowTriggerTarget): Promise<FlowStudioRunRecord | undefined> {
        if (!target.own.activeRunId) return undefined;
        const record = await target.runtime.manager.status(target.own.activeRunId).catch(() => undefined);
        return record && isActive(record) ? record : undefined;
    }

    /** Updates the history of the trigger's last run, notifies, and frees the trigger when the run ended. */
    private async refreshActive(target: FlowTriggerTarget): Promise<void> {
        const { own, subject } = target;
        if (!own.activeRunId) return;
        const record = await target.runtime.manager.status(own.activeRunId).catch(() => undefined);
        if (!record) {
            own.activeRunId = undefined;
            return;
        }
        const entry = [...own.history].reverse().find(item => item.runId === record.id && item.decision !== 'skipped' && item.decision !== 'cancelled-previous');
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
        own.activeRunId = undefined;
        this.notifiedWaiting.delete(record.id);
        await this.log(record.status, subject, t('schedule.logFinished', { runId: record.id, status: record.status }));
        if (record.status === 'failed') {
            await this.notify(target, 'failure', record.id, t('schedule.notifyFailed', { graph: target.graph.name || target.graph.id, error: record.error || record.status }));
        }

    }

    /** Applies the overlap policy, then starts a run for `scheduledFor`; the returned entry says what happened. */
    private async fire(target: FlowTriggerTarget, scheduledFor: Date, decision: 'ran' | 'caught-up' | 'run-now', now: Date, missed?: number): Promise<FlowScheduleHistoryEntry> {
        const { own, trigger, subject } = target;
        const at = now.toISOString();
        const scheduled = scheduledFor.toISOString();
        const active = await this.activeRun(target);
        if (active) {
            const overlap = trigger.overlap || 'skip';
            if (overlap === 'skip') {
                const entry: FlowScheduleHistoryEntry = { at, scheduledFor: scheduled, decision: 'skipped', runId: active.id, reason: active.status === 'waiting' ? 'waiting' : 'running' };
                pushHistory(own, entry);
                await this.log('skipped', subject, t('schedule.logSkipped', { scheduledFor: scheduled, runId: active.id, status: active.status }));
                return entry;
            }
            if (overlap === 'queue') {
                own.queued = scheduled;
                const entry: FlowScheduleHistoryEntry = { at, scheduledFor: scheduled, decision: 'queued', runId: active.id };
                pushHistory(own, entry);
                await this.log('queued', subject, t('schedule.logQueued', { scheduledFor: scheduled, runId: active.id }));
                return entry;
            }
            await this.cancelRun(target.runtime, active);
            pushHistory(own, { at, scheduledFor: scheduled, decision: 'cancelled-previous', runId: active.id });
            await this.log('cancelled-previous', subject, t('schedule.logCancelled', { runId: active.id }));
            own.activeRunId = undefined;
        }
        try {
            const record = await this.startRun(target, scheduledFor);
            own.activeRunId = record.id;
            const entry: FlowScheduleHistoryEntry = { at, scheduledFor: scheduled, decision, runId: record.id, runStatus: 'running', ...(missed ? { missed } : {}) };
            pushHistory(own, entry);
            await this.log(decision, subject, t('schedule.logStarted', { runId: record.id, scheduledFor: scheduled }));
            return entry;
        } catch (error) {
            const entry: FlowScheduleHistoryEntry = { at, scheduledFor: scheduled, decision: 'failed', reason: errorText(error) };
            pushHistory(own, entry);
            await this.log('failed', subject, errorText(error));
            await this.notify(target, 'failure', undefined, t('schedule.notifyFailed', { graph: target.graph.name || target.graph.id, error: errorText(error) }));
            return entry;
        }
    }

    private launchFor(target: FlowTriggerTarget, simulate: boolean): FlowLaunchBuilder {
        const key = `${target.file}|${simulate}`;
        let launch = target.runtime.launches.get(key);
        if (!launch) {
            launch = createLaunchBuilder({ workspaceRoot: target.runtime.root, graphPath: target.file, options: simulate ? { ...this.options, simulate: true } : this.options });
            target.runtime.launches.set(key, launch);
        }
        return launch;
    }

    private async startRun(target: FlowTriggerTarget, scheduledFor: Date): Promise<FlowStudioRunRecord> {
        const { graph, trigger, runtime } = target;
        const simulate = trigger.mode === 'simulate';
        const launch = this.launchFor(target, simulate);
        const budget = triggerRunBudget(graph.budget, trigger.budget);
        const runGraph: FlowStudioGraph = budget ? { ...graph, budget } : graph;
        let input: Record<string, unknown> = {};
        if (trigger.inputPreset) {
            const preset = await findPreset(runtime.root, graph.id, trigger.inputPreset);
            if (!preset) throw new Error(t('schedule.presetMissing', { preset: trigger.inputPreset, graphId: graph.id }));
            input = preset.values;
        }
        input = await resolveFeatureRunInput(runGraph, input, { interactive: false }, launch.feature);
        const options = await launch.build(runGraph, { input });
        return runtime.manager.start({
            ...options,
            input,
            simulationMode: simulate || options.simulationMode,
            trigger: { kind: 'schedule', triggerId: trigger.id, scheduledFor: scheduledFor.toISOString() }
        });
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

    private async notify(target: FlowTriggerTarget, kind: 'failure' | 'needs-you', runId: string | undefined, body: string): Promise<void> {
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

    async status(): Promise<Record<string, unknown>> {
        const registry = await readRegistry();
        const now = this.clock.now();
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
            triggers: await listTriggers(registry.workspaces, this.state, now)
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

    /** Starts a trigger now (`{ workspace, graph, trigger }`, graph as a workspace-relative path or a graph id). */
    runNow(body: Record<string, unknown>): Promise<Record<string, unknown>> {
        return this.serial(async () => {
            const workspace = typeof body.workspace === 'string' ? body.workspace : '';
            const graphRef = typeof body.graph === 'string' ? body.graph.replace(/\\/g, '/') : '';
            const triggerId = typeof body.trigger === 'string' ? body.trigger : '';
            if (!workspace || !graphRef || !triggerId) throw new FlowDaemonControlError(400, t('schedule.runNowUsage'));
            if (!existsSync(workspace)) throw new FlowDaemonControlError(404, t('schedule.workspaceMissing', { workspace }));
            const runtime = await this.runtimeFor(workspace);
            const target = (await this.targets(runtime)).find(item => (item.graphPath === graphRef || item.graph.id === graphRef) && item.trigger.id === triggerId);
            if (!target) throw new FlowDaemonControlError(404, t('schedule.triggerNotFound', { graph: graphRef, trigger: triggerId }));
            if (target.invalid) throw new FlowDaemonControlError(409, t('schedule.logInvalid', { reason: target.invalid }));
            const now = this.clock.now();
            await this.refreshActive(target);
            const entry = await this.fire(target, now, 'run-now', now);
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
            stop: async () => {
                setImmediate(stop);
                return { ok: true, stopping: true };
            }
        });
        await writeControlInfo({ pid: process.pid, endpoint: control.endpoint, token, startedAt: daemon.startedAt });
        await daemon.log('start', '-', t('schedule.logStart', { pid: process.pid, clock: clock.kind }));
        process.stdout.write(`${t('schedule.daemonStarted', { pid: process.pid })}\n`);
        await daemon.loop();
    } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        await control?.close();
        await daemon.close();
        await removeControlInfo(process.pid);
        await daemon.log('stop', '-', t('schedule.logStop', { pid: process.pid }));
        await lock.release();
    }
}
