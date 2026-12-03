import type { FlowStudioGraph, StartRunRequest } from '../../api/client';

/** Per-run options of the New run dialog. Empty strings mean "keep the flow's own setting". */
export interface RunOptions {
    mode: 'real' | 'simulated';
    /** `provider/model`, as `flow run --model` takes it. */
    model: string;
    maxSteps: string;
    maxCostUsd: string;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = { mode: 'real', model: '', maxSteps: '', maxCostUsd: '' };

const positive = (text: string): number | undefined => {
    const value = Number(text);
    return text.trim() && Number.isFinite(value) && value > 0 ? value : undefined;
};

/** A per-run cost budget never raises the flow's own budget. */
function withCostBudget(graph: FlowStudioGraph, maxCostUsd: number | undefined): FlowStudioGraph {
    if (maxCostUsd === undefined) return graph;
    const current = graph.budget?.maxCostUsd;
    return { ...graph, budget: { ...graph.budget, maxCostUsd: current === undefined ? maxCostUsd : Math.min(current, maxCostUsd) } };
}

/** The body of `POST /api/runs` for one run of `graph` (read from `path`) with `input` and `options`. */
export function buildRunRequest(graph: FlowStudioGraph, path: string, input: Record<string, unknown>, options: RunOptions): StartRunRequest {
    const maxSteps = positive(options.maxSteps);
    return {
        graph: withCostBudget(graph, positive(options.maxCostUsd)),
        path,
        input,
        ...(options.mode === 'simulated' ? { simulate: true } : {}),
        ...(options.model.trim() ? { defaultProvider: options.model.trim() } : {}),
        ...(maxSteps !== undefined ? { maxSteps: Math.floor(maxSteps) } : {})
    };
}

const quote = (text: string): string => (/^[\w./:@=-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`);

/** The `flow run` command equivalent to the run (POSIX shell quoting). The cost budget has no CLI flag. */
export function cliEquivalent(path: string, input: Record<string, unknown>, options: RunOptions): string {
    const parts = ['flow', 'run', quote(path)];
    if (Object.keys(input).length) parts.push('--input', quote(JSON.stringify(input)));
    if (options.model.trim()) parts.push('--model', quote(options.model.trim()));
    const maxSteps = positive(options.maxSteps);
    if (maxSteps !== undefined) parts.push('--max-steps', String(Math.floor(maxSteps)));
    if (options.mode === 'simulated') parts.push('--simulate');
    return parts.join(' ');
}
