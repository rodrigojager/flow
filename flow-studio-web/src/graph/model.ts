/**
 * Plain data the canvas and its users share: selection, run state, edge keys and node placement.
 * Nothing here renders; everything is a pure function of a GraphSpec.
 */
import type { FlowStudioEdge, FlowStudioGraph, FlowStudioNode } from 'flow-studio-shared';

/** What is selected on the canvas: node ids, edge keys (see `edgeKey`) and trigger ids. */
export interface GraphSelection {
    nodes: string[];
    edges: string[];
    triggers: string[];
}

export const EMPTY_SELECTION: GraphSelection = { nodes: [], edges: [], triggers: [] };

export type NodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'waiting' | 'skipped' | 'cancelled';

/** How a node's `onError` handled a failure: retried and then succeeded, continued with its default output, routed. */
export type NodeHandledMark = 'retried' | 'continued' | 'routed';

/** Live run state drawn over the graph by the run view (W4). */
export interface GraphRunState {
    nodes: Record<string, NodeRunStatus>;
    /** Edge keys drawn as active (animated). */
    activeEdges?: string[];
    /** Nodes whose failure `onError` handled. */
    handled?: Record<string, NodeHandledMark>;
    /** The route an `onError` goto took: from the failed node to the goto node (not an edge of the graph). */
    errorEdges?: Array<{ from: string; to: string }>;
}

export interface XY {
    x: number;
    y: number;
}

/** Footprint of a node card used for overlap checks and auto layout. */
export const NODE_WIDTH = 224;
export const NODE_HEIGHT = 84;
export const GRID = 16;

/** A stable key for an edge: its id, else `from->to`, with `#n` added when that key is already taken. */
export function edgeKeys(edges: readonly FlowStudioEdge[]): string[] {
    const seen = new Map<string, number>();
    return edges.map(edge => {
        const base = edge.id || `${edge.from}->${edge.to}`;
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        return count ? `${base}#${count}` : base;
    });
}

/** A transition the engine follows without an entry in `graph.edges`. */
export interface ImplicitLink {
    from: string;
    to: string;
    kind: 'next' | 'branch' | 'join' | 'loop' | 'decision';
    label?: string;
}

/**
 * The transitions the engine follows from node fields (`next`, fork branches and join, a loop's body, gate decisions)
 * that no edge of `graph.edges` already draws, to existing nodes only. The canvas draws them so a flow chained with
 * `next` does not look like loose blocks, and the auto layout orders blocks by them.
 */
export function implicitLinks(graph: FlowStudioGraph): ImplicitLink[] {
    const ids = new Set(graph.nodes.map(node => node.id));
    const drawn = new Set(graph.edges.map(edge => `${edge.from}->${edge.to}`));
    const links: ImplicitLink[] = [];
    const add = (from: string, to: string | undefined, kind: ImplicitLink['kind'], label?: string) => {
        if (!to || from === to || !ids.has(to) || drawn.has(`${from}->${to}`)) return;
        drawn.add(`${from}->${to}`);
        links.push(label ? { from, to, kind, label } : { from, to, kind });
    };
    for (const node of graph.nodes) {
        for (const branch of node.fork?.branches ?? []) add(node.id, branch, 'branch');
        add(node.id, node.fork?.join, 'join');
        add(node.id, node.loop?.bodyStart, 'loop');
        for (const decision of node.gateDecisions ?? []) add(node.id, decision.toNodeId, 'decision', decision.label);
        add(node.id, node.next, 'next');
    }
    return links;
}

export function edgeIndexByKey(graph: FlowStudioGraph, key: string): number {
    return edgeKeys(graph.edges).indexOf(key);
}

export function sameSelection(a: GraphSelection, b: GraphSelection): boolean {
    const same = (x: string[], y: string[]) => x.length === y.length && x.every(item => y.includes(item));
    return same(a.nodes, b.nodes) && same(a.edges, b.edges) && same(a.triggers, b.triggers);
}

function overlaps(position: XY, others: readonly XY[]): boolean {
    return others.some(other => Math.abs(other.x - position.x) < NODE_WIDTH && Math.abs(other.y - position.y) < NODE_HEIGHT + GRID);
}

const snap = (value: number) => Math.round(value / GRID) * GRID;

/** The free spot closest to `preferred` (spiral search on the grid), so a new block never lands on another. */
export function findFreePosition(nodes: readonly FlowStudioNode[], preferred: XY): XY {
    const taken = nodes.map(node => node.position).filter((position): position is XY => Boolean(position));
    const start = { x: snap(preferred.x), y: snap(preferred.y) };
    if (!overlaps(start, taken)) return start;
    const stepX = NODE_WIDTH + GRID * 2;
    const stepY = NODE_HEIGHT + GRID * 2;
    for (let ring = 1; ring < 40; ring += 1) {
        for (let dy = -ring; dy <= ring; dy += 1) {
            for (let dx = -ring; dx <= ring; dx += 1) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
                const candidate = { x: start.x + dx * stepX, y: start.y + dy * stepY };
                if (!overlaps(candidate, taken)) return candidate;
            }
        }
    }
    return { x: start.x, y: start.y + stepY * 40 };
}

/** Positions for nodes saved without one (older graphs), placed on a grid without overlap. */
export function withPositions(graph: FlowStudioGraph): FlowStudioGraph {
    if (graph.nodes.every(node => node.position && Number.isFinite(node.position.x) && Number.isFinite(node.position.y))) return graph;
    const placed: FlowStudioNode[] = [];
    for (const [index, node] of graph.nodes.entries()) {
        const valid = node.position && Number.isFinite(node.position.x) && Number.isFinite(node.position.y);
        const preferred = valid ? node.position! : { x: 160 + (index % 4) * (NODE_WIDTH + 32), y: 96 + Math.floor(index / 4) * (NODE_HEIGHT + 48) };
        placed.push({ ...node, position: valid ? preferred : findFreePosition(placed, preferred) });
    }
    return { ...graph, nodes: placed };
}

/** Node id and edge index named by a validation issue path (`nodes/3/http/url`, `/edges/2`). */
export function issueTarget(graph: FlowStudioGraph, path: string): { nodeId?: string; edgeKey?: string } {
    const node = /(?:^|\/)nodes\/(\d+)(?:\/|$)/.exec(path);
    if (node && !path.includes('subgraphs/')) return { nodeId: graph.nodes[Number(node[1])]?.id };
    const edge = /(?:^|\/)edges\/(\d+)(?:\/|$)/.exec(path);
    if (edge && !path.includes('subgraphs/')) return { edgeKey: edgeKeys(graph.edges)[Number(edge[1])] };
    return {};
}
