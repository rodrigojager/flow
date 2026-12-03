import http from 'node:http';
import { promises as fs } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { controlFile, writeJsonAtomic } from './registry';

/** Header carrying the per-user daemon token. */
export const DAEMON_TOKEN_HEADER = 'x-flow-daemon-token';
const MAX_BODY_BYTES = 64 * 1024;
const CLIENT_TIMEOUT_MS = 5_000;

/** Where the running daemon listens: `daemon-control.json` in the config directory, readable by the user only. */
export interface FlowDaemonControlInfo {
    pid: number;
    endpoint: string;
    token: string;
    startedAt: string;
}

export interface FlowDaemonControlHandlers {
    status(): Promise<unknown>;
    pause(): Promise<unknown>;
    resume(): Promise<unknown>;
    runNow(body: Record<string, unknown>): Promise<unknown>;
    stop(): Promise<unknown>;
    /** Ticks now (after a save in the Studio). */
    tick(): Promise<unknown>;
    /** An action of a daemon module: `POST /modules/<name>/<action>`. */
    module(name: string, action: string, body: Record<string, unknown>): Promise<unknown>;
}

/** A refusal the control endpoint answers with this HTTP status. */
export class FlowDaemonControlError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
    }
}

function tokenMatches(given: unknown, expected: string): boolean {
    if (typeof given !== 'string') return false;
    const left = Buffer.from(given);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: http.IncomingMessage): Promise<Record<string, unknown>> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) throw new FlowDaemonControlError(413, 'body too large');
        chunks.push(chunk as Buffer);
    }
    if (!chunks.length) return {};
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

/** Loopback-only control endpoint: `GET /status`, `POST /pause`, `/resume`, `/run-now`, `/stop`, `/tick`, `/modules/<name>/<action>`. */
export async function startControlServer(token: string, handlers: FlowDaemonControlHandlers): Promise<{ endpoint: string; close(): Promise<void> }> {
    const server = http.createServer(async (request, response) => {
        const send = (status: number, payload: unknown): void => {
            response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            response.end(JSON.stringify(payload));
        };
        try {
            // Browsers send an Origin; the endpoint serves local programs only.
            if (request.headers.origin) return send(403, { ok: false });
            if (!tokenMatches(request.headers[DAEMON_TOKEN_HEADER], token)) return send(401, { ok: false });
            const method = request.method?.toUpperCase();
            const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
            if (method === 'GET' && pathname === '/status') return send(200, await handlers.status());
            if (method !== 'POST') return send(404, { ok: false });
            const body = await readBody(request);
            if (pathname === '/pause') return send(200, await handlers.pause());
            if (pathname === '/resume') return send(200, await handlers.resume());
            if (pathname === '/run-now') return send(200, await handlers.runNow(body));
            if (pathname === '/stop') return send(200, await handlers.stop());
            if (pathname === '/tick') return send(200, await handlers.tick());
            const moduleAction = pathname.match(/^\/modules\/([a-z0-9-]+)\/([a-z0-9-]+)$/);
            if (moduleAction) return send(200, await handlers.module(moduleAction[1], moduleAction[2], body));
            return send(404, { ok: false });
        } catch (error) {
            send(error instanceof FlowDaemonControlError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    return {
        endpoint: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
        })
    };
}

export const writeControlInfo = (info: FlowDaemonControlInfo): Promise<void> => writeJsonAtomic(controlFile(), info);

export async function readControlInfo(): Promise<FlowDaemonControlInfo | undefined> {
    try {
        const parsed = JSON.parse(await fs.readFile(controlFile(), 'utf8')) as Partial<FlowDaemonControlInfo>;
        if (typeof parsed.endpoint !== 'string' || typeof parsed.token !== 'string' || typeof parsed.pid !== 'number') return undefined;
        const url = new URL(parsed.endpoint);
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return undefined;
        return parsed as FlowDaemonControlInfo;
    } catch {
        return undefined;
    }
}

export async function removeControlInfo(pid: number): Promise<void> {
    const info = await readControlInfo();
    if (info?.pid === pid) await fs.rm(controlFile(), { force: true });
}

/** Calls the running daemon; undefined when no daemon answers. */
export async function daemonRequest(method: 'GET' | 'POST', pathname: string, body?: Record<string, unknown>, timeoutMs = CLIENT_TIMEOUT_MS): Promise<{ status: number; payload: Record<string, unknown> } | undefined> {
    const info = await readControlInfo();
    if (!info) return undefined;
    try {
        const response = await fetch(`${info.endpoint}${pathname}`, {
            method,
            headers: { [DAEMON_TOKEN_HEADER]: info.token, ...(body ? { 'content-type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(timeoutMs)
        });
        return { status: response.status, payload: await response.json() as Record<string, unknown> };
    } catch {
        return undefined;
    }
}
