import path from 'node:path';
import { parseArgs } from 'node:util';
import { t } from 'flow-studio-shared';
import { FlowStudioFileRunStore } from '../../run-store';
import type { FlowRunSummary, FlowRunWaitingItem } from '../../run-summary';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';

/** One dialog or gate waiting for a person; `runId` and `stepId` are what `flow answer` and the resume route take. */
export interface FlowInboxItem {
    runId: string;
    stepId: string;
    kind: FlowRunWaitingItem['kind'];
    title: string;
    flowId: string;
    flowName: string;
    stepLabel: string;
    since: string;
    dueAt?: string;
}

/** The answer of the route and of `flow inbox --json`. */
export interface FlowInboxAnswer {
    ok: true;
    items: FlowInboxItem[];
    total: number;
}

/**
 * Keeps the summaries that wait for a person, sorted by due time (items with one first, earliest first), then by
 * waiting time (oldest first). The inbox is a filter of the run summaries, so it and the runs list agree.
 */
export function inboxItems(summaries: FlowRunSummary[]): FlowInboxItem[] {
    const items: FlowInboxItem[] = [];
    for (const summary of summaries) {
        const waiting = summary.waiting;
        if (summary.status !== 'waiting' || !waiting) continue;
        items.push({
            runId: summary.runId,
            stepId: waiting.stepId,
            kind: waiting.kind,
            title: waiting.title,
            flowId: summary.flowId,
            flowName: summary.flowName,
            stepLabel: waiting.stepLabel,
            since: waiting.since,
            ...(waiting.dueAt ? { dueAt: waiting.dueAt } : {})
        });
    }
    return items.sort(compareInboxItems);
}

function compareInboxItems(left: FlowInboxItem, right: FlowInboxItem): number {
    const leftDue = timeOf(left.dueAt);
    const rightDue = timeOf(right.dueAt);
    if (leftDue !== rightDue) return leftDue - rightDue;
    const bySince = timeOf(left.since) - timeOf(right.since);
    if (bySince !== 0) return bySince;
    return left.runId < right.runId ? -1 : left.runId > right.runId ? 1 : 0;
}

/** A missing or unreadable time sorts last. */
function timeOf(value: string | undefined): number {
    const time = value ? Date.parse(value) : Number.NaN;
    return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

function inboxAnswer(summaries: FlowRunSummary[]): FlowInboxAnswer {
    const items = inboxItems(summaries);
    return { ok: true, items, total: items.length };
}

/** `GET /api/inbox`: every dialog and gate waiting in the workspace. */
const inboxRoute: FlowRouteHandler = async ({ method, pathname, manager, sendJson }) => {
    if (pathname !== '/api/inbox' || method !== 'GET') return false;
    sendJson(200, inboxAnswer(await manager.store.listSummaries()));
    return true;
};

/** `flow inbox`: the same items as the route, read from the workspace's run store without a server. */
const inboxCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'inbox');
    const { values } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: { json: { type: 'boolean' }, workspace: { type: 'string' } },
        strict: false,
        allowPositionals: true
    });
    const workspaceRoot = path.resolve(ctx.workspaceRoot);
    const store = new FlowStudioFileRunStore(path.join(workspaceRoot, '.flow-studio', 'runs'));
    const answer = inboxAnswer(await store.listSummaries());
    if (values.json === true || ctx.options.json) process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    else process.stdout.write(`${formatInbox(answer.items).join('\n')}\n`);
};

function formatInbox(items: FlowInboxItem[]): string[] {
    if (!items.length) return [t('inbox.empty')];
    const lines = [t('inbox.count', { total: String(items.length) }), ''];
    for (const item of items) {
        lines.push(`${t(`inbox.kind.${item.kind}`)}  ${item.title}`);
        lines.push(`  ${t('inbox.line.where', { flow: item.flowName, step: item.stepLabel })}`);
        lines.push(`  ${t('inbox.line.since', { since: item.since })}${item.dueAt ? `  ${t('inbox.line.due', { due: item.dueAt })}` : ''}`);
        lines.push(`  ${t(item.kind === 'gate' ? 'inbox.line.resume' : 'inbox.line.answer', { runId: item.runId, stepId: item.stepId })}`);
    }
    return lines;
}

/** `flow inbox` and `GET /api/inbox`: what waits for a person. Answering uses the existing answer and resume routes. */
export const inboxFeature: FlowFeature = {
    id: 'inbox',
    messages: {
        en: {
            usage: '  flow inbox [--json] [--workspace <folder>]',
            empty: 'Nothing needs you right now.',
            count: '{total} waiting for you.',
            'kind.form': 'Form',
            'kind.review': 'Review',
            'kind.gate': 'Gate',
            'line.where': 'Flow {flow}, step {step}',
            'line.since': 'Waiting since {since}',
            'line.due': 'Due {due}',
            'line.answer': 'Answer: flow answer {runId} --action <id>',
            'line.resume': 'Decide: POST /api/runs/{runId}/resume (step {stepId})'
        },
        'pt-BR': {
            usage: '  flow inbox [--json] [--workspace <pasta>]',
            empty: 'Nada precisa de você agora.',
            count: '{total} aguardando você.',
            'kind.form': 'Formulário',
            'kind.review': 'Revisão',
            'kind.gate': 'Gate',
            'line.where': 'Flow {flow}, etapa {step}',
            'line.since': 'Aguardando desde {since}',
            'line.due': 'Prazo {due}',
            'line.answer': 'Responder: flow answer {runId} --action <id>',
            'line.resume': 'Decidir: POST /api/runs/{runId}/resume (etapa {stepId})'
        }
    },
    commands: { inbox: inboxCommand },
    routes: [inboxRoute]
};
