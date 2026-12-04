'use strict';

/**
 * A loopback embeddings server for the Knowledge tests: OpenAI-compatible `POST /compat/embeddings` and Google
 * `POST /google/models/<model>:batchEmbedContents`. Its vectors are deterministic: words of one concept group (car,
 * automobile, vehicle, ...) share one dimension, so texts that share no word can still be close in meaning; every
 * other word adds to a hashed dimension of its own range. Request bodies are kept in `requests[<protocol>]`.
 */
const http = require('node:http');
const { once } = require('node:events');

const CONCEPTS = [
    ['car', 'cars', 'automobile', 'automobiles', 'vehicle', 'vehicles'],
    ['money', 'reimbursement', 'refund', 'expense', 'payment'],
    ['printer', 'toner', 'cartridge', 'print']
];
const DIMENSIONS = 64;

function embed(text) {
    const vector = new Array(DIMENSIONS).fill(0);
    for (const word of String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
        const concept = CONCEPTS.findIndex(group => group.includes(word));
        if (concept >= 0) { vector[concept] += 1; continue; }
        let hash = 0;
        for (const char of word) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
        vector[CONCEPTS.length + (hash % (DIMENSIONS - CONCEPTS.length))] += 0.25;
    }
    return vector;
}

/** A provider catalog with the OpenAI-compatible, Google and Anthropic fake providers, each with model `embed`. */
function fakeEmbeddingsCatalog() {
    const entry = (id, npm) => ({ id, name: id, npm, api: 'https://example.test/v1', env: [`FAKE_${id.toUpperCase()}_KEY`], models: { embed: { id: 'embed', name: 'Embed' } } });
    return {
        compat: entry('compat', '@ai-sdk/openai-compatible'),
        google: entry('google', '@ai-sdk/google'),
        anthropic: entry('anthropic', '@ai-sdk/anthropic')
    };
}

async function startFakeEmbeddings() {
    const requests = { compat: [], google: [] };
    const server = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const url = request.url || '';
        const send = payload => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(payload)); };
        if (url === '/compat/embeddings') {
            requests.compat.push({ body, authorization: request.headers.authorization });
            const inputs = Array.isArray(body.input) ? body.input : [body.input];
            // Answered in reverse order with their index, as the API allows.
            return send({ object: 'list', model: body.model, data: inputs.map((text, index) => ({ object: 'embedding', index, embedding: embed(text) })).reverse() });
        }
        if (url.startsWith('/google/models/') && url.endsWith(':batchEmbedContents')) {
            requests.google.push({ body, apiKey: request.headers['x-goog-api-key'] });
            return send({ embeddings: body.requests.map(item => ({ values: embed(item.content.parts.map(part => part.text).join(' ')) })) });
        }
        response.statusCode = 404;
        send({ error: { message: `unknown route ${url}` } });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

module.exports = { startFakeEmbeddings, fakeEmbeddingsCatalog, embed };
