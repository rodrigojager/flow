/**
 * Auto layout with elkjs (layered, left to right). elkjs is loaded on first use so it stays out of the first paint.
 * Back edges (`outcome: "back"`) are left out of the layering so loops do not stretch the layout.
 */
import type { FlowStudioGraph } from 'flow-studio-shared';
import { GRID, implicitLinks, NODE_HEIGHT, NODE_WIDTH, type XY } from './model';

export async function autoLayout(graph: FlowStudioGraph, sizes: Record<string, { width: number; height: number }> = {}): Promise<Record<string, XY>> {
    const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
    const elk = new ELK();
    const ids = new Set(graph.nodes.map(node => node.id));
    const result = await elk.layout({
        id: 'root',
        layoutOptions: {
            'elk.algorithm': 'layered',
            'elk.direction': 'RIGHT',
            'elk.spacing.nodeNode': '40',
            'elk.layered.spacing.nodeNodeBetweenLayers': '72',
            'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF'
        },
        children: graph.nodes.map(node => ({ id: node.id, width: sizes[node.id]?.width ?? NODE_WIDTH, height: sizes[node.id]?.height ?? NODE_HEIGHT })),
        edges: [
            ...graph.edges.filter(edge => edge.outcome !== 'back' && ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to),
            // Transitions held in node fields (`next`, fork, loop, decisions) order the blocks too.
            ...implicitLinks(graph)
        ].map((edge, index) => ({ id: `e${index}`, sources: [edge.from], targets: [edge.to] }))
    });
    const snap = (value: number) => Math.round(value / GRID) * GRID;
    return Object.fromEntries((result.children ?? []).map(child => [child.id, { x: snap((child.x ?? 0) + 160), y: snap((child.y ?? 0) + 96) }]));
}
