/**
 * AI presets: palette items that insert already configured nodes (an agent, and for Classify a router with one End per
 * category), never a new node type. Prompts are keys of the `presets` bundle; the inserted node holds the text in the
 * Studio's language at insertion.
 */
import type { FlowStudioEdge, FlowStudioGraph, FlowStudioNode, FlowStudioNodeNeed, FlowStudioRunnerBinding } from 'flow-studio-shared';
import { currentLocale, t } from '../../i18n';
import { uniqueNodeId } from './blocks';

export type AiPresetId = 'summarize' | 'translate' | 'classify' | 'writeAndRunCode' | 'browseWeb' | 'processMedia';
export type AiPresetOption = 'length' | 'language' | 'categories';
export type SummaryLength = 'short' | 'medium' | 'long';

export interface AiPreset {
    id: AiPresetId;
    /** State path the agent's `result` is written to. */
    output: string;
    needs?: FlowStudioNodeNeed[];
    /** Options asked in a small modal before inserting; none inserts at once. */
    options: AiPresetOption[];
}

export const AI_PRESETS: AiPreset[] = [
    { id: 'summarize', output: 'summary', options: ['length'] },
    { id: 'translate', output: 'translation', options: ['language'] },
    { id: 'classify', output: 'classification.category', options: ['categories'] },
    { id: 'writeAndRunCode', output: 'result', needs: ['code'], options: [] },
    { id: 'browseWeb', output: 'findings', needs: ['browser'], options: [] },
    { id: 'processMedia', output: 'files', needs: ['media'], options: [] }
];

export const SUMMARY_LENGTHS: SummaryLength[] = ['short', 'medium', 'long'];
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 12;

/** The runners with code, browser and media tools; Codex first, OpenCode as the fallback. */
const ABILITY_BINDING: FlowStudioRunnerBinding = { providerId: 'codex', fallbacks: [{ providerId: 'opencode' }] };

/** The input a preset reads: what the Input block writes by default. */
const INPUT_REFERENCE = '{{flow.request}}';

const GRID_X = 300;
const GRID_Y = 120;

export function aiPreset(presetId: string): AiPreset | undefined {
    return AI_PRESETS.find(preset => preset.id === presetId);
}

/** The options a preset's modal starts with: a short summary, the Studio's language, no categories. */
export function presetDefaults(presetId: string): Record<string, string> {
    switch (presetId) {
        case 'summarize': return { length: 'short' };
        case 'translate': return { language: t(`aiPresets.languageNames.${currentLocale()}`) };
        case 'classify': return { categories: '' };
        default: return {};
    }
}

/** Categories typed one per line or separated by commas, trimmed, without blanks or case-insensitive repeats. */
export function parseCategories(text: string): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of text.split(/[\n,]/)) {
        const category = raw.trim();
        const key = category.toLowerCase();
        if (!category || seen.has(key)) continue;
        seen.add(key);
        result.push(category);
    }
    return result;
}

/** The translated problem with a preset's options, or `undefined` when they can be inserted. */
export function presetOptionsError(presetId: string, options: Record<string, string>): string | undefined {
    if (presetId === 'translate' && !options.language?.trim()) return t('aiPresets.errors.language');
    if (presetId === 'classify') {
        const count = parseCategories(options.categories ?? '').length;
        if (count < MIN_CATEGORIES || count > MAX_CATEGORIES) return t('aiPresets.errors.categories', { min: MIN_CATEGORIES, max: MAX_CATEGORIES, count });
    }
    return undefined;
}

function promptFor(preset: AiPreset, options: Record<string, string>, categories: string[]): string {
    const params: Record<string, unknown> = {};
    if (preset.id === 'summarize') params.length = SUMMARY_LENGTHS.includes(options.length as SummaryLength) ? options.length : 'short';
    if (preset.id === 'translate') params.language = options.language.trim();
    if (preset.id === 'classify') params.categories = categories.join(', ');
    return `${t(`aiPresets.${preset.id}.prompt`, params)}\n\n${INPUT_REFERENCE}`;
}

// Mirrors the engine's forbidden expression names: a category spelled like one is written with escaped letters.
const FORBIDDEN_NAMES = /\b(?:constructor|prototype|__proto__|process|require|module|exports|global|globalThis|Function|eval|WebAssembly)\b/iu;

/** A JSON string literal of `text` that passes the engine's safe-expression check. */
function safeLiteral(text: string): string {
    const literal = JSON.stringify(text);
    return FORBIDDEN_NAMES.test(literal) ? literal.replace(/[A-Za-z]/g, letter => `\\u${letter.charCodeAt(0).toString(16).padStart(4, '0')}`) : literal;
}

/** The guard of a Classify branch: the category answered, trimmed and case-insensitive. */
export function categoryGuard(category: string): string {
    return `String(context?.["classification"]?.["category"] ?? "").trim().toLowerCase() === ${safeLiteral(category.trim().toLowerCase())}`;
}

/**
 * The nodes and edges a preset adds to `graph` at `position`, with ids unused in the graph. Throws when the options are
 * invalid (see `presetOptionsError`).
 */
export function createPreset(graph: FlowStudioGraph, presetId: string, position: { x: number; y: number }, options: Record<string, string>): { nodes: FlowStudioNode[]; edges: FlowStudioEdge[] } {
    const preset = aiPreset(presetId);
    if (!preset) throw new Error(t('aiPresets.errors.unknown', { presetId }));
    const merged = { ...presetDefaults(presetId), ...options };
    const problem = presetOptionsError(presetId, merged);
    if (problem) throw new Error(problem);
    const categories = preset.id === 'classify' ? parseCategories(merged.categories) : [];

    const nodes: FlowStudioNode[] = [];
    const taken: FlowStudioGraph = { ...graph, nodes: [...graph.nodes] };
    const add = (node: Omit<FlowStudioNode, 'id'>, base: string): FlowStudioNode => {
        const created = { id: uniqueNodeId(taken, base), ...node } as FlowStudioNode;
        taken.nodes.push(created);
        nodes.push(created);
        return created;
    };

    const agent = add({
        type: 'agent',
        label: t(`aiPresets.${preset.id}.label`),
        prompt: promptFor(preset, merged, categories),
        runner: structuredClone(ABILITY_BINDING),
        outputs: { result: preset.output },
        ...(preset.needs ? { needs: [...preset.needs] } : {}),
        position
    }, preset.id.replace(/([A-Z])/g, '-$1'));
    if (preset.id !== 'classify') return { nodes, edges: [] };

    const router = add({ type: 'router', label: t('aiPresets.classify.router'), position: { x: position.x + GRID_X, y: position.y } }, 'route-category');
    const edges: FlowStudioEdge[] = [{ from: agent.id, to: router.id }];
    const endAt = (index: number) => ({ x: position.x + 2 * GRID_X, y: position.y + (index - categories.length / 2) * GRID_Y });
    categories.forEach((category, index) => {
        const end = add({ type: 'end', label: category, position: endAt(index) }, category);
        edges.push({ from: router.id, to: end.id, guard: categoryGuard(category), label: category, priority: index });
    });
    const other = add({ type: 'end', label: t('aiPresets.classify.other'), position: endAt(categories.length) }, 'other');
    edges.push({ from: router.id, to: other.id, label: t('aiPresets.classify.other'), priority: categories.length });
    return { nodes, edges };
}
