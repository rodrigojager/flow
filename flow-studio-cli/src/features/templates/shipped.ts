import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { applyGraphRules, flowStudioInputKind, t, type FlowStudioGraph, type FlowStudioInputKind } from 'flow-studio-shared';

/** The shipped templates, in the order the Flows home lists them; each is `templates/<id>.graph.json` of the CLI package. */
export const FLOW_TEMPLATE_IDS = ['news-monitor', 'pdf-study-notes', 'code-change-review'] as const;
export type FlowTemplateId = typeof FLOW_TEMPLATE_IDS[number];

/** `src/features/templates` and `lib/features/templates` both sit three levels below the package root. */
export const FLOW_TEMPLATES_DIR = path.resolve(__dirname, '..', '..', '..', 'templates');

/** The icon (a name of the Studio icon set) and the tags each shipped template is listed with. */
export const SHIPPED_TEMPLATE_META: Record<FlowTemplateId, { icon: string; tags: string[] }> = {
    'news-monitor': { icon: 'newspaper', tags: ['news', 'schedule'] },
    'pdf-study-notes': { icon: 'book', tags: ['study', 'pdf'] },
    'code-change-review': { icon: 'code', tags: ['code', 'review'] }
};

export interface FlowTemplateSummary {
    id: FlowTemplateId;
    name: string;
    description: string;
    inputKind: FlowStudioInputKind;
    scheduled: boolean;
    tags: string[];
    graph: FlowStudioGraph;
}

export function isFlowTemplateId(id: string | undefined): id is FlowTemplateId {
    return FLOW_TEMPLATE_IDS.includes(id as FlowTemplateId);
}

/** Replaces each `$t{key}` token of the template's strings with the message `templates.<key>` in the current locale. */
function localize(value: unknown): unknown {
    if (typeof value === 'string') return value.replace(/\$t\{([\w.-]+)\}/g, (_token, key: string) => t(`templates.${key}`));
    if (Array.isArray(value)) return value.map(localize);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, localize(item)]));
    return value;
}

/** The local IANA time zone, which a schedule created from a template uses. */
function systemTimeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/**
 * A template as a ready graph: strings in the current locale, routers with their generated conditions and every
 * schedule in `timeZone` (default: the system time zone).
 */
export function loadFlowTemplate(id: string, timeZone = systemTimeZone()): FlowStudioGraph {
    if (!isFlowTemplateId(id)) throw new Error(t('templates.unknown', { id, ids: FLOW_TEMPLATE_IDS.join(', ') }));
    const raw = JSON.parse(readFileSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`), 'utf-8')) as FlowStudioGraph;
    const graph = applyGraphRules(localize(raw) as FlowStudioGraph);
    return graph.triggers ? { ...graph, triggers: graph.triggers.map(trigger => trigger.kind === 'schedule' ? { ...trigger, schedule: { ...trigger.schedule, tz: timeZone } } : trigger) } : graph;
}

/** The summary of a graph as template listings show it. */
export function graphSummary(graph: FlowStudioGraph): Omit<FlowTemplateSummary, 'id' | 'tags'> {
    return {
        name: graph.name,
        description: graph.description || '',
        inputKind: flowStudioInputKind(graph),
        scheduled: Boolean(graph.triggers?.some(trigger => trigger.enabled)),
        graph
    };
}

export function listFlowTemplates(): FlowTemplateSummary[] {
    return FLOW_TEMPLATE_IDS.filter(id => existsSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`))).map(id => {
        const graph = loadFlowTemplate(id);
        return { id, ...graphSummary(graph), tags: graph.tags || [] };
    });
}
