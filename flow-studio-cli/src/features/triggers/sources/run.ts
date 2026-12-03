import { isRecord, registerMessages, t, type FlowStudioRunFinishedTrigger } from 'flow-studio-shared';
import type { FlowStudioRunRecord } from '../../../run-store';
import type { FlowRunSummary } from '../../../run-summary';
import type { FlowRunEventPayload, FlowTriggerEvent, FlowTriggerHost, FlowTriggerSource, FlowTriggerTarget } from '../types';

registerMessages('triggers', {
    en: {
        'run.summary': '{flow} {status} (run {runId})',
        'run.loop': 'not started: {graph} is already in the chain of run {runId} ({chain})',
        'run.failed': 'could not read the runs of {workspace}: {error}'
    },
    'pt-BR': {
        'run.summary': '{flow} {status} (execução {runId})',
        'run.loop': 'não iniciado: {graph} já está na cadeia da execução {runId} ({chain})',
        'run.failed': 'não foi possível ler as execuções de {workspace}: {error}'
    }
});

type RunTarget = FlowTriggerTarget<FlowStudioRunFinishedTrigger>;
type EndedStatus = FlowRunEventPayload['status'];

const ENDED: readonly EndedStatus[] = ['completed', 'failed', 'cancelled'];
/** The longest run-trigger lineage carried in an event; older ids drop off the front. */
const CHAIN_LIMIT = 20;
/** Run ids a cursor remembers: those at `since`, plus the latest handled, so a record saved again later (events appended) never fires twice. */
const SEEN_LIMIT = 50;

/** `target.state.cursor` of a run-finished trigger: the summaries' own `updatedAt`, never the daemon clock. */
interface RunCursor {
    /** The newest `updatedAt` handled. */
    since: string;
    /** Run ids already handled, newest last. */
    seen: string[];
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const isEnded = (summary: FlowRunSummary): summary is FlowRunSummary & { status: EndedStatus } => (ENDED as readonly string[]).includes(summary.status);
const statusesOf = (target: RunTarget): readonly string[] => target.trigger.run.statuses?.length ? target.trigger.run.statuses : ['completed'];

function readCursor(target: RunTarget): RunCursor | undefined {
    const cursor = target.state.cursor;
    if (!isRecord(cursor) || typeof cursor.since !== 'string' || !Array.isArray(cursor.seen)) return undefined;
    return { since: cursor.since, seen: cursor.seen.filter((id): id is string => typeof id === 'string') };
}

/** First sight: the newest ended run of the watched flow is the start, so runs that ended before start nothing. */
function firstCursor(target: RunTarget, ended: FlowRunSummary[]): RunCursor {
    const own = ended.filter(summary => summary.flowId === target.trigger.run.graph);
    const since = own.reduce((newest, summary) => summary.updatedAt > newest ? summary.updatedAt : newest, '');
    return { since, seen: own.filter(summary => summary.updatedAt === since).map(summary => summary.runId) };
}

/** The graph ids of the run-trigger lineage of the ended run, then its own; a Test run's sample lineage is not followed. */
function chainOf(record: FlowStudioRunRecord): string[] {
    const event = record.input?.event;
    const inherited = record.trigger?.kind === 'run' && !record.trigger.test && isRecord(event) && Array.isArray(event.chain)
        ? event.chain.filter((id): id is string => typeof id === 'string')
        : [];
    return [...inherited, record.graph.id].slice(-CHAIN_LIMIT);
}

function runEvent(summary: FlowRunSummary & { status: EndedStatus }, record: FlowStudioRunRecord): FlowTriggerEvent {
    const state = record.result?.finalContext ?? record.checkpoints[record.checkpoints.length - 1]?.context ?? {};
    const error = record.error ?? record.result?.error;
    const payload: FlowRunEventPayload = {
        runId: record.id,
        graphId: record.graph.id,
        status: summary.status,
        ...(error ? { error } : {}),
        result: { finishedAt: record.result?.finishedAt || record.updatedAt, durationMs: summary.durationMs, costUsd: summary.costUsd },
        state: { ...state },
        chain: chainOf(record)
    };
    return { payload: { ...payload }, summary: t('triggers.run.summary', { flow: summary.flowName, status: summary.status, runId: record.id.slice(0, 8) }) };
}

/** Fires one target for one ended run, or records the loop that stops it. */
async function handle(host: FlowTriggerHost, target: RunTarget, event: FlowTriggerEvent): Promise<void> {
    const chain = (event.payload as unknown as FlowRunEventPayload).chain;
    if (chain.includes(target.graph.id)) {
        const runId = String(event.payload.runId);
        await host.record(target, { decision: 'skipped', reason: 'loop', event: event.summary });
        await host.log('skipped', target.subject, t('triggers.run.loop', { graph: target.graph.id, runId, chain: chain.join(' > ') }));
        return;
    }
    await host.fire(target, event);
}

/** Reads the ended runs of one workspace once and hands each new one to the targets that watch its flow and status. */
async function checkWorkspace(host: FlowTriggerHost, workspaceRoot: string, targets: RunTarget[]): Promise<void> {
    const store = host.runStore(workspaceRoot);
    const ended = (await store.listSummaries()).filter(isEnded)
        .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt) || left.runId.localeCompare(right.runId));
    const records = new Map<string, Promise<FlowStudioRunRecord | undefined>>();
    const recordOf = (runId: string) => {
        let pending = records.get(runId);
        if (!pending) records.set(runId, pending = store.get(runId));
        return pending;
    };
    for (const target of targets) {
        let cursor = readCursor(target);
        if (!cursor) {
            cursor = firstCursor(target, ended);
            target.state.cursor = { ...cursor };
            continue;
        }
        const statuses = statusesOf(target);
        for (const summary of ended) {
            if (summary.updatedAt < cursor.since || cursor.seen.includes(summary.runId)) continue;
            if (summary.flowId === target.trigger.run.graph && statuses.includes(summary.status)) {
                const record = await recordOf(summary.runId);
                if (record) await handle(host, target, runEvent(summary, record));
            }
            cursor.since = summary.updatedAt > cursor.since ? summary.updatedAt : cursor.since;
            cursor.seen = [...cursor.seen.filter(id => id !== summary.runId), summary.runId].slice(-SEEN_LIMIT);
            target.state.cursor = { ...cursor };
        }
    }
}

/** Run finished: the end of another flow's run in the same workspace starts this one, with that run in `input.event`. */
export const runSource: FlowTriggerSource<'run'> = {
    name: 'run',
    kind: 'run',
    async tick(host) {
        // While paused, ended runs wait: no cursor moves.
        if (host.paused()) return;
        const byWorkspace = new Map<string, RunTarget[]>();
        for (const target of host.targets('run')) {
            if (target.trigger.enabled === false) {
                // Enabling it again starts from the runs that ended by then.
                delete target.state.cursor;
                continue;
            }
            const list = byWorkspace.get(target.workspaceRoot) ?? [];
            list.push(target);
            byWorkspace.set(target.workspaceRoot, list);
        }
        for (const [workspaceRoot, targets] of byWorkspace) {
            await checkWorkspace(host, workspaceRoot, targets).catch(error => host.log('failed', workspaceRoot, t('triggers.run.failed', { workspace: workspaceRoot, error: errorText(error) })));
        }
    }
};
