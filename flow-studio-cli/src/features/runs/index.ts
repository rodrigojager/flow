import path from 'node:path';
import { parseArgs } from 'node:util';
import { t, type FlowStudioRunStatus } from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { FlowStudioFileRunStore } from '../../run-store';
import {
    FLOW_RUN_ORIGINS, FLOW_RUN_STATUSES, queryRunSummaries,
    type FlowRunOrigin, type FlowRunSummary, type FlowRunSummaryPage, type FlowRunSummaryQuery
} from '../../run-summary';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';

/** The filters of the route and the command, by their route parameter names; every value is text. */
interface FlowRunListFilters {
    status?: string;
    flow?: string;
    origin?: string;
    from?: string;
    to?: string;
    q?: string;
    limit?: string;
    cursor?: string;
}

/** Turns the filters into a query; an unknown status, origin, time or limit throws a message for the caller. */
export function parseRunListFilters(filters: FlowRunListFilters): FlowRunSummaryQuery {
    const query: FlowRunSummaryQuery = {};
    const statuses = (filters.status || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
    for (const status of statuses) {
        if (!FLOW_RUN_STATUSES.includes(status as FlowStudioRunStatus)) throw new Error(t('runs.list.invalidStatus', { value: status, allowed: FLOW_RUN_STATUSES.join(', ') }));
    }
    if (statuses.length) query.status = statuses as FlowStudioRunStatus[];
    if (filters.flow?.trim()) query.flowId = filters.flow.trim();
    if (filters.origin?.trim()) {
        const origin = filters.origin.trim().toLowerCase();
        if (!FLOW_RUN_ORIGINS.includes(origin as FlowRunOrigin['kind'])) throw new Error(t('runs.list.invalidOrigin', { value: origin, allowed: FLOW_RUN_ORIGINS.join(', ') }));
        query.origin = origin as FlowRunOrigin['kind'];
    }
    for (const key of ['from', 'to'] as const) {
        const value = filters[key]?.trim();
        if (!value) continue;
        if (!Number.isFinite(Date.parse(value))) throw new Error(t('runs.list.invalidTime', { option: key, value }));
        query[key] = value;
    }
    if (filters.q?.trim()) query.text = filters.q.trim();
    if (filters.limit?.trim()) {
        const limit = Number(filters.limit);
        if (!Number.isFinite(limit)) throw new Error(t('runs.list.invalidLimit', { value: filters.limit }));
        query.limit = limit;
    }
    if (filters.cursor?.trim()) query.cursor = filters.cursor.trim();
    return query;
}

/** `GET /api/run-summaries`: one page of run summaries with the counts per status. */
const runSummariesRoute: FlowRouteHandler = async ({ method, pathname, parsed, manager, sendJson }) => {
    if (pathname !== '/api/run-summaries' || method !== 'GET') return false;
    const param = (name: string): string | undefined => parsed.searchParams.get(name) ?? undefined;
    let page: FlowRunSummaryPage;
    try {
        const query = parseRunListFilters({
            status: parsed.searchParams.getAll('status').join(','), flow: param('flow'), origin: param('origin'),
            from: param('from'), to: param('to'), q: param('q'), limit: param('limit'), cursor: param('cursor')
        });
        page = queryRunSummaries(await manager.store.listSummaries(), query);
    } catch (error) {
        sendJson(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        return true;
    }
    sendJson(200, { ok: true, ...page });
    return true;
};

/** `flow runs`: the same page as the route, read from the workspace's run store without a server. */
const runsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'runs');
    const { values } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: {
            status: { type: 'string', multiple: true }, flow: { type: 'string' }, origin: { type: 'string' },
            from: { type: 'string' }, to: { type: 'string' }, search: { type: 'string' },
            limit: { type: 'string' }, cursor: { type: 'string' }, json: { type: 'boolean' }
        },
        strict: false,
        allowPositionals: true
    });
    const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
    const statuses = Array.isArray(values.status) ? values.status.filter((item): item is string => typeof item === 'string') : [];
    const query = parseRunListFilters({
        status: statuses.join(','), flow: text(values.flow), origin: text(values.origin), from: text(values.from),
        to: text(values.to), q: text(values.search), limit: text(values.limit), cursor: text(values.cursor)
    });
    const workspaceRoot = path.resolve(ctx.workspaceRoot);
    const store = new FlowStudioFileRunStore(path.join(workspaceRoot, '.flow-studio', 'runs'));
    const page = queryRunSummaries(await store.listSummaries(), query);
    if (values.json === true || ctx.options.json) printJson({ ok: true, ...page });
    else print(formatRunsTable(page).join('\n'));
};

function formatRunsTable(page: FlowRunSummaryPage): string[] {
    const counts = FLOW_RUN_STATUSES.map(status => `${t(`runs.status.${status}`)} ${page.counts[status]}`).join('  ');
    if (!page.runs.length) return [counts, t('runs.list.empty')];
    const header = ['status', 'started', 'flow', 'runId', 'steps', 'duration', 'cost', 'origin'].map(key => t(`runs.column.${key}`));
    const rows = page.runs.map(run => [
        t(`runs.status.${run.status}`) + (run.waiting ? ` (${run.waiting.title})` : ''),
        run.startedAt.replace('T', ' ').slice(0, 19),
        run.flowName,
        run.runId,
        `${run.stepsDone}/${run.stepsTotal}`,
        formatDuration(run.durationMs),
        `$${run.costUsd.toFixed(4)}`,
        originText(run)
    ]);
    const widths = header.map((title, column) => Math.max(title.length, ...rows.map(row => row[column].length)));
    const line = (cells: string[]): string => cells.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd();
    const lines = [counts, '', line(header), ...rows.flatMap((row, index) => {
        const error = page.runs[index].error;
        return error ? [line(row), `  ${t('runs.list.errorLine', { error })}`] : [line(row)];
    })];
    lines.push('', t('runs.list.shown', { shown: String(page.runs.length), total: String(page.total) }));
    if (page.nextCursor) lines.push(t('runs.list.next', { cursor: page.nextCursor }));
    return lines;
}

/** `<kind> <name>`, then the event summary and the test mark when the run has them. */
function originText(run: FlowRunSummary): string {
    const origin = run.origin;
    if (origin.kind === 'manual' || origin.kind === 'api') return t(`runs.origin.${origin.kind}`);
    let text = t(`runs.origin.${origin.kind}`, { name: origin.name });
    if (origin.test) text = t('runs.origin.test', { origin: text });
    return origin.event ? t('runs.origin.event', { origin: text, event: origin.event }) : text;
}

function formatDuration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * `flow runs` and `GET /api/run-summaries`: the runs list as summaries. Its messages share the namespace `runs`
 * with the run manager's (`src/messages/runs.ts`); its keys sit under `usage`, `list`, `column`, `status` and `origin`.
 */
export const runsFeature: FlowFeature = {
    id: 'runs',
    messages: {
        en: {
            usage: '  flow runs [--status running,waiting,completed,failed,cancelled] [--flow <id>] [--origin manual|api|failure|schedule|webhook|folder|run|email|git|logon|telegram] [--from <iso>] [--to <iso>] [--search <text>] [--limit 50] [--cursor <c>] [--json] [--workspace <folder>]',
            'list.invalidStatus': 'Unknown run status "{value}"; use one of: {allowed}.',
            'list.invalidOrigin': 'Unknown run origin "{value}"; use one of: {allowed}.',
            'list.invalidTime': 'The time "{value}" of --{option} is not a valid ISO time.',
            'list.invalidLimit': 'The page size "{value}" is not a number.',
            'list.invalidCursor': 'The page cursor is not valid; ask for the first page again.',
            'list.empty': 'No runs match.',
            'list.errorLine': 'error: {error}',
            'list.shown': '{shown} of {total} runs.',
            'list.next': 'Next page: --cursor {cursor}',
            'column.status': 'Status',
            'column.started': 'Started',
            'column.flow': 'Flow',
            'column.runId': 'Run',
            'column.steps': 'Steps',
            'column.duration': 'Duration',
            'column.cost': 'Cost',
            'column.origin': 'Origin',
            'status.running': 'Running',
            'status.waiting': 'Waiting',
            'status.completed': 'Completed',
            'status.failed': 'Failed',
            'status.cancelled': 'Cancelled',
            'origin.manual': 'Manual',
            'origin.schedule': 'Schedule {name}',
            'origin.api': 'API',
            'origin.failure': 'On failure {name}',
            'origin.webhook': 'Webhook {name}',
            'origin.folder': 'Folder {name}',
            'origin.run': 'Run finished {name}',
            'origin.email': 'E-mail {name}',
            'origin.git': 'Git {name}',
            'origin.logon': 'Logon {name}',
            'origin.telegram': 'Telegram {name}',
            'origin.event': '{origin}: {event}',
            'origin.test': '{origin} (test)'
        },
        'pt-BR': {
            usage: '  flow runs [--status running,waiting,completed,failed,cancelled] [--flow <id>] [--origin manual|api|failure|schedule|webhook|folder|run|email|git|logon|telegram] [--from <iso>] [--to <iso>] [--search <texto>] [--limit 50] [--cursor <c>] [--json] [--workspace <pasta>]',
            'list.invalidStatus': 'Status de execução desconhecido "{value}"; use um destes: {allowed}.',
            'list.invalidOrigin': 'Origem de execução desconhecida "{value}"; use uma destas: {allowed}.',
            'list.invalidTime': 'O horário "{value}" de --{option} não é um horário ISO válido.',
            'list.invalidLimit': 'O tamanho de página "{value}" não é um número.',
            'list.invalidCursor': 'O cursor de página não é válido; peça a primeira página de novo.',
            'list.empty': 'Nenhuma execução corresponde.',
            'list.errorLine': 'erro: {error}',
            'list.shown': '{shown} de {total} execuções.',
            'list.next': 'Próxima página: --cursor {cursor}',
            'column.status': 'Status',
            'column.started': 'Início',
            'column.flow': 'Flow',
            'column.runId': 'Execução',
            'column.steps': 'Etapas',
            'column.duration': 'Duração',
            'column.cost': 'Custo',
            'column.origin': 'Origem',
            'status.running': 'Em execução',
            'status.waiting': 'Aguardando',
            'status.completed': 'Concluída',
            'status.failed': 'Falhou',
            'status.cancelled': 'Cancelada',
            'origin.manual': 'Manual',
            'origin.schedule': 'Agendamento {name}',
            'origin.api': 'API',
            'origin.failure': 'Em caso de falha {name}',
            'origin.webhook': 'Webhook {name}',
            'origin.folder': 'Pasta {name}',
            'origin.run': 'Execução terminada {name}',
            'origin.email': 'E-mail {name}',
            'origin.git': 'Git {name}',
            'origin.logon': 'Logon {name}',
            'origin.telegram': 'Telegram {name}',
            'origin.event': '{origin}: {event}',
            'origin.test': '{origin} (teste)'
        }
    },
    commands: { runs: runsCommand },
    routes: [runSummariesRoute]
};
