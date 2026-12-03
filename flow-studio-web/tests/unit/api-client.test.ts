import { describe, expect, it } from 'vitest';
import { ApiError, CLIENT_HEADER, FlowApiClient, TOKEN_HEADER } from '../../src/api/client';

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

    it('sends the current language and the Studio client header on every call', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        let language = 'pt-BR';
        const client = new FlowApiClient({ token: 't', locale: () => language, fetch: fakeFetch(200, { ok: true }, calls) });
        await client.health();
        language = 'en';
        await client.validate({} as never);
        const headers = calls.map(call => call.init.headers as Record<string, string>);
        expect(headers[0]['Accept-Language']).toBe('pt-BR');
        expect(headers[1]['Accept-Language']).toBe('en');
        for (const sent of headers) expect(sent[CLIENT_HEADER]).toBe('studio');
    });

    it('requestRaw sends a raw body with the same headers and returns the response', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const client = new FlowApiClient({ token: 'raw-token', locale: () => 'en', fetch: fakeFetch(200, { ok: true }, calls) });
        const body = new Uint8Array([1, 2, 3]);
        const response = await client.requestRaw('POST', '/api/templates/import', { query: { name: 'a b' }, body, headers: { 'Content-Type': 'application/zip' } });
        expect(response).toBeInstanceOf(Response);
        expect(await response.json()).toEqual({ ok: true });
        expect(calls[0].url).toBe('/api/templates/import?name=a+b');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.body).toBe(body);
        const headers = calls[0].init.headers as Record<string, string>;
        expect(headers[TOKEN_HEADER]).toBe('raw-token');
        expect(headers['Accept-Language']).toBe('en');
        expect(headers[CLIENT_HEADER]).toBe('studio');
        expect(headers['Content-Type']).toBe('application/zip');
    });

    it('requestRaw raises ApiError on a non-ok status', async () => {
        const client = new FlowApiClient({ token: 't', fetch: fakeFetch(404, { ok: false, error: 'Not found' }, []) });
        const error = await client.requestRaw('GET', '/api/templates/x/export').catch(caught => caught);
        expect(error).toBeInstanceOf(ApiError);
        expect(error.status).toBe(404);
        expect(error.message).toBe('Not found');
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
