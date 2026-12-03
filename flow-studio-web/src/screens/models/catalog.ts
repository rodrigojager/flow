/**
 * Shapes of the provider catalog answered by `GET /api/providers` (FlowProviderCatalog of the CLI's provider broker).
 * The API client types the catalog loosely; this module reads it into these shapes and never trusts missing fields.
 */
import type { ProviderCatalog } from '../../api/client';
import { t } from '../../i18n';

export interface AuthPrompt {
    type: 'text' | 'select';
    key: string;
    message: string;
    placeholder?: string;
    optional?: boolean;
    options?: Array<{ label: string; value: string; hint?: string }>;
    when?: { key: string; op: 'eq' | 'neq'; value: string };
}

export interface AuthMethod {
    type: 'oauth' | 'api';
    label: string;
    prompts?: AuthPrompt[];
    method?: number;
    source?: string;
}

export interface CatalogModel {
    id: string;
    reference: string;
    name: string;
    status?: string;
    contextWindow?: number;
    costPerMTokPrompt?: number;
    costPerMTokOutput?: number;
    capabilities: string[];
}

export interface CatalogProvider {
    id: string;
    name: string;
    connected: boolean;
    defaultModel?: string;
    authMethods: AuthMethod[];
    models: CatalogModel[];
}

export interface Catalog {
    source: string;
    connected: string[];
    providers: CatalogProvider[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function readModel(value: unknown): CatalogModel | undefined {
    if (!isRecord(value) || !text(value.id)) return undefined;
    const id = value.id as string;
    return {
        id,
        reference: text(value.reference) ?? id,
        name: text(value.name) ?? id,
        status: text(value.status),
        contextWindow: num(value.contextWindow),
        costPerMTokPrompt: num(value.costPerMTokPrompt),
        costPerMTokOutput: num(value.costPerMTokOutput),
        capabilities: Array.isArray(value.capabilities) ? value.capabilities.filter((item): item is string => typeof item === 'string') : []
    };
}

function readProvider(value: unknown): CatalogProvider | undefined {
    if (!isRecord(value) || !text(value.id)) return undefined;
    const id = value.id as string;
    return {
        id,
        name: text(value.name) ?? id,
        connected: value.connected === true,
        defaultModel: text(value.defaultModel),
        authMethods: Array.isArray(value.authMethods) ? (value.authMethods.filter(isRecord) as unknown as AuthMethod[]) : [],
        models: Array.isArray(value.models) ? value.models.map(readModel).filter((model): model is CatalogModel => Boolean(model)) : []
    };
}

export function readCatalog(raw: ProviderCatalog): Catalog {
    return {
        source: text(raw.source) ?? '',
        connected: Array.isArray(raw.connected) ? raw.connected.filter((item): item is string => typeof item === 'string') : [],
        providers: (raw.providers ?? []).map(readProvider).filter((provider): provider is CatalogProvider => Boolean(provider))
    };
}

/** The methods a provider offers; an API key when the catalog lists none (as the current Studio did). */
export function authMethodsOf(provider: CatalogProvider): AuthMethod[] {
    return provider.authMethods.length ? provider.authMethods : [{ type: 'api', label: t('models.connect.apiKey'), source: 'flow' }];
}

/** Prompts shown for the current inputs (a prompt with `when` depends on another prompt's answer). */
export function visiblePrompts(method: AuthMethod | undefined, inputs: Record<string, string>): AuthPrompt[] {
    return (method?.prompts ?? []).filter(prompt => {
        if (!prompt.when) return true;
        const matches = inputs[prompt.when.key] === prompt.when.value;
        return prompt.when.op === 'eq' ? matches : !matches;
    });
}
