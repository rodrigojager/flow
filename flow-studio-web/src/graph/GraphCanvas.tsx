/**
 * The flow canvas: GraphSpec nodes, the trigger card, labelled edges and the minimap, on @xyflow/react.
 *
 * The GraphSpec stays the only state: nodes and edges are derived from `graph`, `selection` and `runState` on each
 * render; the canvas keeps only what is in flight (positions during a drag, measured sizes). Without `editing` it is
 * read-only (the run view, W4): nothing moves, connects or deletes, but selection still works.
 */
import {
    Background,
    BackgroundVariant,
    MarkerType,
    MiniMap,
    ReactFlow,
    ReactFlowProvider,
    getNodesBounds,
    useNodesInitialized,
    useReactFlow,
    type Edge,
    type EdgeChangeset,
    type NodeChangeset,
    type Viewport
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { FlowStudioGraph } from 'flow-studio-shared';
import { t } from '../i18n';
import { nodeTypeMeta } from './catalog';
import { NODE_COMPONENTS, type FlowCanvasNode, type TriggerCanvasNode } from './GraphNodes';
import { edgeKeys, GRID, implicitLinks, NODE_HEIGHT, NODE_WIDTH, type GraphRunState, type GraphSelection, type XY } from './model';
import './graph.css';

/** MIME type of a palette block dragged onto the canvas; the payload is the palette item id. */
export const BLOCK_DRAG_TYPE = 'application/x-flow-block';

const TRIGGER_PREFIX = 'trigger:';
const IMPLICIT_PREFIX = 'implicit:';
const EDGE_ARROW = { type: MarkerType.ArrowClosed, width: 16, height: 16 };
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2;
/** The smallest zoom the first view uses, so node names stay legible. */
const READABLE_ZOOM = 0.85;
// React Flow 13 reads a numeric `padding` as pixels, so margins are written with their unit.
/** Fit of the editor and run view: the whole flow with a margin, never larger than 120 %. */
const READABLE_FIT = { padding: '10%', maxZoom: 1.2 } as const;

export interface CanvasMenuTarget {
    kind: 'pane' | 'node' | 'edge';
    /** Node id or edge key. */
    id?: string;
    client: XY;
    flow: XY;
}

export interface GraphCanvasEditing {
    /** Final positions after a drag (one call per drag, for one undo step). */
    onMoveNodes(positions: Record<string, XY>): void;
    onConnect(from: string, to: string): void;
    onContextMenu?(target: CanvasMenuTarget): void;
    onDropBlock?(blockId: string, position: XY): void;
}

export interface GraphCanvasControls {
    fitView(): void;
    zoomIn(): void;
    zoomOut(): void;
    centerOn(nodeId: string): void;
    /** The flow coordinates at the middle of the visible area. */
    viewCenter(): XY;
}

export interface GraphCanvasProps {
    graph: FlowStudioGraph;
    runState?: GraphRunState;
    selection: GraphSelection;
    onSelect(selection: GraphSelection): void;
    /** Absent = read-only. */
    editing?: GraphCanvasEditing;
    /** Worst validation issue per node id. */
    issues?: Record<string, 'error' | 'warning'>;
    snapToGrid?: boolean;
    /** Shows the minimap (default). Small previews turn it off: it would cover the flow. */
    minimap?: boolean;
    onReady?(controls: GraphCanvasControls): void;
    onZoomChange?(zoom: number): void;
    /** Overlays drawn over the canvas (toolbars, chips); they may use `useReactFlow`. */
    children?: ReactNode;
}

type CanvasNode = FlowCanvasNode | TriggerCanvasNode;

function toggle(list: string[], id: string, on: boolean): string[] {
    if (on) return list.includes(id) ? list : [...list, id];
    return list.filter(item => item !== id);
}

function Canvas({ graph, runState, selection, onSelect, editing, issues, snapToGrid = true, minimap = true, onReady, onZoomChange, children }: GraphCanvasProps) {
    const flow = useReactFlow();
    const container = useRef<HTMLDivElement>(null);
    const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
    const [dragging, setDragging] = useState<Record<string, XY>>({});
    const selectionRef = useRef(selection);
    selectionRef.current = selection;
    const keys = useMemo(() => edgeKeys(graph.edges), [graph.edges]);

    const nodes = useMemo<CanvasNode[]>(() => {
        const list: CanvasNode[] = graph.nodes.map(node => ({
            id: node.id,
            type: 'flow',
            position: dragging[node.id] ?? node.position ?? { x: 0, y: 0 },
            data: { node, isStart: node.id === graph.start, status: runState?.nodes[node.id], issue: issues?.[node.id], handled: runState?.handled?.[node.id] },
            selected: selection.nodes.includes(node.id),
            draggable: Boolean(editing),
            connectable: Boolean(editing),
            deletable: false,
            measured: measured[node.id]
        }));
        const start = graph.nodes.find(node => node.id === graph.start);
        const origin = (start && (dragging[start.id] ?? start.position)) ?? { x: 0, y: 0 };
        for (const [index, trigger] of (graph.triggers ?? []).entries()) {
            const id = `${TRIGGER_PREFIX}${trigger.id}`;
            list.push({
                id,
                type: 'trigger',
                position: { x: origin.x - NODE_WIDTH - GRID * 6, y: origin.y + index * (NODE_HEIGHT + GRID * 2) },
                data: { trigger },
                selected: selection.triggers.includes(trigger.id),
                draggable: false,
                connectable: false,
                deletable: false,
                measured: measured[id]
            });
        }
        return list;
    }, [graph, runState, issues, selection, editing, measured, dragging]);

    const edges = useMemo<Edge[]>(() => {
        const nodeIds = new Set(graph.nodes.map(node => node.id));
        const list: Edge[] = graph.edges
            .map((edge, index) => ({ edge, key: keys[index] }))
            .filter(({ edge }) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
            .map(({ edge, key }) => ({
                id: key,
                source: edge.from,
                target: edge.to,
                label: edge.label || (edge.guard ? edge.guard : undefined),
                selected: selection.edges.includes(key),
                animated: runState?.activeEdges?.includes(key) ?? false,
                deletable: false,
                className: [edge.outcome === 'back' && 'fs-gedge--back', edge.guard && 'fs-gedge--guarded'].filter(Boolean).join(' ') || undefined,
                markerEnd: EDGE_ARROW,
                ariaLabel: t('graph.edgeAria', { from: edge.from, to: edge.to })
            }));
        for (const route of runState?.errorEdges ?? []) {
            if (!nodeIds.has(route.from) || !nodeIds.has(route.to)) continue;
            list.push({ id: `error:${route.from}->${route.to}`, source: route.from, target: route.to, selectable: false, focusable: false, deletable: false, className: 'fs-gedge--error', label: t('graph.errorEdge'), markerEnd: EDGE_ARROW });
        }
        // Transitions held in node fields (`next`, fork, loop, gate decisions): drawn, not selectable; edited in the
        // inspector of their node.
        for (const link of implicitLinks(graph)) {
            list.push({ id: `${IMPLICIT_PREFIX}${link.kind}:${link.from}->${link.to}`, source: link.from, target: link.to, label: link.label, selectable: false, focusable: false, deletable: false, className: 'fs-gedge--implicit', markerEnd: EDGE_ARROW, ariaLabel: t('graph.edgeAria', { from: link.from, to: link.to }) });
        }
        if (nodeIds.has(graph.start)) {
            for (const trigger of graph.triggers ?? []) {
                list.push({ id: `${TRIGGER_PREFIX}${trigger.id}`, source: `${TRIGGER_PREFIX}${trigger.id}`, target: graph.start, selectable: false, focusable: false, deletable: false, className: 'fs-gedge--trigger' });
            }
        }
        return list;
    }, [graph, keys, selection, runState]);

    const onNodesChange = useCallback((changes: NodeChangeset<CanvasNode>) => {
        const sizes = changes.getByType('dimensions');
        if (sizes.length) {
            setMeasured(current => {
                const next = { ...current };
                for (const change of sizes) if (change.dimensions) next[change.id] = change.dimensions;
                return next;
            });
        }
        const moves = changes.getByType('position').filter(change => change.position && change.dragging);
        if (moves.length) setDragging(current => ({ ...current, ...Object.fromEntries(moves.map(change => [change.id, change.position!])) }));
        const picks = changes.getByType('select');
        if (picks.length) {
            let next = selectionRef.current;
            for (const change of picks) {
                if (change.id.startsWith(TRIGGER_PREFIX)) next = { ...next, triggers: toggle(next.triggers, change.id.slice(TRIGGER_PREFIX.length), change.selected) };
                else next = { ...next, nodes: toggle(next.nodes, change.id, change.selected) };
            }
            selectionRef.current = next;
            onSelect(next);
        }
    }, [onSelect]);

    const onEdgesChange = useCallback((changes: EdgeChangeset<Edge>) => {
        const picks = changes.getByType('select').filter(change => !change.id.startsWith(TRIGGER_PREFIX));
        if (!picks.length) return;
        let next = selectionRef.current;
        for (const change of picks) next = { ...next, edges: toggle(next.edges, change.id, change.selected) };
        selectionRef.current = next;
        onSelect(next);
    }, [onSelect]);

    const onNodeDragStop = useCallback((_event: unknown, _node: CanvasNode, moved: CanvasNode[]) => {
        const step = snapToGrid ? GRID : 1;
        const place = (value: number) => Math.round(value / step) * step;
        const positions = Object.fromEntries(moved.filter(item => item.type === 'flow').map(item => [item.id, { x: place(item.position.x), y: place(item.position.y) }]));
        setDragging({});
        if (Object.keys(positions).length) editing?.onMoveNodes(positions);
    }, [editing, snapToGrid]);

    const menu = useCallback((kind: CanvasMenuTarget['kind'], event: ReactMouseEvent | MouseEvent, id?: string) => {
        if (!editing?.onContextMenu) return;
        event.preventDefault();
        const client = { x: event.clientX, y: event.clientY };
        editing.onContextMenu({ kind, id, client, flow: flow.screenToFlowPosition(client) });
    }, [editing, flow]);

    const onDrop = useCallback((event: DragEvent) => {
        const blockId = event.dataTransfer.getData(BLOCK_DRAG_TYPE);
        if (!blockId || !editing?.onDropBlock) return;
        event.preventDefault();
        const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        editing.onDropBlock(blockId, { x: point.x - NODE_WIDTH / 2, y: point.y - NODE_HEIGHT / 2 });
    }, [editing, flow]);

    /**
     * The first view: the whole flow when it fits at a readable zoom; otherwise a readable zoom with the flow's left
     * edge (where it starts, with its trigger cards) in view.
     */
    const initialized = useNodesInitialized();
    const fitted = useRef(false);
    useEffect(() => {
        if (!initialized || fitted.current) return;
        fitted.current = true;
        const box = container.current?.getBoundingClientRect();
        const bounds = getNodesBounds(flow.getNodes());
        if (!box || !bounds.width) return;
        const fit = Math.min(box.width / (bounds.width * 1.2), box.height / (bounds.height * 1.2));
        if (fit >= READABLE_ZOOM) {
            void flow.fitView(READABLE_FIT);
            return;
        }
        // Too big to read whole: the left edge, level with the start block (a tall flow's start can sit far from the
        // middle of the flow).
        const start = flow.getNode(graph.start);
        const middleY = start ? start.position.y + (start.measured?.height ?? NODE_HEIGHT) / 2 : bounds.y + bounds.height / 2;
        void flow.setViewport({ x: GRID * 2 - bounds.x * READABLE_ZOOM, y: box.height / 2 - middleY * READABLE_ZOOM, zoom: READABLE_ZOOM });
    }, [initialized, flow, graph.start]);

    useEffect(() => {
        onReady?.({
            fitView: () => void flow.fitView({ ...READABLE_FIT, duration: 200 }),
            zoomIn: () => void flow.zoomIn(),
            zoomOut: () => void flow.zoomOut(),
            centerOn: nodeId => {
                const node = flow.getNode(nodeId);
                if (node) void flow.setCenter(node.position.x + NODE_WIDTH / 2, node.position.y + NODE_HEIGHT / 2, { zoom: Math.max(flow.getZoom(), 0.8), duration: 200 });
            },
            viewCenter: () => {
                const box = container.current?.getBoundingClientRect();
                return box ? flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : { x: 160, y: 120 };
            }
        });
    }, [flow, onReady]);

    return (
        <div ref={container} className="fs-canvas" data-testid="graph-canvas" data-readonly={editing ? undefined : 'true'} onDragOver={event => { if (editing?.onDropBlock && event.dataTransfer.types.includes(BLOCK_DRAG_TYPE)) event.preventDefault(); }} onDrop={onDrop}>
            <ReactFlow<CanvasNode, Edge>
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_COMPONENTS}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onNodeDragStop={onNodeDragStop}
                onConnect={connection => { if (editing && connection.source && connection.target && !connection.source.startsWith(TRIGGER_PREFIX)) editing.onConnect(connection.source, connection.target); }}
                onPaneClick={() => onSelect({ nodes: [], edges: [], triggers: [] })}
                onPaneContextMenu={event => menu('pane', event)}
                onNodeContextMenu={(event, node) => { if (node.type === 'flow') menu('node', event, node.id); }}
                onEdgeContextMenu={(event, edge) => { if (!edge.id.startsWith(TRIGGER_PREFIX) && !edge.id.startsWith(IMPLICIT_PREFIX)) menu('edge', event, edge.id); }}
                onMove={(_event, viewport: Viewport) => onZoomChange?.(viewport.zoom)}
                nodesDraggable={Boolean(editing)}
                nodesConnectable={Boolean(editing)}
                elementsSelectable
                deleteKeyCode={null}
                multiSelectionKeyCode="Shift"
                selectionKeyCode={null}
                snapToGrid={snapToGrid}
                snapGrid={[GRID, GRID]}
                minZoom={MIN_ZOOM}
                maxZoom={MAX_ZOOM}


                proOptions={{ hideAttribution: true }}
                ariaLabelConfig={{ 'node.a11yDescription.default': t('graph.a11y.node'), 'edge.a11yDescription.default': t('graph.a11y.edge'), 'handle.ariaLabel': t('graph.a11y.handle'), 'minimap.ariaLabel': t('graph.minimap') }}
            >
                <Background variant={BackgroundVariant.Dots} gap={GRID} size={1} />
                {minimap ? (
                    <MiniMap
                        pannable
                        style={{ width: 150, height: 96 }}
                        zoomable
                        ariaLabel={t('graph.minimap')}
                        nodeClassName={node => (node.type === 'trigger' ? 'fs-mini fs-fam-trigger' : `fs-mini fs-fam-${nodeTypeMeta((node.data as { node: { type: string } }).node.type).family}`)}
                    />
                ) : null}
                {children}
            </ReactFlow>
        </div>
    );
}

/** See the module comment. `GraphCanvas` brings its own React Flow provider. */
export function GraphCanvas(props: GraphCanvasProps) {
    return (
        <ReactFlowProvider>
            <Canvas {...props} />
        </ReactFlowProvider>
    );
}
