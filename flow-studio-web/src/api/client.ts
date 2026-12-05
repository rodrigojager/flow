/**
 * Typed client for the HTTP API of `flow serve` (the routes of PLAN-graphspec.md plus the existing ones).
 * Every request carries the session token in the `X-Flow-Studio-Token` header; the events stream, which
 * EventSource cannot give headers, carries it as the `token` query parameter (both accepted by the server).
 * Feature routes whose slices have not landed answer 404; callers treat `ApiError.status === 404` as "not available yet".
 */
import type {
    FlowStudioCheckpoint,
    FlowStudioContext,
    FlowStudioDialogAnswer,
    FlowStudioDialogSource,
    FlowStudioEffectRecord,
    FlowStudioGraph,
    FlowStudioInputKind,
    FlowStudioModelProfile,
    FlowStudioRunEvent,
    FlowStudioRunResult,
    FlowStudioRunStatus,
    FlowStudioTrigger,
    FlowStudioValidationResult
} from 'flow-studio-shared';
import type { Recipe } from '@jgenui/core';

export type {
    FlowStudioGraph,
    FlowStudioRunEvent,
    FlowStudioRunStatus,
    FlowStudioValidationIssue,
    FlowStudioValidationResult
} from 'flow-studio-shared';

export const TOKEN_HEADER = 'X-Flow-Studio-Token';
/** Tells the server a call comes from the Studio, so a run it starts is manual rather than an API run. */
export const CLIENT_HEADER = 'X-Flow-Client';
export const STUDIO_CLIENT = 'studio';

// ---------- Payload types ----------

export interface FieldError {
    field: string;
    code?: string;
    message: string;
}

export interface HealthResponse { status: 'ok'; product: string; version: string; format: string; graphPath: string; workspaceRoot: string }

export interface GraphFileResponse { file: string; graph: FlowStudioGraph }
export interface SaveGraphResponse { ok: boolean; file: string; validation: FlowStudioValidationResult }

export interface GraphListing {
    path: string;
    id: string;
    name: string;
    inputKind: FlowStudioInputKind;
    triggers: FlowStudioTrigger[];
    lastRun: { id: string; status: FlowStudioRunStatus; at: string } | null;
    nextRun: string | null;
}

export interface RunTrigger { kind: string; id?: string; at?: string; [key: string]: unknown }

export interface RunRecord {
    format: string;
    id: string;
    graph: FlowStudioGraph;
    input: FlowStudioContext;
    status: FlowStudioRunStatus;
    createdAt: string;
    updatedAt: string;
    parentRunId?: string;
    trigger?: RunTrigger;
    events: FlowStudioRunEvent[];
    checkpoints: FlowStudioCheckpoint[];
    effects: FlowStudioEffectRecord[];
    result?: FlowStudioRunResult;
    error?: string;
}

export interface StartRunRequest {
    graph?: FlowStudioGraph;
    path?: string;
    input?: Record<string, unknown>;
    simulate?: boolean;
    profile?: string;
    provider?: string;
    model?: string;
    budget?: Record<string, unknown>;
    memoryApprovals?: unknown;
    [option: string]: unknown;
}

export interface HumanGateDecision { decisionId: string; action?: 'continue' | 'wait' | 'fail'; message?: string; evidence?: unknown[]; memoryApprovals?: unknown[] }
export interface ResumeRunRequest { checkpointId?: string; gate?: HumanGateDecision; signal?: Record<string, unknown>; fork?: boolean; memoryApprovals?: unknown }

export interface RunComparison { [key: string]: unknown }

export interface ProviderCatalog { providers: Array<Record<string, unknown>>; [key: string]: unknown }
export interface ProfilesResponse { path: string; profiles: FlowStudioModelProfile[] }

export interface AuthorRequest { instruction: string; profileId?: string; currentGraph?: FlowStudioGraph; constraints?: string[] }
export interface AuthorResponse { ok: boolean; graph?: FlowStudioGraph; summary?: string; assumptions?: string[]; warnings?: string[]; [key: string]: unknown }

export interface Preset { name: string; values: Record<string, unknown>; createdAt: string }

/** An open dialog: Flow's viewers, actions and channels around the recipe jgenui draws on its base catalog. */
export interface OpenDialog {
    runId: string;
    nodeId: string;
    checkpointId?: string;
    graphId: string;
    title: string;
    message?: string;
    show: Array<{ kind: string; url?: string; text?: string; title?: string; data?: unknown }>;
    actions: Array<{ id: string; label: string; validates?: boolean; [key: string]: unknown }>;
    channels?: string[];
    recipe: Recipe;
    /** Who opened it: a Dialog node, a tool call or a block. */
    source: FlowStudioDialogSource;
    openedAt: string;
    dueAt?: string;
}
export interface AnswerRequest { action: string; data?: Record<string, unknown>; nodeId?: string; channel?: 'studio' | 'app' }
export type AnswerResponse =
    | { ok: true; run?: RunRecord; [key: string]: unknown }
    | { ok: false; error: string; errors?: FieldError[]; answered?: FlowStudioDialogAnswer };

export interface ScheduleStatus { ok?: boolean; running?: boolean; paused?: boolean; [key: string]: unknown }

export interface ConnectorCatalogEntry { id: string; name?: string; description: string; commandLine: string; added: boolean; [key: string]: unknown }
export interface ConnectorServer { id: string; [key: string]: unknown }
export interface ConnectorsResponse { ok: boolean; catalog: ConnectorCatalogEntry[]; servers: ConnectorServer[] }
export interface AddConnectorRequest { confirm?: string; replace?: boolean; secrets?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, unknown> }

export interface SecretPresence { name: string; present: boolean }
export interface TemplateListing { id: string; name?: string; description?: string; [key: string]: unknown }

export interface RunEventStreamHandlers {
    onEvent(event: FlowStudioRunEvent, cursor: number): void;
    onDone?(done: { status: FlowStudioRunStatus; cursor: number }): void;
    onError?(error: Event): void;
}

// ---------- Errors ----------

/** The message to show for a failed call: an Error's message, or the value as text. */
export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
        readonly body: Record<string, unknown> | undefined
    ) {
        super(message);
        this.name = 'ApiError';
    }

    /** Field-level errors (input validation, dialog answers), when the server sent them. */
    get errors(): FieldError[] {
        return Array.isArray(this.body?.errors) ? (this.body.errors as FieldError[]) : [];
    }
}

// ---------- Client ----------

export interface FlowApiClientOptions {
    token: string;
    /** Origin of `flow serve`; empty means the page's own origin. */
    baseUrl?: string;
    fetch?: typeof fetch;
    /** The Studio's current language, sent as `Accept-Language` on every call. */
    locale?: () => string;
}

type Query = Record<string, string | number | boolean | undefined>;

const enc = encodeURIComponent;

function parseJson(text: string): unknown {
    try {
        return text ? JSON.parse(text) : undefined;
    } catch {
        return undefined;
    }
}

function apiError(response: Response, payload: unknown): ApiError {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
    return new ApiError(response.status, typeof body?.error === 'string' ? body.error : `${response.status} ${response.statusText}`, body);
}

export class FlowApiClient {
    private readonly token: string;
    private readonly baseUrl: string;
    private readonly fetcher: typeof fetch;
    private readonly locale?: () => string;

    constructor(options: FlowApiClientOptions) {
        this.token = options.token;
        this.locale = options.locale;
        this.baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
        this.fetcher = options.fetch ?? ((...args) => globalThis.fetch(...args));
    }

    url(path: string, query?: Query): string {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) search.set(key, String(value));
        const text = search.toString();
        return `${this.baseUrl}${path}${text ? `${path.includes('?') ? '&' : '?'}${text}` : ''}`;
    }

    /** The token, language and client headers every call carries. */
    private baseHeaders(): Record<string, string> {
        const headers: Record<string, string> = { [TOKEN_HEADER]: this.token, [CLIENT_HEADER]: STUDIO_CLIENT };
        const language = this.locale?.();
        if (language) headers['Accept-Language'] = language;
        return headers;
    }

    async request<T>(method: string, path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
        const headers: Record<string, string> = { ...this.baseHeaders(), Accept: 'application/json' };
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await this.fetcher(this.url(path, options.query), {
            method,
            headers,
            body: options.body === undefined ? undefined : JSON.stringify(options.body)
        });
        const payload = parseJson(await response.text());
        if (!response.ok) throw apiError(response, payload);
        return payload as T;
    }

    /** A call with a raw body and the raw response (binary transfers); throws `ApiError` on a non-ok status. */
    async requestRaw(method: string, path: string, options: { query?: Query; body?: BodyInit; headers?: Record<string, string> } = {}): Promise<Response> {
        const response = await this.fetcher(this.url(path, options.query), {
            method,
            headers: { ...(options.headers ?? {}), ...this.baseHeaders() },
            body: options.body
        });
        if (!response.ok) throw apiError(response, parseJson(await response.text()));
        return response;
    }

    // Server and schema
    health() { return this.request<HealthResponse>('GET', '/api/health'); }
    schema() { return this.request<Record<string, unknown>>('GET', '/api/schema'); }
    template(name?: string) { return this.request<FlowStudioGraph>('GET', '/api/template', { query: { name } }); }

    // Graphs
    graphs() { return this.request<{ ok: boolean; graphs: GraphListing[] }>('GET', '/api/graphs'); }
    graph(path?: string) { return this.request<GraphFileResponse>('GET', '/api/graph', { query: { path } }); }
    /** `create`: the first save of a new flow; the server answers 409 instead of writing over an existing file. */
    saveGraph(graph: FlowStudioGraph, path?: string, options: { create?: boolean } = {}) { return this.request<SaveGraphResponse>('POST', '/api/graph', { body: { graph, path, ...(options.create ? { create: true } : {}) } }); }
    validate(graph: FlowStudioGraph) { return this.request<FlowStudioValidationResult>('POST', '/api/validate', { body: { graph } }); }
    explain(graph: FlowStudioGraph) { return this.request<Record<string, unknown>>('POST', '/api/explain', { body: { graph } }); }
    compileRules(body: Record<string, unknown>) { return this.request<Record<string, unknown>>('POST', '/api/rules/compile', { body }); }
    author(body: AuthorRequest) { return this.request<AuthorResponse>('POST', '/api/author', { body }); }
    templates() { return this.request<{ ok: boolean; templates: TemplateListing[] }>('GET', '/api/templates'); }
    memoryCandidateDigest(candidate: unknown, scope: unknown) {
        return this.request<{ candidateDigest: string }>('POST', '/api/memory/candidate-digest', { body: { candidate, scope } });
    }

    // Presets
    presets(graphId: string) { return this.request<{ ok: boolean; graphId: string; presets: Preset[] }>('GET', `/api/presets/${enc(graphId)}`); }
    savePreset(graphId: string, name: string, values: Record<string, unknown>) {
        return this.request<{ ok: boolean; graphId: string; preset: Preset }>('POST', `/api/presets/${enc(graphId)}`, { body: { name, values } });
    }
    deletePreset(graphId: string, name: string) { return this.request<{ ok: boolean }>('DELETE', `/api/presets/${enc(graphId)}`, { query: { name } }); }

    // Runs
    runs(limit = 50) { return this.request<{ runs: RunRecord[] }>('GET', '/api/runs', { query: { limit } }); }
    startRun(body: StartRunRequest) { return this.request<{ ok: boolean; run: RunRecord }>('POST', '/api/runs', { body }); }
    /** The synchronous run route of the current Studio. */
    runNow(body: StartRunRequest) { return this.request<Record<string, unknown>>('POST', '/api/run', { body }); }
    run(runId: string) { return this.request<{ run: RunRecord }>('GET', `/api/runs/${enc(runId)}`); }
    compareRuns(left: string, right: string) { return this.request<{ ok: boolean; comparison: RunComparison }>('GET', '/api/runs/compare', { query: { left, right } }); }
    cancelRun(runId: string) { return this.request<{ ok: boolean; runId: string }>('POST', `/api/runs/${enc(runId)}/cancel`); }
    resumeRun(runId: string, body: ResumeRunRequest = {}) { return this.request<{ ok: boolean; run: RunRecord }>('POST', `/api/runs/${enc(runId)}/resume`, { body }); }
    replayRun(runId: string, checkpointId?: string) { return this.request<{ ok: boolean; run: RunRecord }>('POST', `/api/runs/${enc(runId)}/replay`, { body: { checkpointId } }); }
    dialog(runId: string) { return this.request<{ ok: boolean; dialog: OpenDialog }>('GET', `/api/runs/${enc(runId)}/dialog`); }
    dialogFileUrl(runId: string, index: number) { return this.url(`/api/runs/${enc(runId)}/dialog/files/${index}`, { token: this.token }); }
    answer(runId: string, body: AnswerRequest) { return this.request<AnswerResponse>('POST', `/api/runs/${enc(runId)}/answer`, { body }); }

    /** Streams run events (server-sent events) from `cursor`; returns a function that closes the stream. */
    streamRunEvents(runId: string, handlers: RunEventStreamHandlers, cursor = 0): () => void {
        const source = new EventSource(this.url(`/api/runs/${enc(runId)}/events`, { cursor, token: this.token }));
        source.addEventListener('flow', message => {
            const event = message as MessageEvent<string>;
            handlers.onEvent(JSON.parse(event.data) as FlowStudioRunEvent, Number(event.lastEventId) || 0);
        });
        source.addEventListener('done', message => {
            handlers.onDone?.(JSON.parse((message as MessageEvent<string>).data));
            source.close();
        });
        source.onerror = error => handlers.onError?.(error);
        return () => source.close();
    }

    // Schedules (daemon proxy)
    schedule() { return this.request<ScheduleStatus>('GET', '/api/schedule'); }
    pauseSchedule() { return this.request<ScheduleStatus>('POST', '/api/schedule/pause'); }
    resumeSchedule() { return this.request<ScheduleStatus>('POST', '/api/schedule/resume'); }
    runScheduleNow(body: Record<string, unknown>) { return this.request<Record<string, unknown>>('POST', '/api/schedule/run-now', { body }); }

    // Providers, profiles and the vault
    providers(refresh = false) { return this.request<ProviderCatalog>('GET', '/api/providers', { query: { refresh: refresh ? 1 : undefined } }); }
    providerProfile(body: { providerId: string; modelId: string; [key: string]: unknown }) {
        return this.request<{ ok: boolean; profile: FlowStudioModelProfile }>('POST', '/api/providers/profile', { body });
    }
    setProviderApiKey(providerId: string, key: string, metadata?: Record<string, string>) {
        return this.request<{ ok: boolean; providerId: string; connected: boolean }>('POST', `/api/providers/${enc(providerId)}/api-key`, { body: { key, metadata } });
    }
    disconnectProvider(providerId: string) { return this.request<{ ok: boolean; providerId: string; connected: boolean }>('DELETE', `/api/providers/${enc(providerId)}/auth`); }
    authorizeProvider(providerId: string, method: number, inputs?: Record<string, string>) {
        return this.request<{ ok: boolean; providerId: string; authorization: Record<string, unknown> | null }>('POST', `/api/providers/${enc(providerId)}/oauth/authorize`, { body: { method, inputs } });
    }
    providerCallback(providerId: string, method: number, code?: string) {
        return this.request<{ ok: boolean; providerId: string; connected: boolean }>('POST', `/api/providers/${enc(providerId)}/oauth/callback`, { body: { method, code } });
    }
    profiles() { return this.request<ProfilesResponse>('GET', '/api/profiles'); }
    saveProfiles(profiles: FlowStudioModelProfile[] | Record<string, FlowStudioModelProfile>) {
        return this.request<{ ok: boolean; file: string; count: number }>('POST', '/api/profiles', { body: { profiles } });
    }
    secrets(names?: string[]) { return this.request<{ ok: boolean; secrets: SecretPresence[] }>('GET', '/api/secrets', { query: { names: names?.join(',') } }); }
    /** Write-only: the value is never read back. */
    setSecret(name: string, value: string) { return this.request<{ ok: boolean; name: string; present: boolean }>('POST', `/api/secrets/${enc(name)}`, { body: { value } }); }
    deleteSecret(name: string) { return this.request<{ ok: boolean; name: string; present: false }>('DELETE', `/api/secrets/${enc(name)}`); }

    // Connectors (MCP)
    connectors() { return this.request<ConnectorsResponse>('GET', '/api/connectors'); }
    addConnector(id: string, body: AddConnectorRequest) { return this.request<{ ok: boolean; server: ConnectorServer; missingSecrets: string[] }>('POST', `/api/connectors/${enc(id)}`, { body }); }
    connectorTools(id: string) { return this.request<{ ok: boolean; server: string; tools: Array<Record<string, unknown>> }>('GET', `/api/connectors/${enc(id)}/tools`); }

    // Settings
    channels() { return this.request<Record<string, unknown>>('GET', '/api/settings/channels'); }
    saveChannels(body: Record<string, unknown>) { return this.request<Record<string, unknown>>('POST', '/api/settings/channels', { body }); }
}
