'use strict';

/**
 * One loopback HTTP server speaking the four provider protocols Flow calls: OpenAI-compatible Chat Completions
 * (`/compat/chat/completions`), OpenAI Responses (`/openai/responses`), Anthropic Messages (`/anthropic/messages`) and
 * Google generateContent (`/google/models/<model>:generateContent`). Each answers its first request with one call of
 * the tool `toolCall.name` and, once the request carries a tool result, with the final JSON answer `finalText`.
 * Every request body is kept in `requests[<protocol>]`.
 */
const http = require('node:http');
const { once } = require('node:events');

async function startFakeProviders({ toolCall, finalText }) {
    const requests = { compat: [], openai: [], anthropic: [], google: [] };
    const server = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const url = request.url || '';
        const send = payload => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(payload)); };
        if (url.startsWith('/compat/')) {
            requests.compat.push(body);
            const answered = (body.messages || []).some(message => message.role === 'tool');
            return send(answered
                ? { choices: [{ message: { role: 'assistant', content: finalText } }], usage: { prompt_tokens: 20, completion_tokens: 5 } }
                : { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-compat-1', type: 'function', function: { name: toolCall.name, arguments: JSON.stringify(toolCall.input) } }] } }], usage: { prompt_tokens: 10, completion_tokens: 3 } });
        }
        if (url.startsWith('/openai/')) {
            requests.openai.push(body);
            const answered = Array.isArray(body.input) && body.input.some(item => item.type === 'function_call_output');
            return send(answered
                ? { output: [{ type: 'message', id: 'msg_2', role: 'assistant', content: [{ type: 'output_text', text: finalText }] }], usage: { input_tokens: 20, output_tokens: 5 } }
                : { output: [
                    { type: 'reasoning', id: 'rs_1', summary: [] },
                    { type: 'function_call', id: 'fc_1', call_id: 'call-openai-1', name: toolCall.name, arguments: JSON.stringify(toolCall.input) }
                ], usage: { input_tokens: 10, output_tokens: 3 } });
        }
        if (url.startsWith('/anthropic/')) {
            requests.anthropic.push(body);
            const answered = (body.messages || []).some(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'));
            return send(answered
                ? { content: [{ type: 'text', text: finalText }], usage: { input_tokens: 20, output_tokens: 5 } }
                : { content: [{ type: 'text', text: 'Calling the tool.' }, { type: 'tool_use', id: 'toolu_1', name: toolCall.name, input: toolCall.input }], usage: { input_tokens: 10, output_tokens: 3 } });
        }
        if (url.startsWith('/google/')) {
            requests.google.push(body);
            const answered = (body.contents || []).some(content => (content.parts || []).some(part => part.functionResponse));
            return send(answered
                ? { candidates: [{ content: { role: 'model', parts: [{ text: finalText }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 } }
                : { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: toolCall.name, args: toolCall.input }, thoughtSignature: 'sig-1' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3 } });
        }
        response.statusCode = 404;
        send({ error: { message: `unknown route ${url}` } });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

/** A provider catalog naming the four fake providers, each with one model `m`. */
function fakeProviderCatalog() {
    const model = { id: 'm', name: 'M', tool_call: true, limit: { context: 100000, output: 4096 }, cost: { input: 1, output: 2 }, modalities: { input: ['text'], output: ['text'] } };
    const entry = (id, npm) => ({ id, name: id, npm, api: 'https://example.test/v1', env: [`FAKE_${id.toUpperCase()}_KEY`], models: { m: model } });
    return {
        compat: entry('compat', '@ai-sdk/openai-compatible'),
        openai: entry('openai', '@ai-sdk/openai'),
        anthropic: entry('anthropic', '@ai-sdk/anthropic'),
        google: entry('google', '@ai-sdk/google')
    };
}

module.exports = { startFakeProviders, fakeProviderCatalog };
