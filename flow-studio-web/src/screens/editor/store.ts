/**
 * Editor state: the GraphSpec being edited, its file, the selection, the last validation and 50 levels of undo.
 *
 * Every edit goes through `commit`. Edits with the same `coalesce` key in a row (typing in one field, a drag of one
 * rule) replace the last undo step instead of adding one, so undo goes back field by field, not key by key.
 */
import type { FlowStudioGraph, FlowStudioValidationResult } from '@cybervinci/flow-shared';
import { create } from 'zustand';
import { EMPTY_SELECTION, type GraphSelection } from '../../graph';

export const HISTORY_LIMIT = 50;
const COALESCE_WINDOW_MS = 1500;

export interface EditorState {
    graph?: FlowStudioGraph;
    file?: string;
    dirty: boolean;
    selection: GraphSelection;
    past: FlowStudioGraph[];
    future: FlowStudioGraph[];
    lastCoalesce?: { key: string; at: number };
    validation?: FlowStudioValidationResult;

    load(graph: FlowStudioGraph, file?: string): void;
    commit(change: (graph: FlowStudioGraph) => FlowStudioGraph, options?: { coalesce?: string; select?: GraphSelection }): void;
    select(selection: GraphSelection): void;
    undo(): void;
    redo(): void;
    markSaved(file: string): void;
    setValidation(validation: FlowStudioValidationResult | undefined): void;
}

export const useEditor = create<EditorState>((set, get) => ({
    dirty: false,
    selection: EMPTY_SELECTION,
    past: [],
    future: [],

    load(graph, file) {
        set({ graph, file, dirty: false, selection: EMPTY_SELECTION, past: [], future: [], lastCoalesce: undefined, validation: undefined });
    },

    commit(change, options = {}) {
        const { graph, past, lastCoalesce } = get();
        if (!graph) return;
        const next = change(graph);
        if (next === graph) {
            if (options.select) set({ selection: options.select });
            return;
        }
        const now = Date.now();
        const merge = Boolean(options.coalesce && lastCoalesce && lastCoalesce.key === options.coalesce && now - lastCoalesce.at < COALESCE_WINDOW_MS && past.length);
        set({
            graph: next,
            dirty: true,
            past: merge ? past : [...past, graph].slice(-HISTORY_LIMIT),
            future: [],
            lastCoalesce: options.coalesce ? { key: options.coalesce, at: now } : undefined,
            ...(options.select ? { selection: options.select } : {})
        });
    },

    select(selection) {
        set({ selection });
    },

    undo() {
        const { graph, past, future } = get();
        if (!graph || !past.length) return;
        set({ graph: past[past.length - 1], past: past.slice(0, -1), future: [graph, ...future].slice(0, HISTORY_LIMIT), dirty: true, lastCoalesce: undefined, selection: pruneSelection(past[past.length - 1], get().selection) });
    },

    redo() {
        const { graph, past, future } = get();
        if (!graph || !future.length) return;
        set({ graph: future[0], future: future.slice(1), past: [...past, graph].slice(-HISTORY_LIMIT), dirty: true, lastCoalesce: undefined, selection: pruneSelection(future[0], get().selection) });
    },

    markSaved(file) {
        set({ file, dirty: false });
    },

    setValidation(validation) {
        set({ validation });
    }
}));

/** The selection without ids that no longer exist in `graph`. */
function pruneSelection(graph: FlowStudioGraph, selection: GraphSelection): GraphSelection {
    const ids = new Set(graph.nodes.map(node => node.id));
    const triggers = new Set((graph.triggers ?? []).map(trigger => trigger.id));
    return { nodes: selection.nodes.filter(id => ids.has(id)), edges: [], triggers: selection.triggers.filter(id => triggers.has(id)) };
}
