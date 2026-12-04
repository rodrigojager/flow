import { isRecord, type FlowStudioProviderAdapter, type FlowStudioRunnerOutput } from 'flow-studio-shared';
import { FlowStandaloneProviderService } from './standalone-provider';
import * as anthropic from './providers/anthropic';
import * as google from './providers/google';
import * as openaiChat from './providers/openai-chat';
import * as openaiResponses from './providers/openai-responses';
import { parseJson, resolveProviderTarget, stringValue, type FlowProviderCall, type FlowProviderProtocol, type FlowProviderUsage } from './providers/transport';

const PROTOCOLS: Record<FlowProviderProtocol, FlowProviderCall> = {
    'openai-chat': openaiChat.call,
    'openai-responses': openaiResponses.call,
    anthropic: anthropic.call,
    google: google.call
};

/**
 * Flow's own providers as a runner. One call speaks one turn: with `tools`, the model may answer with tool uses,
 * which the engine runs and sends back in `turns` (ADR-0017); otherwise its JSON answer becomes the step's outputs.
 */
export function createStandaloneProviderAdapter(service = new FlowStandaloneProviderService()): FlowStudioProviderAdapter {
    return async args => {
        const providerId = args.runner.providerId;
        if (!providerId || providerId === 'flow') throw new Error('O runner standalone precisa de um providerId específico. Selecione um modelo no catálogo do Flow.');
        const requested = args.model?.modelId || args.runner.modelId;
        const modelId = stripProviderPrefix(providerId, requested);
        if (!modelId || modelId === 'default') throw new Error(`Selecione um modelo específico de ${providerId}.`);
        const prompt = runnerPrompt(args.prompt, args.input, Object.keys(args.node.outputs || {}));
        const timeoutMs = args.runner.timeoutMs || args.node.timeoutMs || 10 * 60_000;
        const signal = combineSignals(args.signal, AbortSignal.timeout(timeoutMs));
        const target = await resolveProviderTarget(service, providerId, modelId);
        const result = await PROTOCOLS[target.protocol](target, {
            model: modelId, prompt, tools: args.tools, turns: args.turns,
            reasoning: args.runner.reasoningEffort, maxOutput: args.model?.maxOutputTokens
        }, signal);
        if (result.toolUses.length) {
            return { output: {}, toolUses: result.toolUses, ...(result.text ? { text: result.text } : {}), ...(result.state ? { turnState: result.state } : {}), usage: result.usage };
        }
        return normalizeRunnerOutput(result.text, result.usage, args.node.id);
    };
}

export interface FlowStandaloneTextResult {
    text: string;
    usage?: FlowProviderUsage;
}

/** One prompt, one text answer, no tools (authoring and the CLI's own calls). */
export async function runStandaloneProviderText(
    service: FlowStandaloneProviderService,
    providerId: string,
    modelId: string,
    prompt: string,
    reasoning?: string,
    maxOutput?: number,
    signal: AbortSignal = AbortSignal.timeout(10 * 60_000)
): Promise<FlowStandaloneTextResult> {
    const target = await resolveProviderTarget(service, providerId, modelId);
    const result = await PROTOCOLS[target.protocol](target, { model: modelId, prompt, reasoning, maxOutput }, signal);
    return { text: result.text, usage: result.usage };
}

function runnerPrompt(prompt: string, input: Record<string, unknown>, expected: string[]): string {
    return [
        prompt,
        '',
        'Responda ao Flow com um objeto JSON e nenhum texto fora dele.',
        `Formato: {"output":{${expected.map(key => `"${key}":null`).join(',')}},"summary":"resumo"}.`,
        `Contexto de entrada: ${JSON.stringify(input)}`
    ].join('\n');
}

function normalizeRunnerOutput(text: string, usage: FlowStandaloneTextResult['usage'], nodeId: string): FlowStudioRunnerOutput {
    const parsed = parseStructuredText(text);
    if (isRecord(parsed) && (isRecord(parsed.output) || typeof parsed.summary === 'string')) {
        return { output: isRecord(parsed.output) ? parsed.output : {}, summary: stringValue(parsed.summary), usage };
    }
    const result = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    return { output: { result, [nodeId]: result }, summary: result.slice(0, 500), usage };
}

function stripProviderPrefix(providerId: string, value: string | undefined): string | undefined {
    if (!value) return undefined;
    return value.startsWith(`${providerId}/`) ? value.slice(providerId.length + 1) : value;
}

function parseStructuredText(value: string): unknown {
    const trimmed = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const direct = parseJson(trimmed);
    if (typeof direct !== 'string') return direct;
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    return start >= 0 && end > start ? parseJson(trimmed.slice(start, end + 1)) : trimmed;
}

function combineSignals(...values: Array<AbortSignal | undefined>): AbortSignal {
    const signals = values.filter((value): value is AbortSignal => value !== undefined);
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
}
