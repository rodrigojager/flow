import fs from 'node:fs/promises';
import { t, type FlowStudioGraph, type FlowStudioRunEvent } from 'flow-studio-shared';
import type { FlowLaunchBuilder } from '../../launch';
import type { FlowStudioRunManager } from '../../run-manager';
import type { FlowStudioRunRecord } from '../../run-store';
import { resolveFeatureRunInput } from '../index';
import { findGraphFiles } from '../input/graphs';
import { FlowChannelNotifyService } from '../notify/index';
import type { FlowFeature, FlowFeatureContext } from '../types';

const SUMMARY_LIMIT = 200;

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The graph file whose id is `graphId` among the workspace's graph files. */
async function findGraphById(workspaceRoot: string, graphId: string): Promise<{ file: string; graph: FlowStudioGraph } | undefined> {
    for (const file of await findGraphFiles(workspaceRoot)) {
        try {
            const graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
            if (graph?.id === graphId && Array.isArray(graph.nodes)) return { file, graph };
        } catch {
            // An unreadable file is not the flow asked for.
        }
    }
    return undefined;
}

/** The state when the run failed: the one saved after the last completed node, else the run's final state. */
function failedRunState(record: FlowStudioRunRecord): Record<string, unknown> {
    const saved = [...record.checkpoints].reverse().find(checkpoint => checkpoint.reason === 'node-complete');
    return saved?.context ?? record.result?.finalContext ?? {};
}

/**
 * Starts `startFlow` with the failed run as `input.event` and trigger `{ kind: 'failure', sourceRunId, summary }`.
 * Input comes from the features with no prompts, as for every triggered run.
 */
async function startFailureFlow(record: FlowStudioRunRecord, graphId: string, manager: FlowStudioRunManager, ctx: FlowFeatureContext): Promise<FlowStudioRunRecord> {
    const found = await findGraphById(ctx.workspaceRoot, graphId);
    if (!found) throw new Error(t('on-failure.flowMissing', { graphId }));
    // Loaded on use: launch.ts imports the feature list, which imports this module.
    const { createLaunchBuilder } = require('../../launch') as typeof import('../../launch');
    const launch: FlowLaunchBuilder = createLaunchBuilder({ workspaceRoot: ctx.workspaceRoot, graphPath: found.file, options: ctx.options });
    const error = record.error || record.result?.error || '';
    const event = { runId: record.id, graphId: record.graph.id, error, state: failedRunState(record) };
    const input = { ...await resolveFeatureRunInput(found.graph, {}, { interactive: false }, launch.feature), event };
    const options = await launch.build(found.graph, { input });
    const summary = t('on-failure.summary', { flow: record.graph.name || record.graph.id, error }).slice(0, SUMMARY_LIMIT);
    return manager.start({ ...options, input, trigger: { kind: 'failure', sourceRunId: record.id, summary } });
}

/**
 * The graph's `onFailure` (ADR-0019), run by the process that ran the failed run (the Studio server, the daemon or
 * `flow run`): notifies through the notify service and starts another flow. Each action and its result is one
 * `run.onFailure` event; a failing action never changes the failed run. A run started by a failure does not start
 * another flow, so two flows cannot start each other forever.
 */
export async function runOnFailure(record: FlowStudioRunRecord, manager: FlowStudioRunManager, ctx: FlowFeatureContext): Promise<FlowStudioRunEvent[]> {
    const onFailure = record.graph.onFailure;
    if (record.status !== 'failed' || !onFailure) return [];
    const error = record.error || record.result?.error || '';
    let step = record.events.at(-1)?.step ?? 0;
    const events: FlowStudioRunEvent[] = [];
    const push = (message: string, detail: Record<string, unknown>): void => {
        events.push({ kind: 'run.onFailure', runId: record.id, message, detail, step: ++step, at: new Date().toISOString() });
    };
    if (onFailure.notify?.length) {
        const flow = record.graph.name || record.graph.id;
        try {
            const results = await new FlowChannelNotifyService(ctx).send({
                channels: onFailure.notify,
                title: t('on-failure.title', { flow }),
                body: t('on-failure.body', { flow, runId: record.id, error }),
                attachments: [],
                actions: [],
                ...(onFailure.email?.to?.length ? { email: { to: onFailure.email.to } } : {}),
                runId: record.id,
                nodeId: '',
                idempotencyKey: `on-failure:${record.id}`
            });
            for (const result of results) {
                push(t(result.ok ? 'on-failure.notified' : 'on-failure.notifyFailed', { channel: result.channel, error: result.error || '' }),
                    { action: 'notify', channel: result.channel, ok: result.ok, ...(result.error ? { error: result.error } : {}) });
            }
        } catch (caught) {
            push(t('on-failure.notifyFailed', { channel: onFailure.notify.join(', '), error: errorText(caught) }), { action: 'notify', ok: false, error: errorText(caught) });
        }
    }
    if (onFailure.startFlow) {
        if (record.trigger?.kind === 'failure') {
            push(t('on-failure.chainStopped', { graphId: onFailure.startFlow }), { action: 'startFlow', ok: false, error: t('on-failure.chainStopped', { graphId: onFailure.startFlow }) });
        } else {
            try {
                const started = await startFailureFlow(record, onFailure.startFlow, manager, ctx);
                push(t('on-failure.started', { graphId: onFailure.startFlow, runId: started.id }), { action: 'startFlow', ok: true, runId: started.id });
            } catch (caught) {
                push(t('on-failure.startFailed', { graphId: onFailure.startFlow, error: errorText(caught) }), { action: 'startFlow', ok: false, error: errorText(caught) });
            }
        }
    }
    return events;
}

/** The `on-failure` feature: the graph's `onFailure`, run when a run of the graph has failed. */
export const onFailureFeature: FlowFeature = {
    id: 'on-failure',
    messages: {
        en: {
            title: 'Flow "{flow}" failed',
            body: 'The run {runId} of "{flow}" failed: {error}',
            summary: '{flow} failed: {error}',
            notified: 'On failure: notified through {channel}.',
            notifyFailed: 'On failure: could not notify through {channel}: {error}',
            started: 'On failure: started the flow "{graphId}" (run {runId}).',
            startFailed: 'On failure: could not start the flow "{graphId}": {error}',
            flowMissing: 'No flow with the id "{graphId}" in this workspace.',
            chainStopped: 'A run started by a failure does not start another flow ("{graphId}").'
        },
        'pt-BR': {
            title: 'O fluxo "{flow}" falhou',
            body: 'A execução {runId} de "{flow}" falhou: {error}',
            summary: '{flow} falhou: {error}',
            notified: 'Em caso de falha: notificado por {channel}.',
            notifyFailed: 'Em caso de falha: não foi possível notificar por {channel}: {error}',
            started: 'Em caso de falha: iniciado o fluxo "{graphId}" (execução {runId}).',
            startFailed: 'Em caso de falha: não foi possível iniciar o fluxo "{graphId}": {error}',
            flowMissing: 'Nenhum fluxo com o id "{graphId}" neste workspace.',
            chainStopped: 'Uma execução iniciada por uma falha não inicia outro fluxo ("{graphId}").'
        }
    },
    onRunFinished: (record, host, ctx) => runOnFailure(record, host.manager, ctx)
};
