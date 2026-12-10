/**
 * The flow editor (W3): palette, canvas, inspector, rule builder, GraphSpec editor, validation, undo and redo,
 * shortcuts and context menus. It edits one GraphSpec file (`?path=`, else the one `flow serve` was started with)
 * through the documented API. With `?draft=1` it applies the draft handed over by the Flows home (an AI proposal, a
 * template or a blank flow) on top of that file's flow as an unsaved, undoable edit, and shows what an AI or template
 * draft is for review (PAR-18). A draft is saved to a new `<name>.graph.json`, never over the file it was shown on.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FlowStudioGraph, FlowStudioValidationResult } from 'flow-studio-shared';
import { ApiError, errorText } from '../../api/client';
import { navigate } from '../../app/router';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { takeEditorDraft, type EditorDraft } from '../home/editor-draft';
import { newFlowPath } from '../home/new-flow';
import { SaveAsTemplateDialog } from '../templates/SaveAsTemplateDialog';
import { templatesApi } from '../templates/templates-api';
import { Button, Icon, Pill, Segmented } from '../../design';
import { t } from '../../i18n';
import {
    autoLayout,
    edgeKeys,
    EMPTY_SELECTION,
    findFreePosition,
    GraphCanvas,
    NODE_HEIGHT,
    NODE_WIDTH,
    withPositions,
    type CanvasMenuTarget,
    type GraphCanvasControls,
    type GraphCanvasEditing,
    type GraphSelection,
    type XY
} from '../../graph';
import { createNode, createTrigger, isPresetItem, itemLabel, paletteItem, PALETTE_ITEMS, QUICK_ITEMS } from './blocks';
import { fold } from '../../i18n/fold';
import { ContextMenu, type MenuItem } from './ContextMenu';
import type { FieldEnvironment } from './FieldControls';
import { addNode, addTrigger, connect, duplicateNode, moveNodes, removeSelection, setStart, updateNode } from './graphOps';
import { EdgeInspector, GraphInspector, NodeInspector, TriggerInspector, type NodeActions } from './Inspector';
import { Modal } from './Modal';
import { Palette } from './Palette';
import { aiPreset, createPreset, MAX_CATEGORIES, presetDefaults, presetOptionsError, SUMMARY_LENGTHS } from './aiPresets';
import { SpecDialog } from './SpecDialog';
import { useEditor } from './store';
import { ValidationDrawer } from './ValidationDrawer';
import './editor.css';

type Status = { tone: 'neutral' | 'green' | 'amber' | 'rose'; text: string };
type Menu = { x: number; y: number; target: CanvasMenuTarget; view: 'main' | 'more' };
type PresetAsk = { presetId: string; at?: XY; options: Record<string, string> };

/** The small modal of a preset with options: Summarize (length), Translate (target language), Classify (categories). */
function PresetOptionsDialog({ ask, onChange, onCancel, onInsert }: { ask: PresetAsk | undefined; onChange(options: Record<string, string>): void; onCancel(): void; onInsert(): void }) {
    const presetId = ask?.presetId ?? '';
    const options = ask?.options ?? {};
    const problem = ask ? presetOptionsError(presetId, options) : undefined;
    const footer = (
        <>
            <Button onClick={onCancel}>{t('editor.presets.cancel')}</Button>
            <Button variant="primary" icon="plus" data-testid="preset-insert" disabled={Boolean(problem)} onClick={onInsert}>{t('editor.presets.insert')}</Button>
        </>
    );
    return (
        <Modal open={Boolean(ask)} onOpenChange={open => { if (!open) onCancel(); }} title={ask ? t('editor.presets.title', { name: t(`editor.palette.items.${presetId}.label`) }) : ''} testId="preset-dialog" footer={footer}>
            <form className="fs-fields" onSubmit={event => { event.preventDefault(); if (!problem) onInsert(); }}>
                {presetId === 'summarize' ? (
                    <label className="fs-field">
                        <span className="fs-field__label">{t('editor.presets.length')}</span>
                        <select className="fs-input" data-testid="preset-length" value={options.length} onChange={event => onChange({ ...options, length: event.target.value })}>
                            {SUMMARY_LENGTHS.map(length => <option key={length} value={length}>{t(`editor.presets.lengths.${length}`)}</option>)}
                        </select>
                    </label>
                ) : null}
                {presetId === 'translate' ? (
                    <label className="fs-field">
                        <span className="fs-field__label">{t('editor.presets.language')}</span>
                        <input className="fs-input" data-testid="preset-language" value={options.language ?? ''} onChange={event => onChange({ ...options, language: event.target.value })} />
                    </label>
                ) : null}
                {presetId === 'classify' ? (
                    <label className="fs-field">
                        <span className="fs-field__label">{t('editor.presets.categories')}</span>
                        <textarea className="fs-input" data-testid="preset-categories" rows={5} value={options.categories ?? ''} onChange={event => onChange({ ...options, categories: event.target.value })} />
                        <span className="fs-note">{t('editor.presets.categoriesHint', { max: MAX_CATEGORIES })}</span>
                    </label>
                ) : null}
                {problem && (presetId !== 'classify' || options.categories?.trim()) ? <p className="fs-field__error" role="alert" data-testid="preset-error">{problem}</p> : null}
            </form>
        </Modal>
    );
}

const isTyping = (target: EventTarget | null) => {
    const element = target as HTMLElement | null;
    return Boolean(element && (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)));
};

/** How many names a new flow tries when files with the first ones already exist. */
const NEW_FILE_ATTEMPTS = 20;

/**
 * The first save of a draft: a new `<name>.graph.json`, skipping the names the workspace lists and, through the
 * server's 409, any existing file it does not list (a broken one, for instance). Never writes over a file.
 */
async function saveAsNewFile(graph: FlowStudioGraph) {
    const taken = (await api().graphs()).graphs.map(listing => listing.path);
    for (let attempt = 1; ; attempt += 1) {
        const path = newFlowPath(graph.name, taken);
        try {
            return await api().saveGraph(graph, path, { create: true });
        } catch (error) {
            if (!(error instanceof ApiError && error.status === 409) || attempt >= NEW_FILE_ATTEMPTS) throw error;
            taken.push(path);
        }
    }
}

/** The validation result carried by a 400 answer of save or validate. */
function validationFrom(error: unknown): FlowStudioValidationResult | undefined {
    if (!(error instanceof ApiError) || !error.body) return undefined;
    const body = error.body as Partial<FlowStudioValidationResult>;
    return Array.isArray(body.errors) && Array.isArray(body.warnings) ? (body as FlowStudioValidationResult) : undefined;
}

export default function EditorScreen({ query }: ScreenProps) {
    const requestedPath = query.get('path') ?? undefined;
    const graph = useEditor(state => state.graph);
    const file = useEditor(state => state.file);
    const dirty = useEditor(state => state.dirty);
    const selection = useEditor(state => state.selection);
    const validation = useEditor(state => state.validation);
    const canUndo = useEditor(state => state.past.length > 0);
    const canRedo = useEditor(state => state.future.length > 0);
    const { load, commit, select, undo, redo, markSaved, setValidation } = useEditor.getState();

    const [loadError, setLoadError] = useState<string>();
    const [status, setStatus] = useState<Status>();
    const [busy, setBusy] = useState(false);
    const [profiles, setProfiles] = useState<string[]>([]);
    const [snap, setSnap] = useState(true);
    const [zoom, setZoom] = useState(1);
    const [menu, setMenu] = useState<Menu>();
    const [drawer, setDrawer] = useState(false);
    const [specOpen, setSpecOpen] = useState(false);
    const [presetAsk, setPresetAsk] = useState<PresetAsk>();
    const [explain, setExplain] = useState<{ open: boolean; text?: string; error?: string }>({ open: false });
    const [panel, setPanel] = useState<'palette' | 'inspector' | undefined>();
    const [search, setSearch] = useState('');
    const controls = useRef<GraphCanvasControls | undefined>(undefined);
    const paletteSearch = useRef<HTMLInputElement>(null);
    // Taken once per mount: the draft leaves sessionStorage as soon as the editor reads it.
    const pendingDraft = useRef<EditorDraft | undefined | null>(null);
    if (pendingDraft.current === null) pendingDraft.current = query.get('draft') ? takeEditorDraft() : undefined;
    // A blank flow has nothing to review: it opens without the draft panel.
    const [draft, setDraft] = useState<EditorDraft | undefined>(pendingDraft.current?.origin === 'blank' ? undefined : pendingDraft.current);
    const [saveAsTemplate, setSaveAsTemplate] = useState(false);
    // The template a draft came from: its files are written into the workspace once the draft is first saved.
    const draftTemplate = useRef(pendingDraft.current?.origin === 'template' ? pendingDraft.current.templateId : undefined);
    const [conflicts, setConflicts] = useState<{ templateId: string; files: string[]; replace: string[] }>();

    // ---------- Loading ----------
    useEffect(() => {
        let alive = true;
        setLoadError(undefined);
        api().graph(requestedPath).then(
            response => {
                if (!alive) return;
                const proposal = pendingDraft.current;
                // A draft is reviewed on top of the file's flow (undo returns to it) but is saved to a new file.
                load(withPositions(response.graph), proposal ? undefined : response.file);
                if (proposal) {
                    pendingDraft.current = undefined;
                    commit(() => withPositions(proposal.graph));
                }
            },
            error => alive && setLoadError(errorText(error))
        );
        api().profiles().then(response => alive && setProfiles(response.profiles.map(profile => profile.id)), () => undefined);
        return () => { alive = false; };
    }, [requestedPath, load, commit]);

    useEffect(() => {
        const warn = (event: BeforeUnloadEvent) => { if (useEditor.getState().dirty) event.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, []);

    // ---------- Actions ----------
    const say = useCallback((tone: Status['tone'], text: string) => setStatus({ tone, text }), []);

    const validate = useCallback(async () => {
        const current = useEditor.getState().graph;
        if (!current) return;
        setBusy(true);
        try {
            const result = await api().validate(current).catch(error => validationFrom(error) ?? Promise.reject(error));
            setValidation(result);
            setDrawer(true);
            say(result.valid ? 'green' : 'rose', result.valid ? t('editor.status.valid') : t('editor.status.invalid', { count: result.errors.length }));
        } catch (error) {
            say('rose', t('editor.status.failed', { detail: errorText(error) }));
        } finally {
            setBusy(false);
        }
    }, [say, setValidation]);

    /** Writes the files of a used template; existing files the person did not choose to replace come back as conflicts. */
    const writeTemplateFiles = useCallback(async (templateId: string, replace?: string[]) => {
        try {
            const result = await templatesApi.writeFiles(templateId, replace);
            setConflicts(result.conflicts.length ? { templateId, files: result.conflicts, replace: [] } : undefined);
            if (result.written.length) say('green', t('templates.editor.filesWritten', { count: result.written.length }));
        } catch (error) {
            say('rose', t('templates.editor.filesFailed', { error: errorText(error) }));
        }
    }, [say]);

    const save = useCallback(async (override?: FlowStudioGraph) => {
        const state = useEditor.getState();
        const current = override ?? state.graph;
        if (!current) return;
        setBusy(true);
        try {
            const result = state.file ? await api().saveGraph(current, state.file) : await saveAsNewFile(current);
            markSaved(result.file);
            setValidation(result.validation);
            say('green', t('editor.status.saved', { file: result.file }));
            const templateId = draftTemplate.current;
            draftTemplate.current = undefined;
            if (templateId) await writeTemplateFiles(templateId);
        } catch (error) {
            const result = validationFrom(error);
            if (result) {
                setValidation(result);
                setDrawer(true);
                say('rose', t('editor.status.notSaved', { count: result.errors.length }));
            } else {
                say('rose', t('editor.status.failed', { detail: errorText(error) }));
            }
        } finally {
            setBusy(false);
        }
    }, [markSaved, say, setValidation, writeTemplateFiles]);

    const run = useCallback(async () => {
        const current = useEditor.getState().graph;
        if (!current) return;
        setBusy(true);
        try {
            const result = await api().startRun({ graph: current });
            navigate(`/runs/${encodeURIComponent(result.run.id)}`);
        } catch (error) {
            const result = validationFrom(error);
            if (result) {
                setValidation(result);
                setDrawer(true);
            }
            say('rose', t('editor.status.runFailed', { detail: errorText(error) }));
        } finally {
            setBusy(false);
        }
    }, [say, setValidation]);

    /** Where a new block goes: the drop point, else the middle of the visible area. */
    const placeAt = useCallback((at?: XY): XY => {
        if (at) return at;
        const middle = controls.current?.viewCenter() ?? { x: 160, y: 120 };
        return { x: middle.x - NODE_WIDTH / 2, y: middle.y - NODE_HEIGHT / 2 };
    }, []);

    /** Inserts the nodes and edges of a preset in one commit and selects its first node. */
    const insertPreset = useCallback((presetId: string, options: Record<string, string>, at?: XY) => {
        const current = useEditor.getState().graph;
        if (!current) return;
        const { nodes, edges } = createPreset(current, presetId, findFreePosition(current.nodes, placeAt(at)), options);
        commit(graph => ({ ...nodes.reduce(addNode, graph), edges: [...graph.edges, ...edges] }), { select: { ...EMPTY_SELECTION, nodes: [nodes[0].id] } });
        setPanel(panel => (panel === 'palette' ? 'inspector' : panel));
        say('neutral', t('editor.status.added', { name: nodes[0].label }));
    }, [commit, placeAt, say]);

    const addItem = useCallback((itemId: string, at?: XY) => {
        const current = useEditor.getState().graph;
        const entry = paletteItem(itemId);
        if (!current || !entry) return;
        if (isPresetItem(entry)) {
            if (aiPreset(itemId)?.options.length) setPresetAsk({ presetId: itemId, at, options: presetDefaults(itemId) });
            else insertPreset(itemId, {}, at);
            return;
        }
        if (entry.type === 'trigger') {
            const trigger = createTrigger(current);
            commit(graph => addTrigger(graph, trigger), { select: { ...EMPTY_SELECTION, triggers: [trigger.id] } });
            say('neutral', t('editor.status.added', { name: itemLabel(entry) }));
            return;
        }
        const node = createNode(current, entry, findFreePosition(current.nodes, placeAt(at)));
        commit(graph => addNode(graph, node), { select: { ...EMPTY_SELECTION, nodes: [node.id] } });
        setPanel(panel => (panel === 'palette' ? 'inspector' : panel));
        say('neutral', t('editor.status.added', { name: node.label }));
    }, [commit, insertPreset, placeAt, say]);

    const removeSelected = useCallback(() => {
        const state = useEditor.getState();
        const picked = state.selection;
        if (!picked.nodes.length && !picked.edges.length && !picked.triggers.length) return;
        commit(graph => removeSelection(graph, picked), { select: EMPTY_SELECTION });
        say('neutral', t('editor.status.removed', { count: picked.nodes.length + picked.edges.length + picked.triggers.length }));
    }, [commit, say]);

    const duplicate = useCallback((id: string) => {
        let copyId = '';
        commit(graph => {
            const result = duplicateNode(graph, id, t('editor.copySuffix'));
            copyId = result.id;
            return result.graph;
        });
        if (copyId) select({ ...EMPTY_SELECTION, nodes: [copyId] });
    }, [commit, select]);

    const nodeActions = useMemo<NodeActions>(() => ({
        duplicate,
        setStart: id => commit(graph => setStart(graph, id)),
        remove: removeSelected
    }), [commit, duplicate, removeSelected]);

    const layout = useCallback(async () => {
        const current = useEditor.getState().graph;
        if (!current) return;
        try {
            const positions = await autoLayout(current);
            commit(graph => moveNodes(graph, positions));
            setTimeout(() => controls.current?.fitView(), 50);
        } catch (error) {
            say('rose', t('editor.status.failed', { detail: errorText(error) }));
        }
    }, [commit, say]);

    const openExplain = useCallback(async () => {
        const current = useEditor.getState().graph;
        if (!current) return;
        setExplain({ open: true });
        try {
            const result = await api().explain(current);
            setExplain({ open: true, text: String(result.text ?? '') });
        } catch (error) {
            setExplain({ open: true, error: errorText(error) });
        }
    }, []);

    const find = useCallback(() => {
        const current = useEditor.getState().graph;
        const needle = fold(search.trim());
        if (!current || !needle) return;
        const match = current.nodes.find(node => fold(`${node.label} ${node.id}`).includes(needle));
        if (!match) return say('amber', t('editor.status.noMatch', { query: search }));
        select({ ...EMPTY_SELECTION, nodes: [match.id] });
        controls.current?.centerOn(match.id);
    }, [search, say, select]);

    // ---------- Shortcuts ----------
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const mod = event.ctrlKey || event.metaKey;
            const key = event.key.toLowerCase();
            if (mod && key === 's') { event.preventDefault(); void save(); return; }
            if (mod && event.shiftKey && key === 'v') { event.preventDefault(); void validate(); return; }
            if (mod && key === 'enter') { event.preventDefault(); void run(); return; }
            if (event.key === 'Escape') {
                if (document.querySelector('[role="dialog"]')) return;
                if (menu) setMenu(undefined);
                else if (drawer) setDrawer(false);
                else if (panel) setPanel(undefined);
                else select(EMPTY_SELECTION);
                return;
            }
            if (isTyping(event.target) || document.querySelector('[role="dialog"]')) return;
            if (mod && !event.shiftKey && key === 'z') { event.preventDefault(); undo(); return; }
            if (mod && (key === 'y' || (event.shiftKey && key === 'z'))) { event.preventDefault(); redo(); return; }
            if (mod && key === 'd') {
                const id = useEditor.getState().selection.nodes[0];
                if (id) { event.preventDefault(); duplicate(id); }
                return;
            }
            if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); removeSelected(); return; }
            if (!mod && event.key === '/') { event.preventDefault(); setPanel('palette'); paletteSearch.current?.focus(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [drawer, duplicate, menu, panel, redo, removeSelected, run, save, select, undo, validate]);

    // ---------- Canvas ----------
    const editing = useMemo<GraphCanvasEditing>(() => ({
        onMoveNodes: positions => commit(graph => moveNodes(graph, positions)),
        onConnect: (from, to) => {
            let key: string | undefined;
            commit(graph => {
                const result = connect(graph, from, to);
                key = result.key;
                return result.graph;
            });
            if (key) select({ ...EMPTY_SELECTION, edges: [key] });
        },
        onContextMenu: target => {
            if (target.kind === 'node' && target.id && !useEditor.getState().selection.nodes.includes(target.id)) select({ ...EMPTY_SELECTION, nodes: [target.id] });
            if (target.kind === 'edge' && target.id) select({ ...EMPTY_SELECTION, edges: [target.id] });
            setMenu({ x: target.client.x, y: target.client.y, target, view: 'main' });
        },
        onDropBlock: (itemId, position) => addItem(itemId, position)
    }), [addItem, commit, select]);

    const onCanvasReady = useCallback((canvas: GraphCanvasControls) => { controls.current = canvas; }, []);

    const onSelect = useCallback((next: GraphSelection) => {
        select(next);
        if (next.nodes.length || next.edges.length || next.triggers.length) setPanel(panel => (panel ? 'inspector' : panel));
    }, [select]);

    const issues = useMemo(() => {
        if (!graph || !validation) return undefined;
        const marks: Record<string, 'error' | 'warning'> = {};
        const mark = (path: string, kind: 'error' | 'warning') => {
            const found = /(?:^|\/)nodes\/(\d+)(?:\/|$)/.exec(path);
            const id = found && !path.includes('subgraphs/') ? graph.nodes[Number(found[1])]?.id : undefined;
            if (id && marks[id] !== 'error') marks[id] = kind;
        };
        validation.warnings.forEach(issue => mark(issue.path, 'warning'));
        validation.errors.forEach(issue => mark(issue.path, 'error'));
        return marks;
    }, [graph, validation]);

    const menuItems = useMemo<MenuItem[]>(() => {
        if (!menu) return [];
        const { target } = menu;
        const place = { x: target.flow.x - NODE_WIDTH / 2, y: target.flow.y - NODE_HEIGHT / 2 };
        if (target.kind === 'node' && target.id) {
            const id = target.id;
            return [
                { id: 'duplicate', label: t('editor.actions.duplicate'), action: () => duplicate(id) },
                { id: 'set-start', label: t('editor.actions.setStart'), action: () => commit(graph => setStart(graph, id)) },
                { id: 'remove', label: t('editor.actions.remove'), danger: true, action: removeSelected }
            ];
        }
        if (target.kind === 'edge' && target.id) {
            return [{ id: 'remove-edge', label: t('editor.edge.remove'), danger: true, action: removeSelected }];
        }
        if (menu.view === 'more') {
            return [
                { id: 'back', label: t('editor.menu.back'), keepOpen: true, action: () => setMenu({ ...menu, view: 'main' }) },
                ...PALETTE_ITEMS.filter(entry => entry.type !== 'trigger').map(entry => ({ id: `add-${entry.id}`, label: itemLabel(entry), action: () => addItem(entry.id, place) }))
            ];
        }
        return [
            ...QUICK_ITEMS.map(itemId => ({ id: `add-${itemId}`, label: t('editor.menu.add', { name: itemLabel(paletteItem(itemId)!) }), action: () => addItem(itemId, place) })),
            { id: 'more', label: t('editor.menu.more'), keepOpen: true, action: () => setMenu({ ...menu, view: 'more' }) },
            { id: 'layout', label: t('editor.toolbar.layout'), action: () => void layout() },
            { id: 'fit', label: t('editor.toolbar.fit'), action: () => controls.current?.fitView() }
        ];
    }, [addItem, commit, duplicate, layout, menu, removeSelected]);

    const environmentFor = useCallback((ownerId: string): FieldEnvironment => ({
        ownerId,
        nodes: (graph?.nodes ?? []).filter(node => node.id !== ownerId).map(node => ({ id: node.id, label: node.label })),
        profiles: [...new Set([...profiles, ...(graph?.modelProfiles ?? []).map(profile => profile.id)])],
        commit: (next, coalesce) => commit(current => updateNode(current, ownerId, next as unknown as FlowStudioGraph['nodes'][number]), { coalesce })
    }), [commit, graph, profiles]);

    // ---------- Render ----------
    if (loadError) {
        return (
            <section className="fs-screen" data-testid="screen-editor" aria-labelledby="screen-editor-title">
                <header className="fs-screen__head"><h1 id="screen-editor-title" className="fs-screen__title">{t('editor.title')}</h1></header>
                <p className="fs-field__error" role="alert" data-testid="editor-load-error">{t('editor.loadFailed', { detail: loadError })}</p>
            </section>
        );
    }

    const selectedNode = graph && selection.nodes.length === 1 && !selection.edges.length ? graph.nodes.find(node => node.id === selection.nodes[0]) : undefined;
    const selectedEdgeKey = graph && selection.edges.length === 1 && !selection.nodes.length ? selection.edges[0] : undefined;
    const selectedEdge = graph && selectedEdgeKey ? graph.edges[edgeKeys(graph.edges).indexOf(selectedEdgeKey)] : undefined;
    const selectedTrigger = graph && selection.triggers.length === 1 && !selection.nodes.length ? graph.triggers?.find(trigger => trigger.id === selection.triggers[0]) : undefined;
    const multi = selection.nodes.length + selection.edges.length > 1;
    const validationTone = !validation ? 'neutral' : validation.errors.length ? 'rose' : validation.warnings.length ? 'amber' : 'green';

    return (
        <section className="fs-editor" data-testid="screen-editor" data-panel={panel} aria-labelledby="screen-editor-title" data-ready={graph ? 'true' : undefined}>
            <header className="fs-editor__bar">
                <h1 id="screen-editor-title" className="fs-editor__h1">{t('editor.title')}</h1>
                <span className="fs-editor__name" data-testid="editor-graph-name">{graph?.name ?? t('editor.loading')}</span>
                {dirty ? <Pill tone="amber">{t('editor.unsaved')}</Pill> : null}
                <span className="fs-editor__file mono" title={file}>{file}</span>
                <span className="fs-grow" />
                <div className="fs-editor__panels">
                    <Button size="sm" variant="ghost" icon="plus" aria-pressed={panel === 'palette'} data-testid="toggle-palette" onClick={() => setPanel(panel === 'palette' ? undefined : 'palette')}>{t('editor.palette.title')}</Button>
                    <Button size="sm" variant="ghost" icon="panel" aria-pressed={panel === 'inspector'} data-testid="toggle-inspector" onClick={() => setPanel(panel === 'inspector' ? undefined : 'inspector')}>{t('editor.inspector.title')}</Button>
                </div>
                <Button size="sm" variant="ghost" icon="undo" iconOnly aria-label={t('editor.actions.undo')} title={t('editor.actions.undoHint')} data-testid="undo" disabled={!canUndo} onClick={undo} />
                <Button size="sm" variant="ghost" icon="redo" iconOnly aria-label={t('editor.actions.redo')} title={t('editor.actions.redoHint')} data-testid="redo" disabled={!canRedo} onClick={redo} />
                <Button size="sm" icon="braces" data-testid="edit-spec" disabled={!graph} onClick={() => setSpecOpen(true)}>{t('editor.spec.short')}</Button>
                <Button size="sm" icon="check" data-testid="validate" disabled={!graph || busy} title={t('editor.actions.validateHint')} onClick={() => void validate()}>{t('editor.actions.validate')}</Button>
                <Button size="sm" icon="grid" data-testid="save-as-template" disabled={!graph || busy} onClick={() => setSaveAsTemplate(true)}>{t('templates.editor.saveAs')}</Button>
                <Button size="sm" icon="file" data-testid="save" disabled={!graph || busy} title={t('editor.actions.saveHint')} onClick={() => void save()}>{t('editor.actions.save')}</Button>
                <Button size="sm" variant="primary" icon="play" data-testid="run" disabled={!graph || busy} title={t('editor.actions.runHint')} onClick={() => void run()}>{t('editor.actions.run')}</Button>
            </header>
            <div className="fs-editor__status" role="status" aria-live="polite" data-testid="editor-status" data-tone={status?.tone}>{status?.text}</div>
            {conflicts ? (
                <section className="fs-editor__conflicts" data-testid="template-conflicts" aria-labelledby="editor-conflicts-title">
                    <h2 id="editor-conflicts-title">{t('templates.editor.conflictsTitle')}</h2>
                    <p className="fs-hint">{t('templates.editor.conflictsLead')}</p>
                    <ul>
                        {conflicts.files.map(fileName => (
                            <li key={fileName} data-testid={`conflict-${fileName}`}>
                                <span className="mono">{fileName}</span>
                                <Segmented
                                    label={fileName}
                                    value={conflicts.replace.includes(fileName) ? 'replace' : 'keep'}
                                    onChange={choice => setConflicts({ ...conflicts, replace: choice === 'replace' ? [...conflicts.replace, fileName] : conflicts.replace.filter(item => item !== fileName) })}
                                    options={[{ value: 'keep', label: t('templates.editor.keep') }, { value: 'replace', label: t('templates.editor.replace') }]}
                                />
                            </li>
                        ))}
                    </ul>
                    <div>
                        <Button size="sm" variant="primary" data-testid="template-conflicts-apply" onClick={() => {
                            const { templateId, replace } = conflicts;
                            setConflicts(undefined);
                            if (replace.length) void writeTemplateFiles(templateId, replace);
                        }}>{t('templates.editor.apply')}</Button>
                    </div>
                </section>
            ) : null}
            {draft ? (
                <section className="fs-editor__draft" data-testid="draft-review" aria-labelledby="editor-draft-title">
                    <div className="fs-editor__draft-head">
                        <h2 id="editor-draft-title" className="fs-editor__draft-title"><Icon name="sparkles" size={14} /> {t(draft.origin === 'author' ? 'editor.draft.author' : 'editor.draft.template')}</h2>
                        <span className="fs-editor__draft-counts" data-testid="draft-counts">{t('editor.draft.counts', { nodes: draft.graph.nodes.length, edges: draft.graph.edges.length, warnings: draft.warnings?.length ?? 0 })}</span>
                        <span className="fs-grow" />
                        <Button size="sm" variant="ghost" icon="braces" data-testid="draft-json" onClick={() => setSpecOpen(true)}>{t('editor.draft.json')}</Button>
                        <Button size="sm" variant="ghost" data-testid="draft-dismiss" onClick={() => setDraft(undefined)}>{t('editor.draft.dismiss')}</Button>
                    </div>
                    {draft.summary ? <p className="fs-editor__draft-summary" data-testid="draft-summary">{draft.summary}</p> : null}
                    {draft.assumptions?.length ? (
                        <div data-testid="draft-assumptions">
                            <h3 className="fs-editor__draft-sub">{t('editor.draft.assumptions')}</h3>
                            <ul>{draft.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul>
                        </div>
                    ) : null}
                    {draft.warnings?.length ? (
                        <div data-testid="draft-warnings">
                            <h3 className="fs-editor__draft-sub">{t('editor.draft.warnings')}</h3>
                            <ul>{draft.warnings.map((item, index) => <li key={index}>{item}</li>)}</ul>
                        </div>
                    ) : null}
                </section>
            ) : null}
            <div className="fs-editor__main">
                <aside className="fs-editor__palette">
                    <Palette ref={paletteSearch} onAdd={itemId => addItem(itemId)} />
                </aside>
                <div className="fs-editor__canvas">
                    {graph ? (
                        <GraphCanvas
                            key={file}
                            graph={graph}
                            selection={selection}
                            onSelect={onSelect}
                            editing={editing}
                            issues={issues}
                            snapToGrid={snap}
                            onReady={onCanvasReady}
                            onZoomChange={setZoom}
                        />
                    ) : (
                        <div className="fs-loading" role="status">{t('editor.loading')}</div>
                    )}
                    <div className="fs-ctool" role="toolbar" aria-label={t('editor.toolbar.aria')} data-testid="canvas-toolbar">
                        <form className="fs-ctool__search" role="search" onSubmit={event => { event.preventDefault(); find(); }}>
                            <Icon name="search" size={13} />
                            <input className="fs-ctool__input" type="search" data-testid="canvas-search" aria-label={t('editor.toolbar.search')} placeholder={t('editor.toolbar.search')} value={search} onChange={event => setSearch(event.target.value)} />
                        </form>
                        <Button size="sm" variant="ghost" icon="magnet" iconOnly aria-label={t('editor.toolbar.snap')} title={t('editor.toolbar.snap')} aria-pressed={snap} data-testid="toggle-snap" onClick={() => setSnap(!snap)} />
                        <Button size="sm" variant="ghost" icon="layout" data-testid="auto-layout" onClick={() => void layout()}>{t('editor.toolbar.layout')}</Button>
                        <Button size="sm" variant="ghost" icon="sparkles" data-testid="explain" onClick={() => void openExplain()}>{t('editor.toolbar.explain')}</Button>
                        <span className="fs-ctool__sep" aria-hidden="true" />
                        <Button size="sm" variant="ghost" icon="minus" iconOnly aria-label={t('editor.toolbar.zoomOut')} data-testid="zoom-out" onClick={() => controls.current?.zoomOut()} />
                        <span className="fs-ctool__zoom" data-testid="zoom-level">{Math.round(zoom * 100)}%</span>
                        <Button size="sm" variant="ghost" icon="plus" iconOnly aria-label={t('editor.toolbar.zoomIn')} data-testid="zoom-in" onClick={() => controls.current?.zoomIn()} />
                        <Button size="sm" variant="ghost" icon="fit" iconOnly aria-label={t('editor.toolbar.fit')} title={t('editor.toolbar.fit')} data-testid="fit-view" onClick={() => controls.current?.fitView()} />
                    </div>
                    <button type="button" className={`fs-valchip fs-valchip--${validationTone}`} data-testid="validation-chip" aria-expanded={drawer} onClick={() => (validation ? setDrawer(!drawer) : void validate())}>
                        <Icon name={validationTone === 'green' ? 'check' : validationTone === 'neutral' ? 'shield' : 'alert'} size={13} />
                        {!validation ? t('editor.validation.notChecked') : validation.valid && !validation.warnings.length ? t('editor.validation.valid') : t('editor.validation.summary', { errors: validation.errors.length, warnings: validation.warnings.length })}
                        <kbd className="fs-kbd">{t('editor.validation.shortcut')}</kbd>
                    </button>
                    {drawer && graph && validation ? (
                        <ValidationDrawer
                            graph={graph}
                            validation={validation}
                            onClose={() => setDrawer(false)}
                            onPick={target => {
                                if (target.nodeId) { select({ ...EMPTY_SELECTION, nodes: [target.nodeId] }); controls.current?.centerOn(target.nodeId); }
                                else if (target.edgeKey) select({ ...EMPTY_SELECTION, edges: [target.edgeKey] });
                            }}
                        />
                    ) : null}
                </div>
                <aside className="fs-editor__inspector" aria-label={t('editor.inspector.title')}>
                    {!graph ? null : selectedNode ? (
                        <NodeInspector key={selectedNode.id} node={selectedNode} graph={graph} environment={environmentFor(selectedNode.id)} actions={nodeActions} />
                    ) : selectedEdge && selectedEdgeKey ? (
                        <EdgeInspector key={selectedEdgeKey} edge={selectedEdge} edgeKey={selectedEdgeKey} graph={graph} />
                    ) : selectedTrigger ? (
                        <TriggerInspector key={selectedTrigger.id} trigger={selectedTrigger} environment={environmentFor(`trigger:${selectedTrigger.id}`)} />
                    ) : multi ? (
                        <section className="fs-insp" data-testid="multi-inspector">
                            <div className="fs-insp__body fs-fields">
                                <p>{t('editor.inspector.multi', { count: selection.nodes.length + selection.edges.length })}</p>
                                <Button variant="danger" icon="trash" data-testid="remove-selection" onClick={removeSelected}>{t('editor.actions.removeSelection')}</Button>
                            </div>
                        </section>
                    ) : (
                        <GraphInspector graph={graph} onEditSpec={() => setSpecOpen(true)} />
                    )}
                </aside>
            </div>
            {menu ? <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => { setMenu(undefined); document.querySelector<HTMLElement>('.fs-canvas .react-flow__pane')?.focus(); }} /> : null}
            {graph ? (
                <SpecDialog
                    open={specOpen}
                    onOpenChange={setSpecOpen}
                    graph={graph}
                    onApply={next => { commit(() => withPositions(next), { select: EMPTY_SELECTION }); say('neutral', t('editor.status.specApplied')); }}
                    onSave={next => { commit(() => withPositions(next), { select: EMPTY_SELECTION }); void save(withPositions(next)); }}
                />
            ) : null}
            {graph ? <SaveAsTemplateDialog open={saveAsTemplate} onOpenChange={setSaveAsTemplate} graph={graph} path={file} /> : null}
            <PresetOptionsDialog
                ask={presetAsk}
                onChange={options => setPresetAsk(current => (current ? { ...current, options } : current))}
                onCancel={() => setPresetAsk(undefined)}
                onInsert={() => { if (presetAsk) insertPreset(presetAsk.presetId, presetAsk.options, presetAsk.at); setPresetAsk(undefined); }}
            />
            <Modal open={explain.open} onOpenChange={open => setExplain(current => ({ ...current, open }))} title={t('editor.explain.title')} testId="explain-dialog">
                {explain.error ? <p className="fs-field__error" role="alert">{explain.error}</p> : explain.text === undefined ? <p role="status">{t('editor.explain.loading')}</p> : <div className="fs-explain" data-testid="explain-text">{explain.text}</div>}
            </Modal>
        </section>
    );
}
