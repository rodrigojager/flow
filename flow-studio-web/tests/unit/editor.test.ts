import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blockHandlerFor, validateBlockConfig, validateFlowStudioGraph, type FlowStudioGraph } from 'flow-studio-shared';
import { blankFlowGraph, newFlowPath } from '../../src/screens/home/new-flow';
import { NODE_TYPES } from '../../src/graph/catalog';
import { edgeKeys, findFreePosition, implicitLinks, issueTarget, NODE_HEIGHT, NODE_WIDTH } from '../../src/graph/model';
import { allFieldLabelKeys, allSectionKeys, NODE_FIELDS } from '../../src/screens/editor/fields';
import { connect, duplicateNode, removeSelection, updateTrigger } from '../../src/screens/editor/graphOps';
import { createNode, paletteItem } from '../../src/screens/editor/blocks';

const catalog = (locale: string, bundle: string) => JSON.parse(readFileSync(new URL(`../../src/i18n/${locale}/${bundle}.json`, import.meta.url), 'utf-8'));

const graph = (): FlowStudioGraph => ({
    format: 'flow',
    id: 'g',
    name: 'G',
    start: 'a',
    nodes: [
        { id: 'a', type: 'input', label: 'A', position: { x: 0, y: 0 }, next: 'b' },
        { id: 'b', type: 'agent', label: 'B', position: { x: 300, y: 0 } }
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }]
});

describe('editor field catalog', () => {
    it('has an inspector for every node type', () => {
        expect(Object.keys(NODE_FIELDS).sort()).toEqual([...NODE_TYPES].sort());
        expect(NODE_TYPES).toHaveLength(32);
    });

    it('starts each run-2 block with a config its schema accepts', () => {
        for (const type of ['panel', 'documents', 'extract', 'generate_document', 'knowledge', 'database'] as const) {
            const entry = paletteItem(type)!;
            expect(entry.type, type).toBe(type);
            const node = createNode(graph(), entry, { x: 0, y: 0 });
            const handler = blockHandlerFor(type)!;
            const issues: string[] = [];
            validateBlockConfig(handler, node, (_kind, _code, message) => issues.push(message));
            expect(issues, type).toEqual([]);
        }
    });

    it('labels every field and section in English and pt-BR', () => {
        for (const locale of ['en', 'pt-BR']) {
            const editor = catalog(locale, 'editor');
            const graphBundle = catalog(locale, 'graph');
            expect(allFieldLabelKeys().filter(key => typeof editor.fields[key] !== 'string'), locale).toEqual([]);
            expect(allSectionKeys().filter(key => typeof editor.sections[key] !== 'string'), locale).toEqual([]);
            expect(NODE_TYPES.filter(type => typeof graphBundle.types[type] !== 'string'), locale).toEqual([]);
        }
    });
});

describe('graph edits', () => {
    it('keys duplicate edges apart', () => {
        expect(edgeKeys(graph().edges)).toEqual(['a->b', 'a->b#1']);
    });

    it('places a block away from the others', () => {
        const spot = findFreePosition(graph().nodes, { x: 10, y: 10 });
        for (const node of graph().nodes) {
            expect(Math.abs(node.position!.x - spot.x) >= NODE_WIDTH || Math.abs(node.position!.y - spot.y) >= NODE_HEIGHT).toBe(true);
        }
    });

    it('removes a node with its edges and next links, and moves the start', () => {
        const next = removeSelection(graph(), { nodes: ['b'], edges: [], triggers: [] });
        expect(next.nodes.map(node => node.id)).toEqual(['a']);
        expect(next.edges).toEqual([]);
        expect(next.nodes[0].next).toBeUndefined();
        expect(removeSelection(graph(), { nodes: ['a'], edges: [], triggers: [] }).start).toBe('b');
    });

    it('duplicates with a new id and the suffix', () => {
        const { graph: next, id } = duplicateNode(graph(), 'b', '(copy)');
        expect(id).toBe('b-copy');
        expect(next.nodes.at(-1)).toMatchObject({ id: 'b-copy', label: 'B (copy)', type: 'agent' });
    });

    it('connects with the next priority and ignores an existing edge', () => {
        const first = connect(graph(), 'b', 'a');
        expect(first.graph.edges.at(-1)).toEqual({ id: 'b->a', from: 'b', to: 'a', priority: 1 });
        expect(connect(first.graph, 'b', 'a').graph).toBe(first.graph);
    });

    it('drops an empty trigger list', () => {
        const withTrigger = { ...graph(), triggers: [{ id: 't', kind: 'schedule' as const, enabled: true, schedule: { every: '1h', tz: 'UTC' }, overlap: 'skip' as const, catchUp: 'once' as const, mode: 'real' as const }] };
        expect('triggers' in updateTrigger(withTrigger, 't', undefined)).toBe(false);
    });

    it('maps validation paths to nodes and edges', () => {
        expect(issueTarget(graph(), 'nodes/1/provider')).toEqual({ nodeId: 'b' });
        expect(issueTarget(graph(), '/edges/1')).toEqual({ edgeKey: 'a->b#1' });
        expect(issueTarget(graph(), 'subgraphs/x/nodes/0')).toEqual({});
    });
});

describe('transitions held in node fields', () => {
    it('lists next, fork, loop and decision links that no edge draws, to existing nodes only', () => {
        const flow = {
            format: 'flow', id: 'g', name: 'G', start: 'a',
            nodes: [
                { id: 'a', type: 'input', label: 'A', next: 'b' },
                { id: 'b', type: 'fork', label: 'B', fork: { branches: ['c', 'gone'], join: 'd' } },
                { id: 'c', type: 'agent', label: 'C', next: 'd' },
                { id: 'd', type: 'gate', label: 'D', gateDecisions: [{ id: 'ok', label: 'Approve', decision: 'approve', toNodeId: 'e' }] },
                { id: 'e', type: 'end', label: 'E' }
            ],
            edges: [{ id: 'c-d', from: 'c', to: 'd' }]
        } as unknown as FlowStudioGraph;
        expect(implicitLinks(flow)).toEqual([
            { from: 'a', to: 'b', kind: 'next' },
            { from: 'b', to: 'c', kind: 'branch' },
            { from: 'b', to: 'd', kind: 'join' },
            { from: 'd', to: 'e', kind: 'decision', label: 'Approve' }
        ]);
    });
});

describe('a new flow from the Flows home', () => {
    it('starts blank as a valid Start → End flow', () => {
        const blank = blankFlowGraph({ name: 'Novo fluxo', start: 'Início', end: 'Fim' }, 1);
        expect(blank.nodes.map(node => node.type)).toEqual(['input', 'end']);
        expect(validateFlowStudioGraph(blank)).toMatchObject({ valid: true, errors: [] });
    });

    it('saves a draft to a new file named after the flow, never over an existing one', () => {
        expect(newFlowPath('Novo fluxo', [])).toBe('novo-fluxo.graph.json');
        expect(newFlowPath('Revisão de código!', ['flow.graph.json'])).toBe('revisao-de-codigo.graph.json');
        expect(newFlowPath('Novo fluxo', ['novo-fluxo.graph.json', 'Novo-Fluxo-2.graph.json'])).toBe('novo-fluxo-3.graph.json');
        expect(newFlowPath('???', [])).toBe('flow.graph.json');
        expect(newFlowPath(undefined, [])).toBe('flow.graph.json');
        expect(newFlowPath('Con', [])).toBe('con-flow.graph.json');
        expect(newFlowPath('../../etc/passwd', [])).toBe('etc-passwd.graph.json');
    });
});
