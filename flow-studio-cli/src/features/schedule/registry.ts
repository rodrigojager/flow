import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { compileSchedule, isRecord, isTriggerKind, nextRuns, type FlowStudioGraph, type FlowStudioScheduleTrigger, type FlowStudioTrigger, type FlowStudioTriggerKind } from 'flow-studio-shared';
import { localWebhookUrl, webhookPath } from '../triggers/address';
import { readDaemonSettings } from '../triggers/settings';
import type { FlowTriggerEvent } from '../triggers/types';
import { defaultFlowConfigRoot } from '../../standalone-provider';
import { findGraphFiles } from '../input/graphs';

/** The registry of workspaces the daemon schedules: `daemon.json` in the Flow config directory. */
export interface FlowDaemonRegistry {
    workspaces: string[];
}

/** One decision of the daemon about one trigger, kept for the schedule history. */
export interface FlowScheduleHistoryEntry {
    /** Clock time of the decision. */
    at: string;
    scheduledFor?: string;
    decision: 'ran' | 'caught-up' | 'run-now' | 'skipped' | 'queued' | 'missed' | 'cancelled-previous' | 'failed' | 'invalid' | 'refused' | 'error' | 'dropped';
    runId?: string;
    /** Last known status of the run this entry started. */
    runStatus?: 'running' | 'completed' | 'failed' | 'cancelled' | 'waiting';
    /** The run paused for a person at least once ("waited for you"). */
    waited?: boolean;
    /** Missed times this decision covers. */
    missed?: number;
    reason?: string;
    /** The event summary. */
    event?: string;
}

/** Events a trigger of a kind other than schedule keeps while its run is active (overlap "queue"). */
export const QUEUE_LIMIT = 20;

export interface FlowTriggerState {
    /** The last scheduled time the daemon handled (ran, skipped or ignored). */
    lastHandled?: string;
    activeRunId?: string;
    /** At most one queued scheduled time (overlap "queue"). */
    queued?: string;
    /** Events waiting for the active run to end (kinds other than schedule), oldest first, at most QUEUE_LIMIT. */
    queuedEvents?: FlowTriggerEvent[];
    /** Owned by the source of the trigger's kind. */
    cursor?: Record<string, unknown>;
    /** Why the trigger is disabled until the graph validates again. */
    invalid?: string;
    history: FlowScheduleHistoryEntry[];
}

/** Daemon state, persisted in the config directory: the pause flag and the per-trigger state. */
export interface FlowScheduleState {
    paused: boolean;
    triggers: Record<string, FlowTriggerState>;
}

export interface FlowTriggerListing {
    workspace: string;
    /** Workspace-relative graph path with forward slashes. */
    graph: string;
    graphId: string;
    graphName: string;
    triggerId: string;
    kind: FlowStudioTriggerKind;
    enabled: boolean;
    /** Schedules only: null, '' and [] for the other kinds. */
    cron: string | null;
    tz: string;
    overlap: FlowStudioTrigger['overlap'];
    catchUp: FlowStudioScheduleTrigger['catchUp'] | null;
    mode: FlowStudioTrigger['mode'];
    nextRuns: string[];
    /** Webhooks only: the listener path and its local address. */
    address: { path: string; localUrl: string } | null;
    queuedEvents: number;
    lastHandled: string | null;
    activeRunId: string | null;
    queued: string | null;
    invalid: string | null;
    history: FlowScheduleHistoryEntry[];
}

export const HISTORY_LIMIT = 50;
const LOG_MAX_BYTES = 1024 * 1024;

export const flowConfigDir = (): string => defaultFlowConfigRoot();
export const registryFile = (): string => path.join(flowConfigDir(), 'daemon.json');
export const stateFile = (): string => path.join(flowConfigDir(), 'schedule-state.json');
export const lockFile = (): string => path.join(flowConfigDir(), 'daemon.lock');
export const controlFile = (): string => path.join(flowConfigDir(), 'daemon-control.json');
export const logFile = (): string => path.join(flowConfigDir(), 'daemon.log');

/** Case-insensitive on Windows, without a trailing separator. */
export function workspaceKey(workspaceRoot: string): string {
    const resolved = path.resolve(workspaceRoot).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export const relativeGraphPath = (workspaceRoot: string, file: string): string => path.relative(workspaceRoot, file).split(path.sep).join('/');

export const triggerKey = (workspaceRoot: string, graph: string, triggerId: string): string => `${workspaceKey(workspaceRoot)}|${graph}|${triggerId}`;

async function readJson(file: string): Promise<unknown> {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        if (error instanceof SyntaxError) return undefined;
        throw error;
    }
}

/** Writes through a temporary file; retries the rename while a reader holds the target open (Windows). */
export async function writeJsonAtomic(file: string, value: unknown, mode = 0o600): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode });
    for (let attempt = 0; ; attempt++) {
        try {
            await fs.rename(temporary, file);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (attempt >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
                await fs.rm(temporary, { force: true });
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
}

export async function readRegistry(): Promise<FlowDaemonRegistry> {
    const raw = await readJson(registryFile());
    const workspaces = isRecord(raw) && Array.isArray(raw.workspaces) ? raw.workspaces.filter((item): item is string => typeof item === 'string') : [];
    return { workspaces };
}

/** Resolves false when the workspace was already registered. */
export async function registerWorkspace(workspaceRoot: string): Promise<boolean> {
    const resolved = path.resolve(workspaceRoot);
    const registry = await readRegistry();
    if (registry.workspaces.some(item => workspaceKey(item) === workspaceKey(resolved))) return false;
    await writeJsonAtomic(registryFile(), { workspaces: [...registry.workspaces, resolved] } satisfies FlowDaemonRegistry);
    return true;
}

/** Resolves false when the workspace was not registered. */
export async function forgetWorkspace(workspaceRoot: string): Promise<boolean> {
    const registry = await readRegistry();
    const remaining = registry.workspaces.filter(item => workspaceKey(item) !== workspaceKey(workspaceRoot));
    if (remaining.length === registry.workspaces.length) return false;
    await writeJsonAtomic(registryFile(), { workspaces: remaining } satisfies FlowDaemonRegistry);
    return true;
}

export async function readState(): Promise<FlowScheduleState> {
    const raw = await readJson(stateFile());
    if (!isRecord(raw)) return { paused: false, triggers: {} };
    const triggers: Record<string, FlowTriggerState> = {};
    for (const [key, value] of Object.entries(isRecord(raw.triggers) ? raw.triggers : {})) {
        if (isRecord(value)) triggers[key] = { ...(value as unknown as FlowTriggerState), history: Array.isArray(value.history) ? value.history as FlowScheduleHistoryEntry[] : [] };
    }
    return { paused: raw.paused === true, triggers };
}

export const writeState = (state: FlowScheduleState): Promise<void> => writeJsonAtomic(stateFile(), state);

export function pushHistory(state: FlowTriggerState, entry: FlowScheduleHistoryEntry): void {
    state.history.push(entry);
    if (state.history.length > HISTORY_LIMIT) state.history.splice(0, state.history.length - HISTORY_LIMIT);
}

/** Appends one line to `daemon.log`; at 1 MiB the log rotates to `daemon.log.1`. */
export async function appendLog(line: string): Promise<void> {
    const file = logFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const size = await fs.stat(file).then(stat => stat.size, () => 0);
    if (size > LOG_MAX_BYTES) await fs.rename(file, `${file}.1`).catch(() => undefined);
    await fs.appendFile(file, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
}

export async function readLogTail(lines: number): Promise<string[]> {
    const text = await fs.readFile(logFile(), 'utf8').catch(() => '');
    return text.split(/\r?\n/).filter(Boolean).slice(-lines);
}

export interface FlowScheduledGraph {
    file: string;
    graph: FlowStudioGraph;
}

/** Workspace graphs that declare at least one trigger. */
export async function findScheduledGraphs(workspaceRoot: string): Promise<FlowScheduledGraph[]> {
    if (!existsSync(workspaceRoot)) return [];
    const found: FlowScheduledGraph[] = [];
    for (const file of await findGraphFiles(workspaceRoot)) {
        try {
            const graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
            if (isRecord(graph) && Array.isArray(graph.triggers) && graph.triggers.length) found.push({ file, graph });
        } catch { /* an unreadable graph has no schedule to show */ }
    }
    return found;
}

export function compiledCron(trigger: FlowStudioScheduleTrigger): string | null {
    try {
        return compileSchedule(trigger);
    } catch {
        return null;
    }
}

/**
 * Every trigger of the given workspaces with its next runs (schedules), its address (webhooks, on `webhookPort`) and
 * daemon state.
 */
export async function listTriggers(workspaces: string[], state: FlowScheduleState, now: Date, count = 3, webhookPort?: number): Promise<FlowTriggerListing[]> {
    const port = webhookPort ?? (await readDaemonSettings()).webhookPort;
    const listings: FlowTriggerListing[] = [];
    const seen = new Set<string>();
    for (const workspace of workspaces) {
        if (seen.has(workspaceKey(workspace))) continue;
        seen.add(workspaceKey(workspace));
        for (const { file, graph } of await findScheduledGraphs(workspace)) {
            const graphPath = relativeGraphPath(workspace, file);
            for (const trigger of graph.triggers || []) {
                if (!isRecord(trigger) || typeof trigger.id !== 'string' || !isTriggerKind(trigger.kind)) continue;
                const schedule = trigger.kind === 'schedule' && isRecord(trigger.schedule) ? trigger : undefined;
                const own = state.triggers[triggerKey(workspace, graphPath, trigger.id)];
                const hookPath = trigger.kind === 'webhook' ? webhookPath(workspace, graph.id, trigger.id) : undefined;
                listings.push({
                    workspace: path.resolve(workspace),
                    graph: graphPath,
                    graphId: graph.id,
                    graphName: graph.name || graph.id,
                    triggerId: trigger.id,
                    kind: trigger.kind,
                    enabled: trigger.enabled !== false,
                    cron: schedule ? compiledCron(schedule) : null,
                    tz: schedule ? schedule.schedule.tz : '',
                    overlap: trigger.overlap || 'skip',
                    catchUp: schedule ? schedule.catchUp || 'once' : null,
                    mode: trigger.mode || 'real',
                    nextRuns: schedule && trigger.enabled !== false ? nextRuns(schedule, now, count).map(date => date.toISOString()) : [],
                    address: hookPath ? { path: hookPath, localUrl: localWebhookUrl(port, hookPath) } : null,
                    queuedEvents: own?.queuedEvents?.length || 0,
                    lastHandled: own?.lastHandled || null,
                    activeRunId: own?.activeRunId || null,
                    queued: own?.queued || null,
                    invalid: own?.invalid || null,
                    history: own?.history || []
                });
            }
        }
    }
    return listings;
}
