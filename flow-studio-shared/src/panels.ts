import type { DataEntry, Recipe, Row, RunResult } from '@jgenui/core';
import { isRecord } from './guards';
import { jgenuiCatalog, jgenuiCore } from './jgenui';
import type { A2uiSurface, FlowStudioPanelShown, FlowStudioRunEvent } from './types';

/** The data source every panel entry names: rows come from the run's state, never from a query. */
export const FLOW_PANEL_SOURCE = 'flow-state';
/** Rows one panel data entry keeps; more are cut and the entry is marked truncated. */
export const FLOW_PANEL_MAX_ROWS = 500;

/** Component properties that name a data entry of the recipe (DataTable, ChartPanel, KpiCard). */
const DATA_ENTRY_PROPS = ['data', 'compareData'];

/**
 * A panel as a jgenui recipe of kind `dashboard` on jgenui's base catalog (`jgenui-base@0.1.0`): one data entry per
 * `data` name, read from the state path it maps to.
 */
export function panelRecipe(title: string, surface: A2uiSurface, data?: Record<string, string>): Recipe {
    const entries = Object.entries(data || {});
    return {
        jgenui: 1,
        kind: 'dashboard',
        catalog: jgenuiCore().catalogRef(jgenuiCatalog().baseCatalog),
        title,
        ...(entries.length ? {
            data: Object.fromEntries(entries.map(([name, statePath]): [string, DataEntry] => [name, {
                source: FLOW_PANEL_SOURCE, query: { language: 'state-path', text: statePath }
            }]))
        } : {}),
        surface: {
            components: (surface.components || []) as Recipe['surface']['components'],
            ...(surface.dataModel ? { dataModel: surface.dataModel } : {})
        }
    };
}

/** The rows a state value gives: a list keeps its objects, an object is one row, anything else gives none. */
export function panelRows(value: unknown): Row[] {
    if (Array.isArray(value)) return value.filter(isRecord) as Row[];
    if (isRecord(value)) return [value as Row];
    return [];
}

/** Runs each data entry of a panel recipe over the rows read for it, cut at `FLOW_PANEL_MAX_ROWS`. */
export function panelRunResult(recipe: Recipe, rows: Record<string, Row[]>, now = new Date()): RunResult {
    const core = jgenuiCore();
    const params = core.resolveParams(recipe);
    const ctx = {
        params, now, operations: core.createOperationRegistry(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    };
    const data: RunResult['data'] = {};
    for (const [name, entry] of Object.entries(recipe.data || {})) {
        const all = rows[name] || [];
        const fetched = { result: all.slice(0, FLOW_PANEL_MAX_ROWS), truncated: all.length > FLOW_PANEL_MAX_ROWS };
        data[name] = core.runEntry(entry, fetched, undefined, ctx);
    }
    return { data, params };
}

/** Problems of a panel recipe: `validateRecipe` on the base catalog, without the text stage. */
export function panelProblems(recipe: Recipe): Array<{ path: string; message: string }> {
    return jgenuiCore().validateRecipe(recipe, { catalog: jgenuiCatalog().baseCatalog })
        .filter(problem => problem.stage !== 'text')
        .map(problem => ({ path: problem.path, message: problem.message }));
}

/** The data entry names the components of a surface use. */
export function panelDataNames(surface: A2uiSurface): Set<string> {
    const names = new Set<string>();
    for (const component of surface.components || []) {
        if (!isRecord(component)) continue;
        for (const prop of DATA_ENTRY_PROPS) if (typeof component[prop] === 'string') names.add(component[prop] as string);
    }
    return names;
}

/** The panels of a run: the last `panel.shown` per `panelId`, newest first. */
export function latestPanels(events: readonly Pick<FlowStudioRunEvent, 'kind' | 'detail'>[]): FlowStudioPanelShown[] {
    const byId = new Map<string, FlowStudioPanelShown>();
    for (const event of events) {
        if (event.kind !== 'panel.shown' || !isRecord(event.detail) || typeof event.detail.panelId !== 'string') continue;
        byId.delete(event.detail.panelId);
        byId.set(event.detail.panelId, event.detail as unknown as FlowStudioPanelShown);
    }
    return [...byId.values()].reverse();
}
