/**
 * Pure views of a run record for the run view: node states and active edges for the canvas, header metrics,
 * the open interaction (dialog, gate or wait) and memory candidates a gate may approve. Nothing here fetches.
 */
import type { FlowStudioGraph, FlowStudioRunEvent } from 'flow-studio-shared';
import type { RunRecord } from '../../api/client';
import { edgeKeys, type GraphRunState, type NodeHandledMark, type NodeRunStatus } from '../../graph/model';
import { isRecord } from '../../api/guards';

const WAITING_KINDS = new Set(['gate.required', 'wait.started', 'dialog.opened']);
const RESOLVED_KINDS = new Set(['gate.resolved', 'wait.resolved', 'dialog.answered', 'dialog.timeout', 'run.resumed']);

/** Every block that finishes writes a `node-complete` checkpoint; some (Entry, Gate, Wait) emit no `node.success`. */
const isNodeComplete = (event: FlowStudioRunEvent) => event.kind === 'checkpoint.created' && event.detail?.reason === 'node-complete';

/** Each node's latest state from the events, in order; nodes never reached are pending. */
export function nodeStatuses(graph: FlowStudioGraph, events: readonly FlowStudioRunEvent[], status: RunRecord['status'], waitingNodeId?: string): Record<string, NodeRunStatus> {
    const states: Record<string, NodeRunStatus> = Object.fromEntries(graph.nodes.map(node => [node.id, 'pending' as NodeRunStatus]));
    for (const event of events) {
        const id = event.nodeId;
        if (!id || !(id in states)) continue;
        if (event.kind === 'node.enter') states[id] = 'running';
        else if (event.kind === 'node.success' || isNodeComplete(event)) states[id] = 'completed';
        else if (event.kind === 'node.failed') states[id] = 'failed';
        else if (event.kind === 'node.skipped') states[id] = 'skipped';
        else if (WAITING_KINDS.has(event.kind)) states[id] = 'waiting';
        else if (RESOLVED_KINDS.has(event.kind) && states[id] === 'waiting') states[id] = 'running';
    }
    for (const id of Object.keys(states)) {
        if (states[id] === 'waiting' && status !== 'waiting') states[id] = status === 'running' ? 'running' : status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'cancelled';
        if (states[id] === 'running' && status !== 'running') states[id] = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'waiting';
    }
    if (status === 'waiting' && waitingNodeId && waitingNodeId in states) states[waitingNodeId] = 'waiting';
    return states;
}

/** The node each active node was entered from: the last node that finished before it was entered. */
function enteredFrom(events: readonly FlowStudioRunEvent[]): Record<string, string> {
    const from: Record<string, string> = {};
    let last: string | undefined;
    for (const event of events) {
        if (!event.nodeId) continue;
        if (event.kind === 'node.enter' && last && last !== event.nodeId) from[event.nodeId] = last;
        if (event.kind === 'node.success' || isNodeComplete(event)) last = event.nodeId;
    }
    return from;
}

/**
 * The failures `onError` handled, from `node.retry` and `node.handled` events: the latest mark per node, and one
 * error edge per goto taken.
 */
export function handledErrors(graph: FlowStudioGraph, events: readonly FlowStudioRunEvent[]): Pick<GraphRunState, 'handled' | 'errorEdges'> {
    const ids = new Set(graph.nodes.map(node => node.id));
    const handled: Record<string, NodeHandledMark> = {};
    const errorEdges: Array<{ from: string; to: string }> = [];
    for (const event of events) {
        const id = event.nodeId;
        if (!id || !ids.has(id)) continue;
        if (event.kind === 'node.retry') handled[id] = 'retried';
        else if (event.kind === 'node.handled') {
            const goto = event.detail?.goto;
            if (event.detail?.then === 'goto' && typeof goto === 'string') {
                handled[id] = 'routed';
                if (ids.has(goto) && !errorEdges.some(edge => edge.from === id && edge.to === goto)) errorEdges.push({ from: id, to: goto });
            } else handled[id] = 'continued';
        }
    }
    return { handled, errorEdges };
}

export function runGraphState(graph: FlowStudioGraph, record: RunRecord): GraphRunState {
    const nodes = nodeStatuses(graph, record.events, record.status, record.result?.waiting?.nodeId);
    const keys = edgeKeys(graph.edges);
    const from = enteredFrom(record.events);
    const active = new Set(Object.entries(nodes).filter(([, state]) => state === 'running' || state === 'waiting').map(([id]) => id));
    const activeEdges = graph.edges
        .map((edge, index) => ({ edge, key: keys[index] }))
        .filter(({ edge }) => active.has(edge.to) && (from[edge.to] ? from[edge.to] === edge.from : nodes[edge.from] === 'completed'))
        .map(({ key }) => key);
    return { nodes, activeEdges, ...handledErrors(graph, record.events) };
}

/** The node to keep in view while following the run: the last one entered that is still active, else the last entered. */
export function focusNode(record: RunRecord, states: Record<string, NodeRunStatus>): string | undefined {
    let last: string | undefined;
    for (let index = record.events.length - 1; index >= 0; index -= 1) {
        const event = record.events[index];
        if (!event.nodeId || !(event.nodeId in states)) continue;
        last ??= event.nodeId;
        if (states[event.nodeId] === 'running' || states[event.nodeId] === 'waiting') return event.nodeId;
    }
    return last;
}

export interface RunMetrics {
    startedAt: string;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    steps: number;
    maxSteps?: number;
    maxCostUsd?: number;
    /** 0..1 of the tightest budget limit (cost, steps, tokens), when the graph sets one. */
    budgetUsed?: number;
}

interface UsageLike { inputTokens?: number; outputTokens?: number; costUsd?: number; durationMs?: number }

function latestUsage(record: RunRecord): UsageLike | undefined {
    if (record.result?.usage) return record.result.usage;
    for (let index = record.events.length - 1; index >= 0; index -= 1) {
        const usage = record.events[index].detail?.usage;
        if (usage && typeof usage === 'object') return usage as UsageLike;
    }
    return undefined;
}

export function runMetrics(record: RunRecord, now: number): RunMetrics {
    const usage = latestUsage(record) ?? {};
    const started = Date.parse(record.result?.startedAt ?? record.createdAt);
    const finished = record.status === 'running' ? now : Date.parse(record.result?.finishedAt ?? record.updatedAt);
    const steps = record.events.filter(event => event.kind === 'node.enter').length;
    const budget = record.graph.budget ?? {};
    const inputTokens = usage.inputTokens ?? 0;
    const outputTokens = usage.outputTokens ?? 0;
    const costUsd = usage.costUsd ?? 0;
    const ratios = [
        budget.maxCostUsd ? costUsd / budget.maxCostUsd : undefined,
        budget.maxSteps ? steps / budget.maxSteps : undefined,
        budget.maxInputTokens ? inputTokens / budget.maxInputTokens : undefined,
        budget.maxOutputTokens ? outputTokens / budget.maxOutputTokens : undefined
    ].filter((value): value is number => value !== undefined && Number.isFinite(value));
    return {
        startedAt: record.result?.startedAt ?? record.createdAt,
        durationMs: Math.max(0, (Number.isFinite(finished) ? finished : now) - (Number.isFinite(started) ? started : now)),
        inputTokens,
        outputTokens,
        costUsd,
        steps,
        maxSteps: budget.maxSteps,
        maxCostUsd: budget.maxCostUsd,
        budgetUsed: ratios.length ? Math.max(...ratios) : undefined
    };
}

/** "850 ms", "12.4 s", "3 min 5 s", "1 h 2 min". */
export function formatDuration(ms: number): string {
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const seconds = ms / 1000;
    if (seconds < 60) return `${seconds.toFixed(1)} s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min ${Math.floor(seconds % 60)} s`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export type Interaction =
    | { kind: 'dialog'; nodeId: string }
    | { kind: 'gate'; nodeId: string; checkpointId: string; label: string; prompt?: string; decisions: Array<{ id: string; label: string; decision?: string }>; requireEvidence: boolean; detail: Record<string, unknown> }
    | { kind: 'wait'; nodeId: string; checkpointId: string; label: string; waitKind?: string; eventName?: string; correlationKey?: string; dueAt?: string; onTimeout?: string };


/** What the waiting run asks for, from `result.waiting` and its interaction envelope. */
export function openInteraction(record: RunRecord): Interaction | undefined {
    const waiting = record.result?.waiting;
    if (record.status !== 'waiting' || !waiting) return undefined;
    const detail = isRecord(waiting.detail) ? waiting.detail : {};
    const interaction = isRecord(detail.interaction) ? detail.interaction : {};
    const node = record.graph.nodes.find(item => item.id === waiting.nodeId);
    const label = String(node?.label || interaction.label || waiting.nodeId);
    const asked = typeof interaction.prompt === 'string' ? interaction.prompt : typeof interaction.label === 'string' ? interaction.label : node?.gate?.prompt;
    const prompt = asked && asked !== label ? asked : undefined;
    const kind = String(interaction.type ?? waiting.kind);
    if (kind === 'dialog' || waiting.kind === 'dialog') return { kind: 'dialog', nodeId: waiting.nodeId };
    if (kind === 'wait' || waiting.kind === 'wait') {
        const checkpoint = record.checkpoints.find(item => item.id === waiting.checkpointId);
        const wait = isRecord(detail.wait) ? detail.wait : isRecord(checkpoint?.metadata?.wait) ? (checkpoint?.metadata?.wait as Record<string, unknown>) : {};
        const dueAt = interaction.dueAt ?? detail.dueAt ?? checkpoint?.metadata?.dueAt ?? interaction.until;
        return {
            kind: 'wait', nodeId: waiting.nodeId, checkpointId: waiting.checkpointId, label,
            waitKind: String(interaction.kind ?? wait.kind ?? node?.wait?.kind ?? ''),
            eventName: typeof interaction.eventName === 'string' ? interaction.eventName : node?.wait?.eventName,
            correlationKey: typeof interaction.correlationKey === 'string' ? interaction.correlationKey : undefined,
            dueAt: typeof dueAt === 'string' ? dueAt : undefined,
            onTimeout: typeof interaction.onTimeout === 'string' ? interaction.onTimeout : undefined
        };
    }
    const decisions = Array.isArray(interaction.decisions) && interaction.decisions.length
        ? (interaction.decisions as Array<{ id: string; label: string; decision?: string }>)
        : node?.gateDecisions?.length
            ? node.gateDecisions.map(decision => ({ id: decision.id, label: decision.label, decision: decision.decision }))
            : [{ id: 'continue', label: '', decision: 'continue' }, { id: 'fail', label: '', decision: 'fail' }];
    return {
        kind: 'gate', nodeId: waiting.nodeId, checkpointId: waiting.checkpointId, label, prompt, decisions,
        requireEvidence: interaction.requireEvidence === true || (!('requireEvidence' in interaction) && node?.gate?.requireEvidence === true),
        detail: interaction
    };
}

// ---------- Memory approvals inside a gate decision (PAR-15) ----------

export const MEMORY_SCOPES = ['ide', 'workspace', 'project', 'workflow', 'run', 'agent'] as const;

export interface MemoryCandidate {
    id: string;
    key?: string;
    kind?: string;
    revision: string | number;
    scope?: string;
    status: 'candidate' | 'approved' | 'rejected' | 'written' | 'failed';
    value: unknown;
}

export interface MemoryCandidateItem { candidate: MemoryCandidate; path: string }
export interface MemoryWriteTarget { nodeId: string; label: string; scope: string; scopeId?: string; storeId?: string }

function isMemoryCandidate(value: unknown): value is MemoryCandidate {
    if (!isRecord(value)) return false;
    return typeof value.id === 'string' && Boolean(value.id.trim())
        && ['candidate', 'approved', 'rejected', 'written', 'failed'].includes(String(value.status))
        && (typeof value.revision === 'string' || (typeof value.revision === 'number' && Number.isFinite(value.revision)))
        && Object.prototype.hasOwnProperty.call(value, 'value')
        && (value.scope === undefined || (MEMORY_SCOPES as readonly string[]).includes(String(value.scope)));
}

/** Memory candidates found in the waiting checkpoint's state and the run's state (bounded walk, like the current Studio). */
export function collectMemoryCandidates(...roots: unknown[]): MemoryCandidateItem[] {
    const found: MemoryCandidateItem[] = [];
    const seenObjects = new Set<unknown>();
    const seen = new Set<string>();
    let visited = 0;
    const visit = (value: unknown, path: string, depth: number): void => {
        if (depth > 10 || visited >= 4000 || !value || typeof value !== 'object') return;
        visited += 1;
        if (seenObjects.has(value)) return;
        seenObjects.add(value);
        if (isMemoryCandidate(value)) {
            const identity = `${value.id}\u0000${String(value.revision)}\u0000${value.scope ?? ''}\u0000${JSON.stringify(value.value)}`;
            if (!seen.has(identity)) {
                seen.add(identity);
                found.push({ candidate: value, path });
            }
            return;
        }
        if (Array.isArray(value)) {
            value.slice(0, 500).forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
            return;
        }
        Object.entries(value as Record<string, unknown>).slice(0, 500).forEach(([key, item]) => visit(item, path ? `${path}.${key}` : key, depth + 1));
    };
    roots.forEach((root, index) => visit(root, index === 0 ? 'checkpoint.context' : 'run.context', 0));
    return found;
}

export function memoryWriteTargets(graph: FlowStudioGraph, interaction: Record<string, unknown>): MemoryWriteTarget[] {
    const inScope = (scope: unknown) => (MEMORY_SCOPES as readonly string[]).includes(String(scope));
    if (Array.isArray(interaction.memoryWriteTargets)) {
        return (interaction.memoryWriteTargets as MemoryWriteTarget[]).filter(target => target && inScope(target.scope));
    }
    return graph.nodes
        .filter(node => node.type === 'memory_write' && inScope(node.memoryWrite?.scope))
        .map(node => ({ nodeId: node.id, label: node.label, scope: String(node.memoryWrite?.scope), scopeId: node.memoryWrite?.scopeId, storeId: node.memoryWrite?.storeId }));
}
