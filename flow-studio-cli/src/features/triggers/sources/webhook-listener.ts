import http from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { registerMessages, t, type FlowStudioWebhookTrigger, type FlowStudioWebhookTriggerConfig } from 'flow-studio-shared';
import { WEBHOOK_PATH_PREFIX, workspaceId } from '../address';
import type { FlowTriggerHost, FlowTriggerTarget, FlowWebhookEventPayload } from '../types';

registerMessages('triggers', {
    en: {
        'webhook.summary': '{method} {bodyType}, {bytes} bytes',
        'webhook.refused': 'missing or wrong secret or signature',
        'webhook.secretMissing': 'the secret "{name}" is not in the vault',
        'webhook.logRefused': 'refused a {method} request: missing or wrong secret or signature'
    },
    'pt-BR': {
        'webhook.summary': '{method} {bodyType}, {bytes} bytes',
        'webhook.refused': 'segredo ou assinatura ausente ou errado',
        'webhook.secretMissing': 'o segredo "{name}" não está no cofre',
        'webhook.logRefused': 'recusou uma requisição {method}: segredo ou assinatura ausente ou errado'
    }
});

/** Bodies up to 1 MB; past it the listener answers 413 and buffers nothing more. */
export const WEBHOOK_BODY_LIMIT = 1_048_576;
/** Where a `token` check reads the token when the trigger names no header (or the `token` query parameter). */
export const DEFAULT_WEBHOOK_TOKEN_HEADER = 'X-Flow-Token';
const TOKEN_QUERY_PARAMETER = 'token';
const DEFAULT_METHODS = ['POST'];
const REQUEST_TIMEOUT_MS = 30_000;

export class WebhookBodyTooLargeError extends Error {
    constructor() {
        super('body too large');
    }
}

export type WebhookHeaders = Record<string, string>;
export type WebhookQuery = Record<string, string | string[]>;

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The header a trigger's check reads, as given in the trigger. */
export function webhookCheckHeader(config: FlowStudioWebhookTriggerConfig): string {
    return config.header || DEFAULT_WEBHOOK_TOKEN_HEADER;
}

/**
 * Reads the body up to `limit` bytes. Past the limit it rejects with `WebhookBodyTooLargeError` at once, keeps nothing
 * it already read and lets the rest of the request drain without buffering it.
 */
export function readLimitedBody(request: http.IncomingMessage, limit: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        const declared = Number(request.headers['content-length']);
        if (Number.isFinite(declared) && declared > limit) {
            request.resume();
            reject(new WebhookBodyTooLargeError());
            return;
        }
        let chunks: Buffer[] = [];
        let size = 0;
        let over = false;
        request.on('data', (chunk: Buffer) => {
            if (over) return;
            size += chunk.length;
            if (size > limit) {
                over = true;
                chunks = [];
                reject(new WebhookBodyTooLargeError());
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => {
            if (!over) resolve(Buffer.concat(chunks));
        });
        request.on('error', reject);
    });
}

/** Adds one value of a repeated key: the second value turns the entry into an array. */
function addValue(target: WebhookQuery, key: string, value: string): void {
    const existing = target[key];
    if (existing === undefined) target[key] = value;
    else target[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
}

export function searchParamsObject(params: URLSearchParams): WebhookQuery {
    const result: WebhookQuery = {};
    for (const [key, value] of params) addValue(result, key, value);
    return result;
}

/** JSON is parsed (a parse error throws), a form becomes an object, anything else is text; no bytes is `empty`. */
export function parseWebhookBody(raw: Buffer, contentType: string | undefined): { body: unknown; bodyType: FlowWebhookEventPayload['bodyType'] } {
    if (!raw.length) return { body: null, bodyType: 'empty' };
    const mediaType = (contentType || '').split(';')[0].trim().toLowerCase();
    const text = raw.toString('utf8');
    if (mediaType === 'application/json' || mediaType.endsWith('+json')) return { body: JSON.parse(text) as unknown, bodyType: 'json' };
    if (mediaType === 'application/x-www-form-urlencoded') return { body: searchParamsObject(new URLSearchParams(text)), bodyType: 'form' };
    return { body: text, bodyType: 'text' };
}

/** Constant-time comparison: both sides are hashed first, so neither the content nor the length leaks. */
function sameText(given: string, expected: string): boolean {
    const left = createHash('sha256').update(given).digest();
    const right = createHash('sha256').update(expected).digest();
    return timingSafeEqual(left, right);
}

/**
 * Checks the secret of a request. `token`: the header (default `X-Flow-Token`) or the `token` query parameter holds
 * the secret. `hmac-sha256`: the header holds the HMAC of the raw body keyed by the secret, after the prefix.
 */
export function checkWebhookSecret(config: FlowStudioWebhookTriggerConfig, raw: Buffer, headers: WebhookHeaders, query: WebhookQuery, secretValue: string): boolean {
    const prefix = config.prefix || '';
    const strip = (value: string | undefined): string | undefined => value === undefined ? undefined : value.startsWith(prefix) ? value.slice(prefix.length) : undefined;
    if (config.check === 'hmac-sha256') {
        if (!config.header) return false;
        const given = strip(headers[config.header.toLowerCase()]);
        if (given === undefined) return false;
        const encoding = config.encoding || 'hex';
        const expected = createHmac('sha256', secretValue).update(raw).digest(encoding);
        return sameText(encoding === 'hex' ? given.trim().toLowerCase() : given.trim(), expected);
    }
    const fromHeader = headers[webhookCheckHeader(config).toLowerCase()];
    const fromQuery = query[TOKEN_QUERY_PARAMETER];
    const given = strip(fromHeader ?? (typeof fromQuery === 'string' ? fromQuery : undefined));
    return given !== undefined && sameText(given, secretValue);
}

function lowercaseHeaders(request: http.IncomingMessage): WebhookHeaders {
    const headers: WebhookHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    }
    return headers;
}

function sendJson(response: http.ServerResponse, status: number, payload: Record<string, unknown>, extra: Record<string, string> = {}): void {
    if (response.headersSent) return;
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
    response.end(JSON.stringify(payload));
}

/** The webhook target a path names: `/hooks/<workspace id>/<graph id>/<trigger id>`. */
function findTarget(host: FlowTriggerHost, pathname: string): FlowTriggerTarget<FlowStudioWebhookTrigger> | undefined {
    const segments = pathname.slice(WEBHOOK_PATH_PREFIX.length).split('/');
    if (segments.length !== 3 || segments.some(segment => !segment)) return undefined;
    let ids: string[];
    try {
        ids = segments.map(segment => decodeURIComponent(segment));
    } catch {
        return undefined;
    }
    const [workspace, graphId, triggerId] = ids;
    return host.targets('webhook').find(target => target.graph.id === graphId && target.trigger.id === triggerId && workspaceId(target.workspaceRoot) === workspace);
}

/**
 * Answers one request of the listener, all in JSON: 202 when a run started or was queued; 401 for a bad secret; 404
 * outside `/hooks/`, for an unknown or a disabled trigger; 405 for another method; 413 past 1 MB; 429 when the overlap
 * rule skips; 503 when paused or when the secret is not in the vault; 400 for JSON that does not parse.
 */
export async function handleWebhookRequest(request: http.IncomingMessage, response: http.ServerResponse, host: FlowTriggerHost): Promise<void> {
    const method = (request.method || 'GET').toUpperCase();
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith(WEBHOOK_PATH_PREFIX)) return sendJson(response, 404, { ok: false, error: 'not found' });
    const target = findTarget(host, url.pathname);
    if (!target || target.trigger.enabled === false) return sendJson(response, 404, { ok: false, error: 'not found' });
    const config = target.trigger.webhook;
    const methods = config.methods?.length ? config.methods : DEFAULT_METHODS;
    if (!methods.includes(method as typeof methods[number])) return sendJson(response, 405, { ok: false, error: 'method not allowed' }, { Allow: methods.join(', ') });

    let raw: Buffer;
    try {
        raw = await readLimitedBody(request, WEBHOOK_BODY_LIMIT);
    } catch (error) {
        if (error instanceof WebhookBodyTooLargeError) return sendJson(response, 413, { ok: false, error: 'body too large', limit: WEBHOOK_BODY_LIMIT });
        throw error;
    }

    // The secret is read at the moment of use and never logged or stored.
    let secretValue: string | undefined;
    try {
        secretValue = await host.secrets.get(config.secret);
    } catch {
        secretValue = undefined;
    }
    if (!secretValue) {
        const reason = t('triggers.webhook.secretMissing', { name: config.secret });
        await host.record(target, { decision: 'error', reason });
        await host.log('error', target.subject, reason);
        return sendJson(response, 503, { ok: false, error: reason });
    }
    const headers = lowercaseHeaders(request);
    const query = searchParamsObject(url.searchParams);
    if (!checkWebhookSecret(config, raw, headers, query, secretValue)) {
        await host.record(target, { decision: 'refused', reason: t('triggers.webhook.refused') });
        await host.log('refused', target.subject, t('triggers.webhook.logRefused', { method }));
        return sendJson(response, 401, { ok: false, error: 'unauthorized' });
    }

    let parsed: ReturnType<typeof parseWebhookBody>;
    try {
        parsed = parseWebhookBody(raw, headers['content-type']);
    } catch (error) {
        return sendJson(response, 400, { ok: false, error: `invalid JSON body: ${errorText(error)}` });
    }
    delete headers[(config.check === 'hmac-sha256' ? config.header || '' : webhookCheckHeader(config)).toLowerCase()];
    if (config.check === 'token') delete query[TOKEN_QUERY_PARAMETER];
    const payload: FlowWebhookEventPayload = {
        method,
        path: url.pathname,
        headers,
        query,
        body: parsed.body,
        bodyType: parsed.bodyType,
        receivedAt: host.clock.now().toISOString()
    };
    const summary = t('triggers.webhook.summary', { method, bodyType: parsed.bodyType, bytes: raw.length });
    const entry = await host.fire(target, { payload: payload as unknown as Record<string, unknown>, summary });
    switch (entry.decision) {
        case 'ran':
            return sendJson(response, 202, { ok: true, runId: entry.runId });
        case 'queued':
            return sendJson(response, 202, { ok: true, queued: true });
        case 'skipped':
            return entry.reason === 'paused'
                ? sendJson(response, 503, { ok: false, error: 'paused' })
                : sendJson(response, 429, { ok: false, error: 'a run of this trigger is active', runId: entry.runId });
        case 'dropped':
            return sendJson(response, 429, { ok: false, error: 'the queue of this trigger is full' });
        default:
            return sendJson(response, 500, { ok: false, error: entry.reason || 'the run did not start' });
    }
}

/** Listens on the loopback address only; port 0 takes any free port. Rejects when the port is busy. */
export async function startWebhookListener(port: number, handle: (request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>): Promise<{ port: number; close(): Promise<void> }> {
    const server = http.createServer((request, response) => {
        handle(request, response).catch(error => sendJson(response, 500, { ok: false, error: errorText(error) }));
    });
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    const bound = (server.address() as AddressInfo).port;
    return {
        port: bound,
        close: () => new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        })
    };
}
