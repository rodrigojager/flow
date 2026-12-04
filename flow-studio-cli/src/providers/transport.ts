import { isRecord, type FlowStudioToolSpec, type FlowStudioToolTurn, type FlowStudioToolUse } from 'flow-studio-shared';
import type { FlowStandaloneCredential, FlowStandaloneProviderService } from '../standalone-provider';

/** The wire protocol one model speaks. */
export type FlowProviderProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'google';

/** Where and how one model is called: its protocol, endpoint and stored credential. */
export interface FlowProviderTarget {
    protocol: FlowProviderProtocol;
    baseURL: string;
    credential?: FlowStandaloneCredential;
}

/** One model turn: the prompt, the tools it may call and the earlier turns that asked for tools, with their results. */
export interface FlowProviderCallRequest {
    model: string;
    prompt: string;
    tools?: FlowStudioToolSpec[];
    turns?: FlowStudioToolTurn[];
    reasoning?: string;
    maxOutput?: number;
}

export interface FlowProviderUsage { inputTokens?: number; outputTokens?: number; costUsd?: number }

/** The model's answer to one turn: its text, the tools it asks for and the protocol's own state of the turn. */
export interface FlowProviderCallResult {
    text: string;
    toolUses: FlowStudioToolUse[];
    usage?: FlowProviderUsage;
    state?: Record<string, unknown>;
}

export type FlowProviderCall = (target: FlowProviderTarget, request: FlowProviderCallRequest, signal: AbortSignal) => Promise<FlowProviderCallResult>;

const DEFAULT_ENDPOINTS: Record<string, string> = {
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com/v1',
    google: 'https://generativelanguage.googleapis.com/v1beta',
    groq: 'https://api.groq.com/openai/v1',
    xai: 'https://api.x.ai/v1',
    mistral: 'https://api.mistral.ai/v1',
    deepinfra: 'https://api.deepinfra.com/v1/openai',
    cerebras: 'https://api.cerebras.ai/v1',
    togetherai: 'https://api.together.xyz/v1',
    perplexity: 'https://api.perplexity.ai',
    openrouter: 'https://openrouter.ai/api/v1',
    opencode: 'https://opencode.ai/zen/v1',
    'opencode-go': 'https://opencode.ai/zen/go/v1'
};

/** Finds the provider in the catalog, its credential, its endpoint and the protocol its models speak. */
export async function resolveProviderTarget(service: FlowStandaloneProviderService, providerId: string, modelId: string): Promise<FlowProviderTarget> {
    const provider = await service.provider(providerId);
    if (!provider) throw new Error(`Provider "${providerId}" não existe no catálogo standalone do Flow.`);
    const models = isRecord(provider.models) ? provider.models : {};
    const model = isRecord(models[modelId]) ? models[modelId] : undefined;
    const credential = await service.credential(providerId);
    const env = Array.isArray(provider.env) ? provider.env : [];
    if (!credential && env.length > 0) throw new Error(`Provider "${providerId}" não está conectado. Use "flow providers login ${providerId}" ou o botão Modelos.`);
    const modelProvider = model && isRecord(model.provider) ? model.provider : {};
    const packageName = stringValue(modelProvider.npm) || stringValue(provider.npm);
    const baseURL = credential?.baseURL || stringValue(modelProvider.api) || stringValue(provider.api) || DEFAULT_ENDPOINTS[providerId];
    if (!baseURL) throw new Error(`O provider "${providerId}" exige uma Base URL no modo standalone. Reconecte-o e informe o endpoint, ou use OpenCode como host opcional.`);
    const declared = credential?.protocol && credential.protocol !== 'auto' ? credential.protocol : inferProtocol(packageName, providerId);
    const protocol: FlowProviderProtocol = declared === 'anthropic' || declared === 'google'
        ? declared
        : providerId === 'openai' && packageName === '@ai-sdk/openai' ? 'openai-responses' : 'openai-chat';
    return { protocol, baseURL, ...(credential ? { credential } : {}) };
}

function inferProtocol(packageName: string | undefined, providerId: string): 'openai' | 'anthropic' | 'google' {
    if (packageName?.includes('anthropic') || providerId === 'anthropic') return 'anthropic';
    if (packageName === '@ai-sdk/google' || providerId === 'google') return 'google';
    return 'openai';
}

/** A POST with the credential as a bearer token (the OpenAI-compatible protocols). */
export async function providerFetch(endpoint: URL, credential: FlowStandaloneCredential | undefined, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    const headers = {
        'Content-Type': 'application/json',
        ...(credential?.apiKey ? { Authorization: `Bearer ${credential.apiKey}` } : {}),
        ...(credential?.headers || {})
    };
    return rawJsonFetch(endpoint, headers, body, signal);
}

/** A JSON POST that never follows a redirect, so a credential cannot be sent elsewhere. */
export async function rawJsonFetch(endpoint: URL, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    validateEndpoint(endpoint);
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual' });
    const text = await response.text();
    if (response.status >= 300 && response.status < 400) throw new Error(`O provider tentou redirecionar a credencial para ${response.headers.get('location') || 'outro endpoint'}; redirects foram bloqueados.`);
    const parsed = parseJson(text);
    if (!response.ok) {
        const record = isRecord(parsed) ? parsed : {};
        const detail = isRecord(record.error) ? stringValue(record.error.message) : stringValue(record.message);
        throw new Error(`Provider respondeu ${response.status}${detail ? `: ${detail}` : ''}.`);
    }
    if (!isRecord(parsed)) throw new Error('O provider retornou JSON inválido.');
    return parsed;
}

export function appendEndpoint(baseURL: string, route: string): URL {
    const base = new URL(baseURL.endsWith('/') ? baseURL : `${baseURL}/`);
    const normalizedRoute = route.replace(/^\/+/, '');
    if (base.pathname.endsWith(`/${normalizedRoute}`) || base.pathname === `/${normalizedRoute}`) return base;
    base.pathname = `${base.pathname.replace(/\/$/, '')}/${normalizedRoute}`.replace(/\/+/g, '/');
    return base;
}

export function validateEndpoint(endpoint: URL): void {
    if (endpoint.protocol === 'https:') return;
    if (endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(endpoint.hostname)) return;
    throw new Error('O endpoint do provider precisa usar HTTPS ou HTTP em loopback.');
}

export function normalizeUsage(value: unknown): FlowProviderUsage | undefined {
    if (!isRecord(value)) return undefined;
    return {
        inputTokens: numberValue(value.input_tokens) ?? numberValue(value.prompt_tokens) ?? numberValue(value.promptTokenCount),
        outputTokens: numberValue(value.output_tokens) ?? numberValue(value.completion_tokens) ?? numberValue(value.candidatesTokenCount)
    };
}

/** The model's tool input: an object, or an object parsed from JSON text; anything else is an empty input. */
export function toolInput(value: unknown): Record<string, unknown> {
    if (isRecord(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return {};
    const parsed = parseJson(value);
    return isRecord(parsed) ? parsed : {};
}

/** A tool result as text for protocols without an error flag. */
export function resultText(result: { content: string; isError?: boolean }): string {
    return result.isError ? `ERROR: ${result.content}` : result.content;
}

export function parseJson(value: string): unknown {
    try { return JSON.parse(value) as unknown; } catch { return value; }
}

export function stringValue(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
