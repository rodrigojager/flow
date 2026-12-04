import { createHash } from 'node:crypto';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioBlockRuntime, FlowStudioChartConfig, FlowStudioChartFile, FlowStudioNode } from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { readStatePath, writeStatePath } from './store';
import { isRecord } from '../guards';

registerMessages('blocks', {
    en: {
        'chart.summary': 'Draws a chart from state data',
        'chart.valueRequired': 'The Chart node "{nodeId}" needs "groupBy", or "value" naming a numeric field of each row.',
        'chart.seriesNeedsGroupBy': 'The Chart node "{nodeId}" has "series" but no "groupBy"; series only split grouped rows.',
        'chart.pieSeries': 'The Chart node "{nodeId}" is a pie chart; its "series" field is ignored.',
        'chart.dataNotRows': 'The Chart node "{nodeId}" expected a list of rows at "{data}".',
        'chart.noValue': '(none)'
    },
    'pt-BR': {
        'chart.summary': 'Desenha um gráfico a partir de dados do estado',
        'chart.valueRequired': 'O nó Gráfico "{nodeId}" precisa de "groupBy", ou de "value" com o nome de um campo numérico de cada linha.',
        'chart.seriesNeedsGroupBy': 'O nó Gráfico "{nodeId}" tem "series" mas não tem "groupBy"; séries só dividem linhas agrupadas.',
        'chart.pieSeries': 'O nó Gráfico "{nodeId}" é um gráfico de pizza; o campo "series" é ignorado.',
        'chart.dataNotRows': 'O nó Gráfico "{nodeId}" esperava uma lista de linhas em "{data}".',
        'chart.noValue': '(vazio)'
    }
});

export const CHART_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['kind', 'data', 'formats', 'outputPath'],
    properties: {
        kind: { enum: ['bar', 'line', 'pie', 'area', 'table'] },
        data: { type: 'string', minLength: 1 },
        groupBy: { type: 'string', minLength: 1 },
        value: { type: 'string', minLength: 1 },
        series: { type: 'string', minLength: 1 },
        title: { type: 'string' },
        formats: { type: 'array', minItems: 1, items: { enum: ['png', 'svg', 'html'] }, uniqueItems: true },
        width: { type: 'integer', minimum: 100, maximum: 4000 },
        height: { type: 'integer', minimum: 100, maximum: 4000 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** Size of a chart whose node sets no `width` or `height`. */
export const FLOW_STUDIO_CHART_DEFAULT_SIZE = { width: 1200, height: 700 } as const;

/**
 * One aggregated value: what the chart service draws for every kind except `table` without `groupBy`.
 * `series` is present only when the node sets `series`.
 */
export interface FlowStudioChartPoint { group: string; series?: string; value: number }


function label(value: unknown): string {
    if (value === undefined || value === null || value === '') return t('blocks.chart.noValue');
    return typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function numberOf(value: unknown): number {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Aggregates rows the way the Chart block draws them. With `groupBy`, rows with the same group (and series) are
 * one point whose value is the row count (`value` absent or "count") or the sum of the numeric field `value`.
 * Without `groupBy`, each row is one point in order, labelled by its position, with the numeric field `value`.
 * Groups and series keep the order of their first row.
 */
export function aggregateChartRows(config: Pick<FlowStudioChartConfig, 'groupBy' | 'value' | 'series'>, rows: unknown[]): FlowStudioChartPoint[] {
    const counts = !config.value || config.value === 'count';
    if (!config.groupBy) {
        return rows.map((row, index) => ({ group: String(index + 1), value: counts ? 1 : numberOf(readStatePath(row, config.value as string)) }));
    }
    const points = new Map<string, FlowStudioChartPoint>();
    for (const row of rows) {
        const group = label(readStatePath(row, config.groupBy));
        const series = config.series ? label(readStatePath(row, config.series)) : undefined;
        const key = JSON.stringify([group, series ?? null]);
        const point = points.get(key) || { group, ...(series !== undefined ? { series } : {}), value: 0 };
        point.value += counts ? 1 : numberOf(readStatePath(row, config.value as string));
        points.set(key, point);
    }
    return [...points.values()];
}

/** The rows the service receives: raw records for a table without `groupBy`, aggregated points otherwise. */
function chartRows(config: FlowStudioChartConfig, rows: unknown[]): unknown[] {
    if (config.kind === 'table' && !config.groupBy) return rows.map(row => isRecord(row) ? row : { value: row });
    return aggregateChartRows(config, rows);
}

function rowsAt(node: FlowStudioNode, config: FlowStudioChartConfig, context: Record<string, unknown>, runtime: FlowStudioBlockRuntime): unknown[] {
    const value = readStatePath(context, config.data);
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) return [value];
    throw new Error(runtime.t('blocks.chart.dataNotRows', { nodeId: node.id, data: config.data }));
}

/**
 * Chart block (E5): draws the rows at `data` through `FlowStudioChartService` (ECharts SVG, resvg PNG, a
 * self-contained HTML page) and records each file as a run artifact with its digest. `outputPath` receives
 * `{ files: [{ format, path, digest, mimeType, artifactId }], png?, svg?, html?, points }`, where `png`, `svg` and
 * `html` are file paths (for Notify attachments and dialog viewers) and `points` is the number of drawn values.
 * A simulated run renders the SVG only. Simulation without a chart service writes no file and `files` is empty.
 */
export const chartBlock: FlowStudioBlockHandler = {
    type: 'chart',
    configKey: 'chart',
    configSchema: CHART_CONFIG_SCHEMA,
    effect: 'write',
    tool: {
        name: 'chart',
        description: 'Draws rows as a bar, line, area or pie chart or a table and saves the files (png by default, svg, html) as run artifacts; returns their paths. Without groupBy, value names the numeric field of each row; with groupBy, value is "count" (default) or a numeric field to sum.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['kind', 'rows'],
            properties: {
                kind: { type: 'string', enum: ['bar', 'line', 'pie', 'area', 'table'] },
                rows: { type: 'array', items: { type: 'object' } },
                groupBy: { type: 'string' },
                value: { type: 'string' },
                series: { type: 'string' },
                title: { type: 'string' },
                formats: { type: 'array', items: { type: 'string', enum: ['png', 'svg', 'html'] }, uniqueItems: true, minItems: 1 }
            }
        },
        toConfig(input, fixed) {
            const picked = pickDefined(input, ['kind', 'groupBy', 'value', 'series', 'title', 'formats']);
            return { formats: ['png'], ...picked, ...fixed, data: `${FLOW_TOOL_INPUT_PATH}.rows`, outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Chart: draws the rows at the state path `data` as a bar, line, area or pie chart or a table; groupBy groups rows, value is "count" (default) or a numeric field to sum, series splits groups into series; formats png, svg and html become run artifacts (default 1200x700); outputPath receives the file paths.',
        example: { kind: 'bar', data: 'news.fresh', groupBy: 'source', value: 'count', title: 'News by source', formats: ['png', 'html'], outputPath: 'charts.bySource' }
    },
    validate(node, issue) {
        validateBlockConfig(chartBlock, node, issue);
        const config = node.chart;
        if (!config) return;
        if (!config.groupBy && config.kind !== 'table' && (!config.value || config.value === 'count')) {
            issue('error', 'chart.value', t('blocks.chart.valueRequired', { nodeId: node.id }), 'chart.value');
        }
        if (config.series && !config.groupBy) issue('warning', 'chart.series', t('blocks.chart.seriesNeedsGroupBy', { nodeId: node.id }), 'chart.series');
        else if (config.series && config.kind === 'pie') issue('warning', 'chart.series', t('blocks.chart.pieSeries', { nodeId: node.id }), 'chart.series');
    },
    async execute(node, context, runtime) {
        const config = node.chart as FlowStudioChartConfig;
        const service = runtime.services.chart;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'chart', service: 'chart' }));
        const rows = chartRows(config, rowsAt(node, config, context, runtime));
        const spec: FlowStudioChartConfig = {
            ...config,
            width: config.width ?? FLOW_STUDIO_CHART_DEFAULT_SIZE.width,
            height: config.height ?? FLOW_STUDIO_CHART_DEFAULT_SIZE.height,
            formats: runtime.simulation ? ['svg'] : config.formats
        };
        const digest = createHash('sha256').update(JSON.stringify({ spec, rows })).digest('hex').slice(0, 16);
        const files: FlowStudioChartFile[] = await runtime.withEffect(
            'write',
            `chart:${runtime.runId}:${node.id}:${digest}`,
            async () => service ? service.render(spec, rows, runtime.runId) : []
        );
        const output: Record<string, unknown> = { files: [], points: rows.length };
        for (const file of files) {
            const name = file.path.split(/[\\/]/).pop() || `${node.id}.${file.format}`;
            const artifact = runtime.addArtifact({
                kind: 'file', name, payload: { path: file.path, format: file.format },
                uri: file.path, digest: file.digest, mimeType: file.mimeType
            });
            (output.files as unknown[]).push({ ...file, artifactId: artifact.id });
            output[file.format] = file.path;
        }
        return { context: writeStatePath(context, config.outputPath, output) };
    }
};
