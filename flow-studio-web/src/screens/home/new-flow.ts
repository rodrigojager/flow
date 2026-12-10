import type { FlowStudioGraph } from '../../api/client';
import { fold } from '../../i18n/fold';

/** An empty flow to build by hand: a Start block connected to an End block. */
export function blankFlowGraph(labels: { name: string; start: string; end: string }, now = Date.now()): FlowStudioGraph {
    const graph: FlowStudioGraph = {
        format: 'flow',
        id: `flow-${now}`,
        name: labels.name,
        start: 'start',
        budget: { maxSteps: 50, maxDurationMs: 600_000 },
        // Room between the two blocks for the first blocks dragged in from the palette.
        nodes: [
            { id: 'start', type: 'input', label: labels.start, next: 'end', position: { x: 160, y: 192 } },
            { id: 'end', type: 'end', label: labels.end, position: { x: 520, y: 192 } }
        ],
        edges: [{ id: 'start-end', from: 'start', to: 'end' }]
    };
    return graph;
}

/** Names Windows refuses as a file name, whatever the extension. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/**
 * A workspace path for a flow saved for the first time (a draft): `<name>.graph.json` at the workspace root, with
 * `-2`, `-3`... when `taken` (workspace-relative paths) already has it. A draft never overwrites an existing flow.
 */
export function newFlowPath(name: string | undefined, taken: readonly string[]): string {
    const words = fold(name ?? '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'flow';
    const slug = RESERVED_NAMES.test(words) ? `${words}-flow` : words;
    const used = new Set(taken.map(path => path.replace(/\\/g, '/').toLowerCase()));
    for (let index = 1; ; index += 1) {
        const candidate = `${slug}${index > 1 ? `-${index}` : ''}.graph.json`;
        if (!used.has(candidate)) return candidate;
    }
}
