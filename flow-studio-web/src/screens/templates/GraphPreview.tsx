import { useEffect, useMemo, useState } from 'react';
import type { FlowStudioGraph } from 'flow-studio-shared';
import { autoLayout, NODE_HEIGHT, NODE_WIDTH, nodeTypeMeta, type XY } from '../../graph';
import { t } from '../../i18n';

const PAD = 24;

/** Saved positions when every node has one (a graph saved from the editor), else none: the preview lays it out. */
function savedPositions(graph: FlowStudioGraph): Record<string, XY> | undefined {
    const positions: Record<string, XY> = {};
    for (const node of graph.nodes) {
        const position = node.position;
        if (!position) return undefined;
        positions[node.id] = { x: position.x, y: position.y };
    }
    return positions;
}

/** A fallback when the layout fails: the nodes in one row, in graph order. */
function rowPositions(graph: FlowStudioGraph): Record<string, XY> {
    return Object.fromEntries(graph.nodes.map((node, index) => [node.id, { x: index * (NODE_WIDTH + 64), y: 0 }]));
}

/**
 * The graph drawn as SVG, each step coloured by its family (`src/graph/catalog.ts`): small tinted boxes on a card,
 * boxes with labels in the preview drawer. Laid out on the client (`src/graph/layout.ts`) unless the graph keeps
 * the positions the editor saved.
 */
export function GraphPreview({ graph, large }: { graph: FlowStudioGraph; large?: boolean }) {
    const saved = useMemo(() => savedPositions(graph), [graph]);
    const [laidOut, setLaidOut] = useState<Record<string, XY>>();
    useEffect(() => {
        if (saved) return;
        let alive = true;
        autoLayout(graph).then(
            positions => { if (alive) setLaidOut(positions); },
            () => { if (alive) setLaidOut(rowPositions(graph)); }
        );
        return () => { alive = false; };
    }, [graph, saved]);
    const positions = saved ?? laidOut;
    if (!positions || !graph.nodes.length) return <div className={large ? 'fs-tpl-graph fs-tpl-graph--large' : 'fs-tpl-graph'} aria-hidden="true" />;

    const placed = graph.nodes.filter(node => positions[node.id]);
    const xs = placed.map(node => positions[node.id].x);
    const ys = placed.map(node => positions[node.id].y);
    const left = Math.min(...xs) - PAD;
    const top = Math.min(...ys) - PAD;
    const width = Math.max(...xs) + NODE_WIDTH + PAD - left;
    const height = Math.max(...ys) + NODE_HEIGHT + PAD - top;
    const edges = graph.edges.filter(edge => positions[edge.from] && positions[edge.to]).map((edge, index) => {
        const from = positions[edge.from];
        const to = positions[edge.to];
        const x1 = from.x + NODE_WIDTH;
        const y1 = from.y + NODE_HEIGHT / 2;
        const x2 = to.x;
        const y2 = to.y + NODE_HEIGHT / 2;
        const middle = (x1 + x2) / 2;
        return <path key={index} className="fs-tpl-graph__edge" d={`M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`} />;
    });

    return (
        <svg
            className={large ? 'fs-tpl-graph fs-tpl-graph--large' : 'fs-tpl-graph'}
            viewBox={`${left} ${top} ${width} ${height}`}
            role="img"
            aria-label={t('templates.graph.aria', { count: graph.nodes.length })}
            data-testid="template-graph"
        >
            {edges}
            {placed.map(node => {
                const { x, y } = positions[node.id];
                const family = nodeTypeMeta(node.type).family;
                return (
                    <g key={node.id} className={`fs-tpl-graph__node fs-tpl-fam-${family}`}>
                        <title>{node.label}</title>
                        <rect className="fs-tpl-graph__box" x={x} y={y} width={NODE_WIDTH} height={NODE_HEIGHT} rx={large ? 14 : 12} />
                        {large ? (
                            <>
                                <rect className="fs-tpl-graph__bar" x={x} y={y + 12} width={5} height={NODE_HEIGHT - 24} rx={2} />
                                <text className="fs-tpl-graph__type" x={x + 20} y={y + 32}>{t(`graph.types.${node.type}`)}</text>
                                <text className="fs-tpl-graph__label" x={x + 20} y={y + 60}>{node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}</text>
                            </>
                        ) : (
                            <>
                                <rect className="fs-tpl-graph__bar" x={x + 20} y={y + 26} width={NODE_WIDTH * 0.55} height={10} rx={5} />
                                <rect className="fs-tpl-graph__line" x={x + 20} y={y + 48} width={NODE_WIDTH * 0.35} height={9} rx={4.5} />
                            </>
                        )}
                    </g>
                );
            })}
        </svg>
    );
}
