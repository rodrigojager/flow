import { registerMessages, t } from '../i18n';
import { isRecord } from '../guards';
import { panelDataNames, panelProblems, panelRecipe, panelRows, panelRunResult } from '../panels';
import type { A2uiSurface, FlowStudioBlockHandler, FlowStudioPanelConfig, FlowStudioPanelShown } from '../types';
import { validateBlockConfig } from './common';
import { readStatePath } from './store';

registerMessages('blocks', {
    en: {
        'panel.summary': 'Shows a panel of results without waiting',
        'panel.surface': 'The Panel node "{nodeId}" surface: {component}: {problem}.',
        'panel.dataUnused': 'The Panel node "{nodeId}" maps the data entry "{name}", which no component of its surface uses.',
        'panel.shown': 'Panel "{title}" shown.',
        'panel.shownFailed': 'Panel "{title}" could not be announced on every channel: {detail}'
    },
    'pt-BR': {
        'panel.summary': 'Mostra um painel de resultados sem esperar',
        'panel.surface': 'Superfície do nó Panel "{nodeId}": {component}: {problem}.',
        'panel.dataUnused': 'O nó Panel "{nodeId}" mapeia a entrada de dados "{name}", que nenhum componente da superfície usa.',
        'panel.shown': 'Painel "{title}" exibido.',
        'panel.shownFailed': 'O painel "{title}" não pôde ser anunciado em todos os canais: {detail}'
    }
});

export const PANEL_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['title', 'surface'],
    properties: {
        id: { type: 'string', minLength: 1 },
        title: { type: 'string', minLength: 1 },
        surface: {
            type: 'object', additionalProperties: false, required: ['components'],
            properties: {
                components: { type: 'array', items: { type: 'object' } },
                dataModel: { type: 'object' }
            }
        },
        data: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
        channels: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['studio', 'app'] } }
    }
};

/** Component properties whose text takes `{{placeholders}}`. */
const RESOLVED_KEYS = new Set(['title', 'label', 'text', 'description', 'placeholder']);

function resolveStrings(value: unknown, resolve: (text: string) => string, key?: string): unknown {
    if (typeof value === 'string') return key && RESOLVED_KEYS.has(key) ? resolve(value) : value;
    if (Array.isArray(value)) return value.map(item => resolveStrings(item, resolve, key));
    if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, resolveStrings(item, resolve, name)]));
    return value;
}

/** Where the panel of a node is shown: its channels, else both. */
export function panelChannels(config: Pick<FlowStudioPanelConfig, 'channels'>): Array<'studio' | 'app'> {
    return config.channels && config.channels.length ? [...config.channels] : ['studio', 'app'];
}

/**
 * Panel block: shows a dashboard surface of jgenui's base catalog, built from state rows, in the run view and the
 * packaged app, without waiting. A panel is an event (`panel.shown`), not state: a later Panel node with the same `id`
 * replaces it, and the run keeps every version. Simulation emits the same event and calls no service.
 */
export const panelBlock: FlowStudioBlockHandler = {
    type: 'panel',
    configKey: 'panel',
    configSchema: PANEL_CONFIG_SCHEMA,
    effect: 'none',
    authoring: {
        summary: 'Panel: shows a dashboard screen of catalog components (KpiCard, ChartPanel, DataTable, DashboardGrid, Section) without waiting; "data" maps data entry names to state paths of lists of objects (at most 500 rows each); components name an entry with "data"; a later Panel with the same id replaces it; channels studio and app.',
        example: {
            id: 'sales', title: 'Sales of {{input.month}}',
            surface: {
                components: [
                    { id: 'root', component: 'DashboardGrid', children: ['total', 'orders'] },
                    { id: 'total', component: 'KpiCard', label: 'Revenue', data: 'totals', field: 'revenue', span: 4 },
                    { id: 'orders', component: 'DataTable', title: 'Orders', data: 'orders', span: 8 }
                ]
            },
            data: { totals: 'sales.totals', orders: 'sales.orders' }, channels: ['studio', 'app']
        }
    },
    validate(node, issue) {
        validateBlockConfig(panelBlock, node, issue);
        const config = node.panel;
        if (!isRecord(config) || !isRecord(config.surface) || !Array.isArray(config.surface.components)) return;
        const surface = config.surface as A2uiSurface;
        const data = isRecord(config.data) ? config.data as Record<string, string> : undefined;
        for (const problem of panelProblems(panelRecipe(typeof config.title === 'string' ? config.title : node.id, surface, data))) {
            const path = problem.path.replace(/^\//, '').replace(/\//g, '.');
            issue('error', 'panel.surface', t('blocks.panel.surface', { nodeId: node.id, component: path, problem: problem.message }), `panel.${path}`);
        }
        const used = panelDataNames(surface);
        for (const name of Object.keys(data || {})) {
            if (!used.has(name)) issue('error', 'panel.data', t('blocks.panel.dataUnused', { nodeId: node.id, name }), `panel.data.${name}`);
        }
    },
    async execute(node, context, runtime) {
        const config = node.panel as FlowStudioPanelConfig;
        const resolve = (text: string): string => runtime.resolveTemplate(text, context);
        const title = resolve(config.title);
        const surface: A2uiSurface = {
            ...config.surface,
            components: (config.surface.components || []).map(component => resolveStrings(component, resolve) as Record<string, unknown>)
        } as A2uiSurface;
        const recipe = panelRecipe(title, surface, config.data);
        const rows = Object.fromEntries(Object.entries(config.data || {}).map(([name, statePath]) => [name, panelRows(readStatePath(context, statePath))]));
        const shown: FlowStudioPanelShown = {
            panelId: config.id || node.id, nodeId: node.id, title,
            recipe, run: panelRunResult(recipe, rows), channels: panelChannels(config)
        };
        runtime.emit('panel.shown', runtime.t('blocks.panel.shown', { title }), shown as unknown as Record<string, unknown>);
        if (!runtime.simulation && runtime.services.panel) {
            try {
                await runtime.services.panel.shown(runtime.runId, shown);
            } catch (error) {
                runtime.emit('node.output', runtime.t('blocks.panel.shownFailed', { title, detail: error instanceof Error ? error.message : String(error) }), { channels: shown.channels });
            }
        }
        return { context };
    }
};
