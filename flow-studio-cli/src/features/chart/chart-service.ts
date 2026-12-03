import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type * as Echarts from 'echarts';
import type * as ResvgWasm from '@resvg/resvg-wasm';
import { isSea } from '../../sea';
import { t, type FlowStudioChartConfig, type FlowStudioChartFile, type FlowStudioChartPoint, type FlowStudioChartService } from 'flow-studio-shared';

/** Colors of a chart; the values follow the Studio's light and dark tokens. */
export interface FlowChartPalette { background: string; text: string; muted: string; grid: string; series: string[] }

export const FLOW_CHART_PALETTES: Readonly<Record<'light' | 'dark', FlowChartPalette>> = {
    light: {
        background: '#ffffff', text: '#1f2937', muted: '#6b7280', grid: '#e5e7eb',
        series: ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d']
    },
    dark: {
        background: '#0f172a', text: '#e2e8f0', muted: '#94a3b8', grid: '#334155',
        series: ['#60a5fa', '#4ade80', '#fbbf24', '#f87171', '#a78bfa', '#22d3ee', '#f472b6', '#a3e635']
    }
};

/** Font embedded in SVG and PNG output; resvg has no system fonts, so the font file is always given to it. */
const CHART_FONT_FAMILY = 'DejaVu Sans';

/**
 * Files the chart service reads at run time. Inside the packaged executable (Node SEA) they are assets under
 * `seaKey` (P2 adds them to the asset list); otherwise they are read from node_modules.
 */
export const FLOW_CHART_ASSETS = {
    wasm: { seaKey: 'resvg.wasm', module: '@resvg/resvg-wasm/index_bg.wasm' },
    font: { seaKey: 'chart-font.ttf', module: 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf' },
    echarts: { seaKey: 'echarts.min.js', module: 'echarts/dist/echarts.min.js' }
} as const;

type ChartAsset = typeof FLOW_CHART_ASSETS[keyof typeof FLOW_CHART_ASSETS];

const assetCache = new Map<string, Promise<Buffer>>();


/** Reads an asset once per process; node_modules paths are resolved only outside the SEA (the bundle has no require.resolve). */
export function readChartAsset(asset: ChartAsset): Promise<Buffer> {
    let cached = assetCache.get(asset.seaKey);
    if (!cached) {
        cached = isSea()
            ? Promise.resolve(Buffer.from((require('node:sea') as { getAsset(key: string): ArrayBuffer }).getAsset(asset.seaKey)))
            : readFile(require.resolve(asset.module));
        cached.catch(() => assetCache.delete(asset.seaKey));
        assetCache.set(asset.seaKey, cached);
    }
    return cached;
}

/** resvg's WebAssembly bindings, loaded on the first render so that starting the CLI does not load them. */
function resvgWasm(): typeof ResvgWasm {
    return require('@resvg/resvg-wasm') as typeof ResvgWasm;
}

let wasmReady: Promise<void> | undefined;

/** resvg's WebAssembly module may be initialized only once per process. */
export function ensureWasm(): Promise<void> {
    if (!wasmReady) {
        wasmReady = readChartAsset(FLOW_CHART_ASSETS.wasm).then(bytes => resvgWasm().initWasm(new Uint8Array(bytes)));
        wasmReady.catch(() => { wasmReady = undefined; });
    }
    return wasmReady;
}

const MIME_TYPES: Record<FlowStudioChartFile['format'], string> = { png: 'image/png', svg: 'image/svg+xml', html: 'text/html' };

const isPoint = (row: unknown): row is FlowStudioChartPoint => Boolean(row) && typeof row === 'object' && typeof (row as FlowStudioChartPoint).group === 'string' && typeof (row as FlowStudioChartPoint).value === 'number';

function unique(values: string[]): string[] {
    return [...new Set(values)];
}

/** The ECharts option of a bar, line, area or pie chart; colors and fonts are applied by `themed`. */
export function chartOption(spec: FlowStudioChartConfig, points: FlowStudioChartPoint[]): Record<string, unknown> {
    const title = spec.title ? { text: spec.title, left: 'center', top: 16 } : undefined;
    if (spec.kind === 'pie') {
        const totals = new Map<string, number>();
        for (const point of points) totals.set(point.group, (totals.get(point.group) || 0) + point.value);
        return {
            animation: false, title,
            legend: { type: 'scroll', bottom: 12 },
            tooltip: { trigger: 'item' },
            series: [{ type: 'pie', radius: ['0%', '62%'], center: ['50%', '52%'], data: [...totals].map(([name, value]) => ({ name, value })), label: { formatter: '{b}: {c}' } }]
        };
    }
    const groups = unique(points.map(point => point.group));
    const seriesNames = unique(points.map(point => point.series ?? spec.value ?? 'count'));
    const series = seriesNames.map(name => ({
        name,
        type: spec.kind === 'bar' ? 'bar' : 'line',
        ...(spec.kind === 'area' ? { areaStyle: { opacity: 0.35 } } : {}),
        ...(spec.kind !== 'bar' ? { smooth: false, symbolSize: 6 } : {}),
        data: groups.map(group => points.filter(point => point.group === group && (point.series ?? spec.value ?? 'count') === name).reduce((sum, point) => sum + point.value, 0))
    }));
    return {
        animation: false, title,
        ...(seriesNames.length > 1 ? { legend: { type: 'scroll', top: spec.title ? 52 : 16 } } : {}),
        tooltip: { trigger: 'axis' },
        grid: { left: 64, right: 40, top: spec.title || seriesNames.length > 1 ? 96 : 48, bottom: 72, containLabel: true },
        xAxis: { type: 'category', data: groups, boundaryGap: spec.kind === 'bar', axisLabel: { interval: 0, rotate: groups.length > 8 ? 30 : 0 } },
        yAxis: { type: 'value' },
        series
    };
}

/** Adds palette colors and the font family to an option. */
function themed(option: Record<string, unknown>, palette: FlowChartPalette, fontFamily: string): Record<string, unknown> {
    const axis = { axisLine: { lineStyle: { color: palette.muted } }, axisLabel: { color: palette.text }, splitLine: { lineStyle: { color: palette.grid } } };
    return {
        ...option,
        backgroundColor: palette.background,
        color: palette.series,
        textStyle: { color: palette.text, fontFamily },
        ...(option.title ? { title: { ...(option.title as object), textStyle: { color: palette.text, fontFamily, fontSize: 22 } } } : {}),
        ...(option.legend ? { legend: { ...(option.legend as object), textStyle: { color: palette.text, fontFamily } } } : {}),
        ...(option.xAxis ? { xAxis: { ...(option.xAxis as object), ...axis, axisLabel: { ...((option.xAxis as { axisLabel?: object }).axisLabel), color: palette.text } } } : {}),
        ...(option.yAxis ? { yAxis: { ...(option.yAxis as object), ...axis } } : {})
    };
}

function escapeXml(text: string): string {
    return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
}

function cellText(value: unknown): string {
    if (value === undefined || value === null) return '';
    const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** Columns and cell texts of a table chart: the point fields, or the keys of the raw records in first-seen order. */
export function tableCells(rows: unknown[]): { columns: string[]; cells: string[][] } {
    const records = rows.map(row => row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : { value: row });
    const columns = unique(records.flatMap(record => Object.keys(record))).slice(0, 12);
    return { columns, cells: records.map(record => columns.map(column => cellText(record[column]))) };
}

/** A table chart as SVG; rows that do not fit the height are summarized in a last line. */
function tableSvg(spec: FlowStudioChartConfig, rows: unknown[], palette: FlowChartPalette, width: number, height: number): string {
    const { columns, cells } = tableCells(rows);
    const rowHeight = 32;
    const top = spec.title ? 64 : 16;
    const columnWidth = (width - 32) / Math.max(columns.length, 1);
    const fit = Math.max(0, Math.floor((height - top - rowHeight - 16) / rowHeight) - 1);
    const shown = cells.length > fit + 1 ? cells.slice(0, fit) : cells;
    const font = `font-family="${CHART_FONT_FAMILY}" font-size="15"`;
    const parts = [`<rect width="${width}" height="${height}" fill="${palette.background}"/>`];
    if (spec.title) parts.push(`<text x="${width / 2}" y="40" text-anchor="middle" ${font} font-size="22" fill="${palette.text}">${escapeXml(spec.title)}</text>`);
    const line = (cellsOfRow: string[], y: number, weight: string, color: string) => cellsOfRow.map((cell, index) =>
        `<text x="${16 + index * columnWidth + 8}" y="${y + 21}" ${font} font-weight="${weight}" fill="${color}">${escapeXml(cell)}</text>`).join('');
    parts.push(`<rect x="16" y="${top}" width="${width - 32}" height="${rowHeight}" fill="${palette.grid}"/>`, line(columns, top, 'bold', palette.text));
    shown.forEach((row, index) => {
        const y = top + rowHeight * (index + 1);
        parts.push(`<line x1="16" x2="${width - 16}" y1="${y + rowHeight}" y2="${y + rowHeight}" stroke="${palette.grid}"/>`, line(row, y, 'normal', palette.text));
    });
    if (shown.length < cells.length) {
        const y = top + rowHeight * (shown.length + 1);
        parts.push(`<text x="24" y="${y + 21}" ${font} fill="${palette.muted}">${escapeXml(t('chart.moreRows', { count: cells.length - shown.length }))}</text>`);
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
}

function chartSvg(spec: FlowStudioChartConfig, rows: unknown[], width: number, height: number): string {
    const palette = FLOW_CHART_PALETTES.light;
    if (spec.kind === 'table') return tableSvg(spec, rows, palette, width, height);
    const echarts = require('echarts') as typeof Echarts;
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
    try {
        chart.setOption(themed(chartOption(spec, rows.filter(isPoint)), palette, CHART_FONT_FAMILY));
        return chart.renderToSVGString();
    } finally {
        chart.dispose();
    }
}

async function chartPng(svg: string, width: number): Promise<Buffer> {
    await ensureWasm();
    const font = await readChartAsset(FLOW_CHART_ASSETS.font);
    const resvg = new (resvgWasm().Resvg)(svg, {
        fitTo: { mode: 'width', value: width },
        font: { loadSystemFonts: false, fontBuffers: [new Uint8Array(font)], defaultFontFamily: CHART_FONT_FAMILY, sansSerifFamily: CHART_FONT_FAMILY }
    });
    try {
        return Buffer.from(resvg.render().asPng());
    } finally {
        resvg.free();
    }
}

const BACKSLASH = String.fromCharCode(92);

/** JSON that is safe inside an inline <script>: every "<" becomes its JSON unicode escape. */
function scriptJson(value: unknown): string {
    return JSON.stringify(value).split('<').join(`${BACKSLASH}u003c`);
}

function tableHtml(rows: unknown[]): string {
    const { columns, cells } = tableCells(rows);
    const head = columns.map(column => `<th>${escapeXml(column)}</th>`).join('');
    const body = cells.map(row => `<tr>${row.map(cell => `<td>${escapeXml(cell)}</td>`).join('')}</tr>`).join('');
    return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * A self-contained page: ECharts is inlined with the option, so the file opens offline. It follows the viewer's
 * light or dark preference with the Studio palettes.
 */
async function chartHtml(spec: FlowStudioChartConfig, rows: unknown[], width: number, height: number): Promise<string> {
    const title = escapeXml(spec.title || t('chart.untitled'));
    const style = `:root{color-scheme:light dark}body{margin:0;font-family:system-ui,sans-serif;background:${FLOW_CHART_PALETTES.light.background};color:${FLOW_CHART_PALETTES.light.text}}`
        + `@media (prefers-color-scheme:dark){body{background:${FLOW_CHART_PALETTES.dark.background};color:${FLOW_CHART_PALETTES.dark.text}}th{background:${FLOW_CHART_PALETTES.dark.grid}!important}}`
        + `#chart{width:100%;max-width:${width}px;height:${height}px;margin:0 auto}h1{font-size:22px;text-align:center}`
        + `table{border-collapse:collapse;margin:16px auto}th,td{padding:6px 12px;border-bottom:1px solid ${FLOW_CHART_PALETTES.light.grid};text-align:left}th{background:${FLOW_CHART_PALETTES.light.grid}}`;
    if (spec.kind === 'table') {
        return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${style}</style></head><body>${spec.title ? `<h1>${title}</h1>` : ''}${tableHtml(rows)}</body></html>`;
    }
    const library = (await readChartAsset(FLOW_CHART_ASSETS.echarts)).toString('utf8').replace(/<\/script/gi, `<${BACKSLASH}/script`);
    const option = chartOption(spec, rows.filter(isPoint));
    const themes = Object.fromEntries(Object.entries(FLOW_CHART_PALETTES).map(([name, palette]) => [name, themed(option, palette, 'system-ui, sans-serif')]));
    const boot = `(function(){var themes=${scriptJson(themes)};var chart=echarts.init(document.getElementById('chart'));`
        + `var query=window.matchMedia('(prefers-color-scheme: dark)');function draw(){chart.setOption(themes[query.matches?'dark':'light'],true);}`
        + `draw();if(query.addEventListener)query.addEventListener('change',draw);window.addEventListener('resize',function(){chart.resize();});})();`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${style}</style>`
        + `<script>${library}</script></head><body><div id="chart"></div><script>${boot}</script></body></html>`;
}

function safeFileName(name: string): string {
    return name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'run';
}

export interface FlowStudioEChartsChartServiceOptions { workspaceRoot: string }

/**
 * `FlowStudioChartService` on ECharts server-side rendering: SVG from ECharts, PNG from that SVG through resvg
 * WebAssembly with an embedded font, HTML as a self-contained ECharts page. `rows` are the points the Chart block
 * aggregated (raw records for a table without groupBy). Files go to `<workspace>/.flow-studio/artifacts/<runId>/`,
 * named after a digest of the spec and rows so a retried node writes the same files.
 */
export class FlowStudioEChartsChartService implements FlowStudioChartService {
    constructor(private readonly options: FlowStudioEChartsChartServiceOptions) {}

    artifactDir(runId: string): string {
        return path.join(this.options.workspaceRoot, '.flow-studio', 'artifacts', safeFileName(runId));
    }

    async render(spec: FlowStudioChartConfig, rows: unknown[], runId: string): Promise<FlowStudioChartFile[]> {
        const width = spec.width ?? 1200;
        const height = spec.height ?? 700;
        const baseName = `chart-${createHash('sha256').update(JSON.stringify({ spec: { ...spec, formats: [] }, rows })).digest('hex').slice(0, 12)}`;
        const directory = this.artifactDir(runId);
        await mkdir(directory, { recursive: true });
        const svg = spec.formats.some(format => format !== 'html') ? chartSvg(spec, rows, width, height) : '';
        const files: FlowStudioChartFile[] = [];
        for (const format of spec.formats) {
            const content = format === 'svg' ? Buffer.from(svg, 'utf8')
                : format === 'png' ? await chartPng(svg, width)
                    : Buffer.from(await chartHtml(spec, rows, width, height), 'utf8');
            const file = path.join(directory, `${baseName}.${format}`);
            await writeFile(file, content);
            files.push({ format, path: file, digest: createHash('sha256').update(content).digest('hex'), mimeType: MIME_TYPES[format] });
        }
        return files;
    }
}
