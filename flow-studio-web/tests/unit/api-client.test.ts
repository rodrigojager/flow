import { describe, expect, it } from 'vitest';
import { ApiError, FlowApiClient, TOKEN_HEADER } from '../../src/api/client';

function fakeFetch(status: number, body: unknown, calls: Array<{ url: string; init: RequestInit }>): typeof fetch {
    return (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
}

describe('FlowApiClient', () => {
    it('sends the session token header and JSON body', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const client = new FlowApiClient({ token: 'fake-token', baseUrl: 'http://127.0.0.1:9', fetch: fakeFetch(200, { ok: true, run: { id: 'r1' } }, calls) });
        const result = await client.startRun({ input: { topic: 'x' }, simulate: true });
        expect(result.run.id).toBe('r1');
        expect(calls[0].url).toBe('http://127.0.0.1:9/api/runs');
        expect(calls[0].init.method).toBe('POST');
        expect((calls[0].init.headers as Record<string, string>)[TOKEN_HEADER]).toBe('fake-token');
        expect(JSON.parse(String(calls[0].init.body))).toEqual({ input: { topic: 'x' }, simulate: true });
    });

    it('encodes path segments and query parameters', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const client = new FlowApiClient({ token: 't', fetch: fakeFetch(200, { ok: true }, calls) });
        await client.deletePreset('news monitor', 'morning run');
        await client.graph('flows/a b.graph.json');
        expect(calls[0].url).toBe('/api/presets/news%20monitor?name=morning+run');
        expect(calls[1].url).toBe('/api/graph?path=flows%2Fa+b.graph.json');
    });

    it('raises ApiError with the server message and field errors', async () => {
        const client = new FlowApiClient({ token: 't', fetch: fakeFetch(422, { ok: false, error: 'Invalid answer', errors: [{ field: 'slug', message: 'Bad' }] }, []) });
        const error = await client.answer('r1', { action: 'approve' }).catch(caught => caught);
        expect(error).toBeInstanceOf(ApiError);
        expect(error.status).toBe(422);
        expect(error.message).toBe('Invalid answer');
        expect(error.errors).toEqual([{ field: 'slug', message: 'Bad' }]);
    });
});
