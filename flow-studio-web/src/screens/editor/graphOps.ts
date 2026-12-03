/**
 * Pure edits of a GraphSpec made by the editor. Each returns a new graph and never touches fields outside
 * PLAN-graphspec.md.
 */
import type { FlowStudioEdge, FlowStudioGraph, FlowStudioNode, FlowStudioTrigger } from 'flow-studio-shared';
import { edgeKeys, findFreePosition, GRID, type GraphSelection, type XY } from '../../graph';
import { uniqueNodeId } from './blocks';

export function addNode(graph: FlowStudioGraph, node: FlowStudioNode): FlowStudioGraph {
    return { ...graph, nodes: [...graph.nodes, node], start: graph.nodes.length ? graph.start : node.id };
}

export function addTrigger(graph: FlowStudioGraph, trigger: FlowStudioTrigger): FlowStudioGraph {
    return { ...graph, triggers: [...(graph.triggers ?? []), trigger] };
}

export function updateNode(graph: FlowStudioGraph, id: string, next: FlowStudioNode): FlowStudioGraph {
    return { ...graph, nodes: graph.nodes.map(node => (node.id === id ? next : node)) };
}

/** Replaces (or, with `undefined`, removes) the edge with this key. */
export function updateEdge(graph: FlowStudioGraph, key: string, next: FlowStudioEdge | undefined): FlowStudioGraph {
    const keys = edgeKeys(graph.edges);
    const edges = graph.edges.flatMap((edge, index) => (keys[index] !== key ? [edge] : next ? [next] : []));
    return { ...graph, edges };
}

/** Replaces (or, with `undefined`, removes) the trigger with this id; an empty list drops `triggers`. */
export function updateTrigger(graph: FlowStudioGraph, id: string, next: FlowStudioTrigger | undefined): FlowStudioGraph {
    const triggers = (graph.triggers ?? []).flatMap(trigger => (trigger.id !== id ? [trigger] : next ? [next] : []));
    const { triggers: _drop, ...rest } = graph;
    return triggers.length ? { ...rest, triggers } : rest;
}

export function moveNodes(graph: FlowStudioGraph, positions: Record<string, XY>): FlowStudioGraph {
    return { ...graph, nodes: graph.nodes.map(node => (positions[node.id] ? { ...node, position: positions[node.id] } : node)) };
}

export function setStart(graph: FlowStudioGraph, id: string): FlowStudioGraph {
    return { ...graph, start: id };
}

/** Removes the selected nodes (with their edges and `next` links), edges and triggers. */
export function removeSelection(graph: FlowStudioGraph, selection: GraphSelection): FlowStudioGraph {
    const goneNodes = new Set(selection.nodes);
    const goneEdges = new Set(selection.edges);
    const keys = edgeKeys(graph.edges);
    const nodes = graph.nodes
        .filter(node => !goneNodes.has(node.id))
        .map(node => {
            if (!node.next || !goneNodes.has(node.next)) return node;
            const { next: _drop, ...rest } = node;
            return rest;
        });
    const edges = graph.edges.filter((edge, index) => !goneEdges.has(keys[index]) && !goneNodes.has(edge.from) && !goneNodes.has(edge.to));
    let next: FlowStudioGraph = { ...graph, nodes, edges, start: goneNodes.has(graph.start) ? nodes[0]?.id ?? '' : graph.start };
    for (const id of selection.triggers) next = updateTrigger(next, id, undefined);
    return next;
}

/** A copy of the node next to it, with a new id and `suffix` added to its name. */
export function duplicateNode(graph: FlowStudioGraph, id: string, suffix: string): { graph: FlowStudioGraph; id: string } {
    const source = graph.nodes.find(node => node.id === id);
    if (!source) return { graph, id };
    const copyId = uniqueNodeId(graph, `${source.id}-copy`);
    const at = source.position ?? { x: 0, y: 0 };
    const copy: FlowStudioNode = { ...structuredClone(source), id: copyId, label: `${source.label} ${suffix}`, position: findFreePosition(graph.nodes, { x: at.x + GRID * 2, y: at.y + GRID * 8 }) };
    return { graph: addNode(graph, copy), id: copyId };
}

/** Adds an edge `from → to` with the next priority among the edges leaving `from`; an existing one is kept. */
export function connect(graph: FlowStudioGraph, from: string, to: string): { graph: FlowStudioGraph; key?: string } {
    if (graph.edges.some(edge => edge.from === from && edge.to === to)) return { graph };
    const outgoing = graph.edges.filter(edge => edge.from === from);
    const priority = outgoing.reduce((max, edge) => Math.max(max, edge.priority ?? 0), 0) + 1;
    const ids = new Set(graph.edges.map(edge => edge.id).filter(Boolean));
    let id = `${from}->${to}`;
    for (let index = 2; ids.has(id); index += 1) id = `${from}->${to}-${index}`;
    const next = { ...graph, edges: [...graph.edges, { id, from, to, priority }] };
    return { graph: next, key: edgeKeys(next.edges).at(-1) };
}

/** The graph marker; the Studio imports only types from the shared package, so it keeps its own copy. */
const GRAPH_FORMAT = 'flow';

/** Problems that keep a JSON text from being a GraphSpec; empty when it is one. */
export function graphStructureProblems(value: unknown): string[] {
    const problems: string[] = [];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ['object'];
    const graph = value as Record<string, unknown>;
    if (graph.format !== GRAPH_FORMAT) problems.push('format');
    if (typeof graph.id !== 'string' || !graph.id) problems.push('id');
    if (typeof graph.start !== 'string') problems.push('start');
    if (!Array.isArray(graph.nodes) || graph.nodes.some(node => !node || typeof node !== 'object' || typeof (node as FlowStudioNode).id !== 'string' || typeof (node as FlowStudioNode).type !== 'string')) problems.push('nodes');
    if (!Array.isArray(graph.edges) || graph.edges.some(edge => !edge || typeof edge !== 'object' || typeof (edge as FlowStudioEdge).from !== 'string' || typeof (edge as FlowStudioEdge).to !== 'string')) problems.push('edges');
    return problems;
}
