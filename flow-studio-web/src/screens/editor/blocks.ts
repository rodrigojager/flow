/**
 * The palette: groups, items and the GraphSpec each item adds. Names and descriptions come from the editor bundle
 * (`editor.palette.groups.<group>`, `editor.palette.items.<item>.label|description`); default node names come from
 * the graph bundle (`graph.types.<type>`). Defaults only use fields of PLAN-graphspec.md.
 */
import type { FlowStudioGraph, FlowStudioNode, FlowStudioNodeType, FlowStudioTrigger } from 'flow-studio-shared';
import { NODE_TYPE_META, type NodeFamily } from '../../graph';
import type { IconName } from '../../design/icons';
import { t } from '../../i18n';

export interface PaletteItem {
    /** Palette item id (a node type, or a preset id). */
    id: string;
    /** The node type it adds; `trigger` adds a graph-level schedule trigger instead of a node. */
    type: FlowStudioNodeType | 'trigger';
    group: PaletteGroup;
    icon: IconName;
}

/** A node family, or `aiTasks`: the AI presets, which insert configured nodes (see `presets.ts`). */
export type PaletteGroup = NodeFamily | 'aiTasks';

export const PALETTE_GROUPS: PaletteGroup[] = ['trigger', 'flow', 'ai', 'aiTasks', 'data', 'interaction', 'logic', 'control', 'orchestration', 'context', 'actions', 'connectors'];

const item = (type: FlowStudioNodeType, id: string = type, icon: IconName = NODE_TYPE_META[type].icon): PaletteItem => ({ id, type, group: NODE_TYPE_META[type].family, icon });

export const PALETTE_ITEMS: PaletteItem[] = [
    { id: 'schedule', type: 'trigger', group: 'trigger', icon: 'clock' },
    item('input'),
    item('end'),
    item('agent'),
    item('report'),
    item('http'),
    item('rss'),
    item('store'),
    item('chart'),
    item('dialog', 'dialogForm', 'form'),
    item('dialog', 'dialogReview', 'eye'),
    item('notify'),
    item('router'),
    item('transform'),
    item('gate'),
    item('wait'),
    item('loop'),
    item('subgraph'),
    item('fork'),
    item('join'),
    item('dynamic_parallel'),
    item('tournament'),
    item('playbook'),
    item('context'),
    item('memory_write'),
    item('action'),
    item('command'),
    item('mcp'),
    item('panel'),
    item('documents'),
    item('extract'),
    item('generate_document'),
    item('knowledge'),
    item('database')
];

const preset = (id: string, icon: IconName): PaletteItem => ({ id, type: 'agent', group: 'aiTasks', icon });

/** The AI tasks group: one item per preset of `AI_PRESETS`, inserted by `createPreset`. */
export const PRESET_ITEMS: PaletteItem[] = [
    preset('summarize', 'book'),
    preset('translate', 'message'),
    preset('classify', 'layers'),
    preset('writeAndRunCode', 'code'),
    preset('browseWeb', 'globe'),
    preset('processMedia', 'film')
];

export function isPresetItem(entry: PaletteItem): boolean {
    return entry.group === 'aiTasks';
}

/** Quick types of the canvas context menu; the rest are under "More blocks". */
export const QUICK_ITEMS = ['agent', 'router', 'transform', 'gate', 'http', 'dialogForm', 'end'];

/** A block or an AI preset of the palette. */
export function paletteItem(id: string): PaletteItem | undefined {
    return PALETTE_ITEMS.find(entry => entry.id === id) ?? PRESET_ITEMS.find(entry => entry.id === id);
}

/** Lower case without accents, for accent-insensitive search. */
export function fold(text: string): string {
    return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export function itemLabel(entry: PaletteItem): string {
    return t(`editor.palette.items.${entry.id}.label`);
}

export function matchesSearch(entry: PaletteItem, query: string): boolean {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const text = fold([itemLabel(entry), t(`editor.palette.items.${entry.id}.description`), entry.type, t(`editor.palette.groups.${entry.group}`)].join(' '));
    return words.every(word => text.includes(word));
}

/** A node id not used in the graph, from a readable base. */
export function uniqueNodeId(graph: FlowStudioGraph, base: string): string {
    const clean = fold(base).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'node';
    const ids = new Set(graph.nodes.map(node => node.id));
    if (!ids.has(clean)) return clean;
    for (let index = 2; ; index += 1) if (!ids.has(`${clean}-${index}`)) return `${clean}-${index}`;
}

const reviewSurface = () => ({
    components: [
        { id: 'root', component: 'Column', children: ['comment'] },
        { id: 'comment', component: 'TextField', label: t('editor.defaults.comment'), value: { '@path': '/comment' } }
    ],
    dataModel: { comment: '' }
});

/** The config a new node of this palette item starts with. */
function defaults(entry: PaletteItem, id: string): Partial<FlowStudioNode> {
    const binding = (effort: 'medium' | 'high') => ({ providerId: 'codex', runnerId: 'codex', reasoningEffort: effort, serviceTier: 'default' as const });
    switch (entry.id) {
        case 'input': return { outputs: { request: 'flow.request' } };
        case 'agent': return { prompt: '', provider: binding('high'), rag: {} };
        case 'report': return { prompt: '', provider: binding('medium'), rag: {} };
        case 'action': return { tools: [{ id: `${id}-tool`, name: t('editor.defaults.tool'), command: '', args: [], effect: 'read', idempotencyKey: `${id}:{{flow.request}}`, requiredPermissions: ['tool:read'] }] };
        case 'command': return { command: { command: 'node', args: ['--version'], timeoutMs: 30000, effect: 'read', requiredPermissions: ['tool:read'] } };
        case 'router': return { rules: { combine: 'all', items: [{ path: 'flow.result', op: 'exists' }] }, condition: 'context?.["flow"]?.["result"] != null' };
        case 'transform': return { condition: '({ result: context.flow?.result })' };
        case 'fork': return { fork: { branches: [], join: '', maxConcurrency: 2 } };
        case 'join': return { join: { strategy: 'all', cancelRemaining: false } };
        case 'gate': return { gate: { kind: 'human', prompt: t('editor.defaults.gatePrompt'), requireEvidence: false } };
        case 'wait': return { wait: { kind: 'event', eventName: 'continue' } };
        case 'subgraph': return { subgraph: { graphId: '', input: {}, output: {}, isolated: false } };
        case 'loop': return { loop: { bodyStart: '', condition: 'false', maxIterations: 3 } };
        case 'context': return { context: { query: '', scopes: ['workspace', 'project'], maxItems: 20, maxBytes: 131072, outputPath: 'context.pack', required: false } };
        case 'memory_write': return { memoryWrite: { scope: 'workflow', candidatesFrom: 'flow.memoryCandidates', policy: 'approved-only', onEmpty: 'skip', outputPath: 'memory.writes', idempotencyKey: `${id}:{{flow.request}}` } };
        case 'playbook': return { playbook: { playbookId: 'my-playbook', input: {}, parameters: {}, output: {}, isolated: false, idempotencyKey: `${id}:{{flow.request}}` } };
        case 'dynamic_parallel': return {
            dynamicParallel: {
                itemsFrom: 'context.flow?.items || []', itemVariable: 'item', concurrency: 4, maxItems: 50, failurePolicy: 'fail_fast', joinStrategy: 'collect', outputPath: 'parallel.results',
                worker: { id: 'worker-transform', type: 'transform', label: t('editor.defaults.worker'), condition: '({ result: context.item })' }
            }
        };
        case 'tournament': return {
            tournament: {
                candidatesFrom: 'context.flow?.candidates || []', strategy: 'single_round', criteria: [], winnerCount: 1, maxComparisons: 32, tieBreaker: 'judge_again', maxTieRounds: 2, outputPath: 'tournament.result',
                judge: { id: 'judge-transform', type: 'transform', label: t('editor.defaults.judge'), condition: '({ winnerIds: [context.tournament.candidates[0].id] })' }
            }
        };
        case 'http': return { http: { method: 'GET', url: 'https://api.example.com/items', responseAs: 'json', outputPath: 'http.result' } };
        case 'rss': return { rss: { feeds: ['https://example.com/feed.xml'], maxItems: 20, sinceLastRun: true, outputPath: 'news.items' } };
        case 'store': return { store: { collection: 'items', operation: 'filterNew', key: 'link', from: 'news.items', outputPath: 'news.fresh' } };
        case 'chart': return { chart: { kind: 'bar', data: 'news.fresh', groupBy: 'source', value: 'count', formats: ['png'], outputPath: 'charts.main' } };
        case 'notify': return { notify: { channels: ['windows'], title: t('editor.defaults.notifyTitle'), body: '', when: 'always' } };
        case 'dialogForm': return {
            dialog: {
                title: t('editor.defaults.formTitle'), surface: reviewSurface(), channels: ['app', 'studio'], outputPath: 'dialog.answer',
                actions: [{ id: 'submit', label: t('editor.defaults.submit'), style: 'primary', decision: 'continue' }]
            }
        };
        case 'dialogReview': return {
            dialog: {
                title: t('editor.defaults.reviewTitle'), show: [{ kind: 'markdown', from: 'flow.result' }], surface: reviewSurface(), channels: ['app', 'studio'], outputPath: 'review.answer',
                actions: [
                    { id: 'approve', label: t('editor.defaults.approve'), style: 'primary', decision: 'continue' },
                    { id: 'redo', label: t('editor.defaults.redo'), skipValidation: true },
                    { id: 'discard', label: t('editor.defaults.discard'), style: 'danger', decision: 'fail' }
                ]
            }
        };
        case 'panel': return {
            panel: {
                title: t('editor.defaults.panelTitle'), channels: ['studio', 'app'], data: { rows: 'flow.rows' },
                surface: { components: [{ id: 'root', component: 'DataTable', data: 'rows' }], dataModel: {} }
            }
        };
        case 'documents': return { documents: { operation: 'read', path: 'inbox/document.pdf', outputPath: 'document' } };
        case 'extract': return { extract: { schema: { type: 'object', properties: { number: { type: 'string' }, total: { type: 'number' } }, required: ['number', 'total'] }, from: 'document', threshold: 0.8, outputPath: 'extracted' } };
        case 'generate_document': return { generateDocument: { format: 'pdf', template: `# ${t('editor.defaults.documentHeading')}\n\n{{flow.result}}`, target: 'reports/report.pdf', outputPath: 'report' } };
        case 'knowledge': return { knowledge: { operation: 'ask', index: 'docs', question: '{{flow.request}}', limit: 5, outputPath: 'passages' } };
        case 'database': return { database: { engine: 'sqlite', connection: { file: 'data/data.sqlite' }, statement: 'select 1 as one', rowLimit: 1000, outputPath: 'rows' } };
        case 'mcp': return { mcp: { server: 'fetch', tool: 'fetch', args: { url: '{{input.url}}' }, permission: 'network', outputPath: 'mcp.result' } };
        default: return {};
    }
}

/** A new node for a palette item (not for `trigger`), with a unique id. */
export function createNode(graph: FlowStudioGraph, entry: PaletteItem, position: { x: number; y: number }): FlowStudioNode {
    const type = entry.type as FlowStudioNodeType;
    const label = itemLabel(entry);
    const id = uniqueNodeId(graph, entry.id === type ? type.replace(/_/g, '-') : entry.id.replace(/([A-Z])/g, '-$1'));
    return { id, type, label, position, ...defaults(entry, id) };
}

export function systemTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** A new schedule trigger (hourly, enabled, real runs), with a unique id. */
export function createTrigger(graph: FlowStudioGraph): FlowStudioTrigger {
    const ids = new Set((graph.triggers ?? []).map(trigger => trigger.id));
    let index = 1;
    while (ids.has(`schedule-${index}`)) index += 1;
    return { id: `schedule-${index}`, kind: 'schedule', enabled: true, schedule: { every: '1h', tz: systemTimeZone() }, overlap: 'skip', catchUp: 'once', mode: 'real' };
}
