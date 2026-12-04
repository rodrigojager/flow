import type { Recipe, Row, RunResult } from '@jgenui/core';
import { dialogSurfaceProblems } from './dialog/index';
import { isRecord } from './guards';
import { t } from './i18n';
import { jgenuiCore } from './jgenui';
import { panelDataNames, panelProblems, panelRecipe, panelRows, panelRunResult } from './panels';
import type {
    A2uiSurface,
    FlowStudioDialogChannel,
    FlowStudioDialogConfig,
    FlowStudioEdge,
    FlowStudioGraph,
    FlowStudioNode,
    FlowStudioToolSpec
} from './types';

/** Deepest nesting a generated screen may have, counted from its root component (the root is level 1). */
export const FLOW_SCREEN_MAX_DEPTH = 8;
/** The one action of a generated dialog. */
export const FLOW_SCREEN_SUBMIT_ACTION = 'submit';
/** Channels of a generated dialog unless the listing's `config.channels` names others. */
export const FLOW_SCREEN_DEFAULT_CHANNELS: FlowStudioDialogChannel[] = ['studio', 'app'];
/** Vertical distance between the step that asked for a screen and the node that keeps it. */
export const FLOW_KEPT_SCREEN_OFFSET_Y = 160;

/** A generated screen kept as a declared node of the graph, after the step that asked for it. */
export interface FlowKeptScreen {
    kind: 'dialog' | 'panel';
    afterNodeId: string;
    title: string;
    message?: string;
    surface: A2uiSurface;
    /** Panel: the data entry names; each becomes a state path of the same name. */
    data?: string[];
}

/** What the model gives `ask_person`. */
export interface FlowAskPersonInput {
    title: string;
    message?: string;
    surface: A2uiSurface;
}

/** What the model gives `show_panel`, after `describe` was turned into a surface. */
export interface FlowShowPanelInput {
    title: string;
    surface: A2uiSurface;
    data?: Record<string, unknown>;
}

export type FlowScreenCheck<T> = ({ ok: true } & T) | { ok: false; problems: string[] };

const SURFACE_SCHEMA = {
    type: 'object',
    required: ['components'],
    properties: {
        components: { type: 'array', items: { type: 'object' } },
        dataModel: { type: 'object' }
    }
};

const SURFACE_RULES = 'Give exactly one of "surface" and "describe". "surface" is an A2UI surface of the jgenui base catalog: '
    + '{ "components": [...], "dataModel": {...} } with one component whose id is "root" reaching every other one through '
    + '"children" or "child". Bind values only with { "@path": "/key" } and call functions only with { "@call": "name", '
    + '"args": { ... } }; declare every bound key in "dataModel" with its initial value. "describe" asks Flow to build the '
    + 'screen from a plain description instead.';

/** The specs of the screen tools `ask_person` and `show_panel` (ADR-0002): English, for the model. */
export function screenToolSpecs(): FlowStudioToolSpec[] {
    return [
        {
            name: 'ask_person',
            description: 'Asks a person a question through a form and waits for the answer, which comes back as '
                + '{ "action": "submit", "data": { ... } } with the data model as the person left it. '
                + `${SURFACE_RULES} Inputs are TextField, CheckBox, ChoicePicker, Slider and DateTimeInput; every `
                + 'ChoicePicker must set "variant": "mutuallyExclusive" for one option or "multipleSelection" for several. '
                + 'Put validation rules in an input\'s "@checks".',
            inputSchema: {
                type: 'object', additionalProperties: false, required: ['title'],
                properties: {
                    title: { type: 'string', minLength: 1, description: 'The question, short.' },
                    message: { type: 'string', description: 'More context for the person, shown under the title.' },
                    surface: SURFACE_SCHEMA,
                    describe: { type: 'string', minLength: 1, description: 'A plain description of the form to build.' }
                }
            }
        },
        {
            name: 'show_panel',
            description: 'Shows a panel of results to the person without waiting (dashboard components such as KpiCard, '
                + 'DataTable, ChartPanel, DashboardGrid, Section and Text). '
                + `${SURFACE_RULES} A component that shows rows names a data entry in its "data" property; give the rows `
                + 'of each entry in "data" as a list of objects.',
            inputSchema: {
                type: 'object', additionalProperties: false, required: ['title'],
                properties: {
                    title: { type: 'string', minLength: 1, description: 'The panel title.' },
                    surface: SURFACE_SCHEMA,
                    describe: { type: 'string', minLength: 1, description: 'A plain description of the panel to build.' },
                    data: {
                        type: 'object', description: 'Rows of each data entry the components name.',
                        additionalProperties: { type: 'array', items: { type: 'object' } }
                    }
                }
            }
        }
    ];
}

/** The ids a component reaches through `children` (a list of ids) or `child`. */
function childIds(component: Record<string, unknown>): string[] {
    const ids: string[] = [];
    if (Array.isArray(component.children)) for (const item of component.children) if (typeof item === 'string') ids.push(item);
    if (isRecord(component.children) && typeof component.children.componentId === 'string') ids.push(component.children.componentId);
    if (typeof component.child === 'string') ids.push(component.child);
    return ids;
}

/** How deep the components of a surface nest, from its `root` (or from every component nothing reaches). */
export function surfaceDepth(surface: A2uiSurface): number {
    const byId = new Map<string, Record<string, unknown>>();
    for (const component of surface.components || []) if (isRecord(component) && typeof component.id === 'string') byId.set(component.id, component);
    const reached = new Set<string>();
    for (const component of byId.values()) for (const id of childIds(component)) reached.add(id);
    const roots = byId.has('root') ? ['root'] : [...byId.keys()].filter(id => !reached.has(id));
    const depthOf = (id: string, path: Set<string>): number => {
        const component = byId.get(id);
        if (!component || path.has(id)) return 0;
        const next = new Set(path).add(id);
        return 1 + Math.max(0, ...childIds(component).map(child => depthOf(child, next)));
    };
    return Math.max(0, ...roots.map(id => depthOf(id, new Set())));
}

/** The limits every generated screen respects: components at most `defaultLimits.components`, depth at most FLOW_SCREEN_MAX_DEPTH. */
function limitProblems(surface: A2uiSurface): string[] {
    const problems: string[] = [];
    const max = jgenuiCore().defaultLimits.components;
    const count = (surface.components || []).length;
    if (count > max) problems.push(t('engine.screen.tooManyComponents', { count: String(count), max: String(max) }));
    const depth = surfaceDepth(surface);
    if (depth > FLOW_SCREEN_MAX_DEPTH) problems.push(t('engine.screen.tooDeep', { depth: String(depth), max: String(FLOW_SCREEN_MAX_DEPTH) }));
    return problems;
}

function asSurface(value: unknown): A2uiSurface | undefined {
    if (!isRecord(value) || !Array.isArray(value.components)) return undefined;
    return {
        components: value.components.filter(isRecord).map(component => JSON.parse(JSON.stringify(component)) as Record<string, unknown>),
        ...(isRecord(value.dataModel) ? { dataModel: JSON.parse(JSON.stringify(value.dataModel)) as Record<string, unknown> } : {})
    };
}

/**
 * A generated question as a dialog config: one primary action `submit`, the given channels, and an `outputPath` the
 * engine does not use (the answer goes back to the model). The surface is checked as a declared dialog's is
 * (`validateRecipe` on jgenui's base catalog, `@path`/`@call` bindings to declared keys, the `variant` rule) and
 * against the limits; the problems go back to the model.
 */
export function generatedDialog(input: { title?: unknown; message?: unknown; surface?: unknown }, channels: FlowStudioDialogChannel[] = FLOW_SCREEN_DEFAULT_CHANNELS): FlowScreenCheck<{ dialog: FlowStudioDialogConfig }> {
    const surface = asSurface(input.surface);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!surface || !title) return { ok: false, problems: [t('engine.screen.shape')] };
    const limits = limitProblems(surface);
    if (limits.length) return { ok: false, problems: limits };
    const dialog: FlowStudioDialogConfig = {
        title,
        ...(typeof input.message === 'string' && input.message.trim() ? { message: input.message } : {}),
        surface,
        actions: [{ id: FLOW_SCREEN_SUBMIT_ACTION, label: t('engine.screen.submit'), style: 'primary' }],
        channels: channels.length ? [...channels] : [...FLOW_SCREEN_DEFAULT_CHANNELS],
        outputPath: 'screens.generated'
    };
    const problems = dialogSurfaceProblems(dialog);
    if (problems.length) return { ok: false, problems: problems.map(problem => `${problem.path}: ${problem.message}`) };
    return { ok: true, dialog };
}

/**
 * A generated panel: its recipe through `panelRecipe` (each data name read from itself) and its run result through
 * `panelRunResult` over the rows the model gave; the surface is checked as a Panel node's is and against the limits.
 */
export function generatedPanel(input: { title?: unknown; surface?: unknown; data?: unknown }): FlowScreenCheck<{ recipe: Recipe; run: RunResult; data: string[] }> {
    const surface = asSurface(input.surface);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!surface || !title) return { ok: false, problems: [t('engine.screen.shape')] };
    const limits = limitProblems(surface);
    if (limits.length) return { ok: false, problems: limits };
    const given = isRecord(input.data) ? input.data : {};
    const names = Object.keys(given);
    const recipe = panelRecipe(title, surface, Object.fromEntries(names.map(name => [name, name])));
    const problems = panelProblems(recipe);
    if (problems.length) return { ok: false, problems: problems.map(problem => `${problem.path}: ${problem.message}`) };
    const rows: Record<string, Row[]> = Object.fromEntries(names.map(name => [name, panelRows(given[name])]));
    return { ok: true, recipe, run: panelRunResult(recipe, rows), data: names };
}

/** The first `kept-<n>` id the graph does not use. */
function keptNodeId(graph: FlowStudioGraph): string {
    const used = new Set(graph.nodes.map(node => node.id));
    let index = 1;
    while (used.has(`kept-${index}`)) index += 1;
    return `kept-${index}`;
}

/**
 * Inserts a generated screen as a declared node `kept-<n>` after `afterNodeId`: the step's edges and `next` move to the
 * new node, which sits 160 px below it. A dialog becomes a Dialog node on `studio` and `app` with the `submit` action
 * and `outputPath` `screens.<node id>`; a panel becomes a Panel node whose data names read state paths of the same name.
 * The surface and its data model are copied as validated. The graph given is not changed.
 */
export function keepScreen(graph: FlowStudioGraph, screen: FlowKeptScreen): { graph: FlowStudioGraph; nodeId: string } {
    const after = graph.nodes.find(node => node.id === screen.afterNodeId);
    if (!after) throw new Error(t('engine.screen.keepNodeUnknown', { nodeId: screen.afterNodeId }));
    const nodeId = keptNodeId(graph);
    const surface = JSON.parse(JSON.stringify(screen.surface)) as A2uiSurface;
    // A Panel node refuses data names its components do not use, so only the used ones are kept.
    const used = panelDataNames(surface);
    const keptNames = (screen.data || []).filter(name => used.has(name));
    const position = after.position ? { x: after.position.x, y: after.position.y + FLOW_KEPT_SCREEN_OFFSET_Y } : undefined;
    const kept: FlowStudioNode = screen.kind === 'dialog'
        ? {
            id: nodeId, type: 'dialog', label: screen.title,
            dialog: {
                title: screen.title,
                ...(screen.message ? { message: screen.message } : {}),
                surface,
                actions: [{ id: FLOW_SCREEN_SUBMIT_ACTION, label: t('engine.screen.submit'), style: 'primary' }],
                channels: [...FLOW_SCREEN_DEFAULT_CHANNELS],
                outputPath: `screens.${nodeId}`
            }
        }
        : {
            id: nodeId, type: 'panel', label: screen.title,
            panel: {
                title: screen.title,
                surface,
                ...(keptNames.length ? { data: Object.fromEntries(keptNames.map(name => [name, name])) } : {})
            }
        };
    if (position) kept.position = position;
    if (after.next) kept.next = after.next;
    const nodes = graph.nodes.map(node => node.id === after.id
        ? { ...node, ...(after.next ? { next: nodeId } : {}) }
        : node);
    nodes.push(kept);
    const edges: FlowStudioEdge[] = graph.edges.map(edge => edge.from === after.id ? { ...edge, from: nodeId } : edge);
    if (!after.next) edges.push({ id: `${after.id}-${nodeId}`, from: after.id, to: nodeId });
    return { graph: { ...graph, nodes, edges }, nodeId };
}
