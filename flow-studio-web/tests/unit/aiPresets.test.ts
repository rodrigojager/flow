import { afterEach, describe, expect, it } from 'vitest';
import { runFlowStudioGraph, validateFlowStudioGraph, type FlowStudioGraph } from 'flow-studio-shared';
import { NODE_TYPES } from '../../src/graph/catalog';
import { setLocale } from '../../src/i18n';
import { PRESET_ITEMS } from '../../src/screens/editor/blocks';
import { AI_PRESETS, categoryGuard, createPreset, parseCategories, presetDefaults, presetOptionsError } from '../../src/screens/editor/aiPresets';

const empty = (): FlowStudioGraph => ({ format: 'flow', id: 'presets', name: 'Presets', start: '', nodes: [], edges: [] });

const OPTIONS: Record<string, Record<string, string>> = {
    summarize: { length: 'medium' },
    translate: { language: 'French' },
    classify: { categories: 'invoice\nreceipt, contract' }
};

/** The graph the editor commits after inserting a preset into an empty graph. */
function inserted(presetId: string, options = OPTIONS[presetId] ?? {}): FlowStudioGraph {
    const { nodes, edges } = createPreset(empty(), presetId, { x: 0, y: 0 }, options);
    return { ...empty(), start: nodes[0].id, nodes, edges };
}

afterEach(() => setLocale('en'));

describe('AI presets', () => {
    it('has one palette item per preset, each inserting an agent', () => {
        expect(PRESET_ITEMS.map(item => item.id)).toEqual(AI_PRESETS.map(preset => preset.id));
        expect(PRESET_ITEMS.every(item => item.group === 'aiTasks' && item.type === 'agent')).toBe(true);
    });

    it.each(AI_PRESETS.map(preset => preset.id))('inserts %s as nodes of existing types that validate without errors', presetId => {
        const graph = inserted(presetId);
        expect(graph.nodes.every(node => (NODE_TYPES as readonly string[]).includes(node.type))).toBe(true);
        const result = validateFlowStudioGraph(graph);
        expect(result.errors).toEqual([]);
        expect(result.warnings.filter(issue => issue.code === 'node.needs')).toEqual([]);
        const agent = graph.nodes[0];
        expect(agent.type).toBe('agent');
        expect(agent.outputs).toEqual({ result: AI_PRESETS.find(preset => preset.id === presetId)!.output });
        expect(agent.prompt).toContain('{{flow.request}}');
    });

    it('sets needs and the Codex runner with an OpenCode fallback on the presets that need runner abilities', () => {
        for (const [presetId, need] of [['writeAndRunCode', 'code'], ['browseWeb', 'browser'], ['processMedia', 'media']] as const) {
            const [agent] = inserted(presetId).nodes;
            expect(agent.needs).toEqual([need]);
            expect(agent.runner).toEqual({ providerId: 'codex', fallbacks: [{ providerId: 'opencode' }] });
        }
        expect(inserted('summarize').nodes[0].needs).toBeUndefined();
    });

    it('writes the options into the prompt in the Studio language at insertion', () => {
        expect(inserted('translate').nodes[0].prompt).toContain('into French');
        expect(inserted('summarize').nodes[0].prompt).toContain('one or two paragraphs');
        setLocale('pt-BR');
        const [agent] = inserted('summarize', { length: 'short' }).nodes;
        expect(agent.label).toBe('Resumir');
        expect(agent.prompt).toMatch(/^Resuma o texto abaixo/);
        expect(presetDefaults('translate').language).toBe('português do Brasil');
    });

    it('checks the options: a target language, and 2 to 12 different categories', () => {
        expect(presetOptionsError('translate', { language: ' ' })).toBeTruthy();
        expect(parseCategories('A, a\n b ,,')).toEqual(['A', 'b']);
        expect(presetOptionsError('classify', { categories: 'one' })).toBeTruthy();
        expect(presetOptionsError('classify', { categories: Array.from({ length: 13 }, (_, index) => `c${index}`).join(',') })).toBeTruthy();
        expect(presetOptionsError('classify', { categories: 'a, b' })).toBeUndefined();
        expect(() => createPreset(empty(), 'classify', { x: 0, y: 0 }, { categories: 'only' })).toThrow();
    });

    it('builds Classify as an agent, a router with one guarded branch per category and an Other end', () => {
        const graph = inserted('classify');
        expect(graph.nodes.map(node => node.type)).toEqual(['agent', 'router', 'end', 'end', 'end', 'end']);
        expect(graph.nodes.slice(2).map(node => node.label)).toEqual(['invoice', 'receipt', 'contract', 'Other']);
        const fromRouter = graph.edges.filter(edge => edge.from === graph.nodes[1].id);
        expect(fromRouter.map(edge => Boolean(edge.guard))).toEqual([true, true, true, false]);
    });

    it('keeps guards valid for categories spelled like a forbidden expression name', () => {
        const graph = inserted('classify', { categories: 'Process, Global' });
        expect(validateFlowStudioGraph(graph).errors).toEqual([]);
        expect(categoryGuard('Process')).not.toMatch(/process/i);
    });

    it('runs a Classify graph to the End of the category the agent answers, trimmed and case-insensitive', async () => {
        // Like the palette's Agent, a preset leaves permissions to the flow: this flow allows invoking a runner.
        const graph: FlowStudioGraph = { ...inserted('classify'), permissions: { allow: ['runner:invoke'] } };
        const result = await runFlowStudioGraph({
            graph,
            simulationMode: true,
            input: { request: 'Invoice #42, due in 30 days' },
            runnerAdapters: { codex: async () => ({ output: { result: '  Invoice \n' } }) }
        });
        expect(result.status, result.error).toBe('completed');
        const invoice = graph.nodes.find(node => node.type === 'end' && node.label === 'invoice')!;
        expect(result.events.some(event => event.nodeId === invoice.id)).toBe(true);
        const others = graph.nodes.filter(node => node.type === 'end' && node.id !== invoice.id).map(node => node.id);
        expect(result.events.some(event => others.includes(event.nodeId ?? ''))).toBe(false);
    });
});
