import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type * as Cheerio from 'cheerio';
import type * as JsonPathPlus from 'jsonpath-plus';
import {
    FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES,
    t,
    type FlowStudioHttpRequest,
    type FlowStudioHttpResponse,
    type FlowStudioHttpService
} from 'flow-studio-shared';
import type { FlowFeatureSecrets } from '../types';

/** Longest wait a `Retry-After` header may impose between two attempts. */
const MAX_RETRY_AFTER_MS = 30_000;

export function isRetryableStatus(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
}

function retryAfterMs(response: Response, fallback: number): number {
    const header = response.headers.get('retry-after');
    if (!header) return fallback;
    const seconds = Number(header);
    const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    return Number.isFinite(wait) && wait > 0 ? Math.min(wait, MAX_RETRY_AFTER_MS) : fallback;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
        const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

/**
 * `fetch` with up to `retries` extra attempts after 408, 429 and 5xx, waiting `retryDelayMs` (or the server's
 * `Retry-After`, capped). Network errors are retried only for GET, which cannot have changed anything.
 * Returns the last response, whatever its status.
 */
export async function fetchWithRetries(url: string, init: RequestInit, options: { retries?: number; retryDelayMs?: number }, signal: AbortSignal): Promise<Response> {
    const retries = Math.max(0, options.retries || 0);
    const delay = Math.max(0, options.retryDelayMs || 0);
    for (let attempt = 0; ; attempt += 1) {
        let response: Response;
        try {
            response = await fetch(url, { ...init, signal, redirect: 'follow' });
        } catch (caught) {
            if (signal.aborted || attempt >= retries || (init.method || 'GET') !== 'GET') throw caught;
            await sleep(delay, signal);
            continue;
        }
        if (!isRetryableStatus(response.status) || attempt >= retries) return response;
        await response.arrayBuffer().catch(() => undefined);
        await sleep(retryAfterMs(response, delay), signal);
    }
}

const BLOCK_ELEMENTS = 'p, div, li, dt, dd, h1, h2, h3, h4, h5, h6, tr, td, th, section, article, header, footer, nav, aside, main, blockquote, pre, ul, ol, table, title';

/** cheerio, loaded on the first page parsed so that starting the CLI does not load it. */
function loadCheerio(): typeof Cheerio {
    return require('cheerio') as typeof Cheerio;
}

/** Visible text of an HTML page: scripts, styles and templates removed, whitespace collapsed. */
export function pageText(html: string): string {
    const $ = loadCheerio().load(html);
    $('script, style, noscript, template, svg').remove();
    // Block elements end words; without a separator their texts would run together.
    $(BLOCK_ELEMENTS).after(' ');
    $('br').replaceWith(' ');
    const text = $('body').length ? $('body').text() : $.root().text();
    return text.replace(/\s+/g, ' ').trim();
}

/** Text of every element matching `selector`, or the value of `attr` when given; empty values are left out. */
export function extractCss(html: string, selector: string, attr?: string): string[] {
    const $ = loadCheerio().load(html);
    return $(selector).toArray()
        .map(element => attr ? $(element).attr(attr) : $(element).text().replace(/\s+/g, ' ').trim())
        .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

/** Every value matched by `jsonPath`, always as a list. */
export function extractJsonPath(json: unknown, jsonPath: string): unknown[] {
    const { JSONPath } = require('jsonpath-plus') as typeof JsonPathPlus;
    return JSONPath({ path: jsonPath, json: json as object, wrap: true }) as unknown[];
}

function safeFileName(name: string): string {
    const base = path.basename(name).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
    return base.slice(0, 128) || 'response.bin';
}

function headersOf(response: Response): Record<string, string> {
    const result: Record<string, string> = {};
    response.headers.forEach((value, name) => {
        if (name !== 'set-cookie') result[name] = value;
    });
    return result;
}

export interface FlowStudioFetchHttpServiceOptions {
    workspaceRoot: string;
    secrets: Pick<FlowFeatureSecrets, 'get'>;
    /** Bodies above this size go to a file instead of the state. */
    maxBodyBytes?: number;
}

/**
 * `FlowStudioHttpService` on the built-in `fetch`. Vault secrets are resolved here and only put in the request
 * headers. Files (responseAs "file", and bodies above the state limit) are written to
 * `<workspace>/.flow-studio/artifacts/<runId>/`.
 */
export class FlowStudioFetchHttpService implements FlowStudioHttpService {
    private readonly maxBodyBytes: number;

    constructor(private readonly options: FlowStudioFetchHttpServiceOptions) {
        this.maxBodyBytes = options.maxBodyBytes ?? FLOW_STUDIO_MAX_NODE_OUTPUT_BYTES;
    }

    artifactDir(runId: string): string {
        return path.join(this.options.workspaceRoot, '.flow-studio', 'artifacts', safeFileName(runId));
    }

    async request(req: FlowStudioHttpRequest, signal: AbortSignal): Promise<FlowStudioHttpResponse> {
        const headers = new Headers(req.headers);
        if (req.auth) await this.applyAuth(headers, req.auth);
        const response = await fetchWithRetries(req.url, { method: req.method, headers, ...(req.body !== undefined ? { body: req.body } : {}) }, req, signal);
        const bytes = Buffer.from(await response.arrayBuffer());
        const result: FlowStudioHttpResponse = { status: response.status, headers: headersOf(response) };
        const mimeType = response.headers.get('content-type')?.split(';')[0].trim() || undefined;
        if (response.status >= 400) return result;
        if (req.responseAs === 'file' || bytes.length > this.maxBodyBytes) {
            const fileName = req.fileName || `${safeFileName(new URL(req.url).pathname.split('/').pop() || 'response')}`;
            return { ...result, file: await this.writeFile(req.runId, fileName, bytes, mimeType) };
        }
        const body = bytes.toString('utf-8');
        if (req.responseAs === 'json') {
            const json = body.trim() ? JSON.parse(body) as unknown : null;
            return { ...result, json, ...(req.extract?.jsonPath ? { extracted: extractJsonPath(json, req.extract.jsonPath) } : {}) };
        }
        const html = /html|xml/i.test(mimeType || '') || /^\s*</.test(body);
        return {
            ...result,
            text: html ? pageText(body) : body,
            ...(req.extract?.css ? { extracted: extractCss(body, req.extract.css, req.extract.attr) } : {})
        };
    }

    private async applyAuth(headers: Headers, auth: NonNullable<FlowStudioHttpRequest['auth']>): Promise<void> {
        const secret = await this.options.secrets.get(auth.secret);
        if (!secret) throw new Error(t('http-rss.secretMissing', { name: auth.secret }));
        if (auth.scheme === 'bearer') headers.set('authorization', `Bearer ${secret}`);
        else if (auth.scheme === 'basic') headers.set('authorization', `Basic ${Buffer.from(secret, 'utf-8').toString('base64')}`);
        else headers.set(auth.header || 'x-api-key', secret);
    }

    private async writeFile(runId: string, fileName: string, bytes: Buffer, mimeType?: string): Promise<NonNullable<FlowStudioHttpResponse['file']>> {
        const directory = this.artifactDir(runId);
        await mkdir(directory, { recursive: true });
        const file = path.join(directory, safeFileName(fileName));
        await writeFile(file, bytes);
        return { path: file, digest: createHash('sha256').update(bytes).digest('hex'), ...(mimeType ? { mimeType } : {}) };
    }
}
