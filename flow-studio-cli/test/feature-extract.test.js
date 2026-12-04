'use strict';

// Extract block on a real server (slice D2): the model is Flow's own provider talking to a fake OpenAI-compatible
// server; a field under the threshold waits in Needs you, the answer goes through the server and the run reads the
// merged result.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setLocale } = require('../../flow-studio-shared/lib');
const { FlowStandaloneProviderService } = require('../lib/standalone-provider');
const { fakeProviderCatalog } = require('./helpers/fake-providers');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

setLocale('en');

const EXTRACTION = { fields: { number: { value: 'INV-7', confidence: 0.96 }, total: { value: 1250, confidence: 0.42 }, currency: { value: 'BRL', confidence: 0.9 } } };
const TEXT = 'Invoice INV-7. Total due: 1.250 (BRL).';

/**
 * A fake OpenAI-compatible Chat Completions server that answers every request with the extraction as the step's JSON
 * output (the shared fake answers its first request with a tool call, which a block's model turn never asks for). It
 * also serves the provider catalog naming `compat`.
 */
async function startFakeCompat() {
    const requests = [];
    const server = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.setHeader('content-type', 'application/json');
        if ((request.url || '').startsWith('/catalog')) return response.end(JSON.stringify(fakeProviderCatalog()));
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        response.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify({ output: { extraction: EXTRACTION }, summary: 'extracted' }) } }],
            usage: { prompt_tokens: 30, completion_tokens: 9 }
        }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

function extractGraph() {
    return {
        format: 'flow', id: 'extract-feature', name: 'Extract feature', start: 'start',
        permissions: { allow: ['runner:invoke', 'tool:read'] },
        runners: [{ id: 'flow', name: 'Flow', kind: 'flow', providerId: 'flow', capabilities: ['text', 'tools'] }],
        modelProfiles: [{ id: 'compat/m', name: 'M', providerId: 'compat', runnerId: 'flow', modelId: 'compat/m' }],
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'extract', position: { x: 0, y: 0 } },
            {
                id: 'extract', type: 'extract', label: 'Invoice fields', next: 'end', position: { x: 0, y: 200 },
                extract: {
                    schema: {
                        type: 'object',
                        properties: { number: { type: 'string' }, total: { type: 'number' }, currency: { enum: ['BRL', 'USD'] } },
                        required: ['number', 'total']
                    },
                    from: 'text', threshold: 0.8, provider: { runnerId: 'flow', providerId: 'compat', modelId: 'compat/m' }, outputPath: 'invoice'
                }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 60_000 }
    };
}

test('a field under the threshold waits in Needs you, is answered through the server and merged into the result', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-extract-'));
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-extract-config-'));
    const fake = await startFakeCompat();
    const catalogUrl = `${fake.base}/catalog`;
    const providers = new FlowStandaloneProviderService({ configRoot: configDir, catalogUrl });
    await providers.setApiKey('compat', 'fake-key-compat', { baseURL: `${fake.base}/compat` });
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(extractGraph(), null, 2), 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: configDir, FLOW_MODELS_URL: catalogUrl } });
    t.after(async () => {
        await stopCliServer(server);
        await fake.close();
        for (const dir of [workspace, configDir]) await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const waitForStatus = async (runId, status) => {
        const deadline = Date.now() + 30_000;
        for (;;) {
            const { body } = await cliRequest(server, `/api/runs/${runId}`);
            assert.notEqual(body.run.status, 'failed', body.run.error);
            if (body.run.status === status) return body.run;
            if (Date.now() > deadline) throw new Error(`run ${runId} did not reach ${status}: ${body.run.status}`);
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    };

    const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph: extractGraph(), input: { text: TEXT } } });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run.id;
    await waitForStatus(runId, 'waiting');
    assert.equal(fake.requests.length, 1, 'one model turn');
    assert.ok(JSON.stringify(fake.requests[0].messages).includes('INV-7'), 'the text reached the model');

    const inbox = await cliRequest(server, '/api/inbox');
    const item = inbox.body.items.find(entry => entry.runId === runId);
    assert.ok(item, JSON.stringify(inbox.body));
    assert.equal(item.title, 'Check the fields extracted by "Invoice fields"');
    const open = await cliRequest(server, `/api/runs/${runId}/dialog`);
    assert.equal(open.status, 200, JSON.stringify(open.body));
    assert.deepEqual(open.body.dialog.source, { kind: 'block', type: 'extract' });
    const surface = open.body.dialog.recipe ? open.body.dialog.recipe.surface : open.body.dialog.surface;
    const bound = surface.components.filter(component => component.value).map(component => component.value['@path']);
    assert.deepEqual(bound, ['/total'], 'only the uncertain field is asked');
    assert.equal(surface.dataModel.total, '1250', 'prefilled with the extracted value');

    const refused = await cliRequest(server, `/api/runs/${runId}/answer`, { method: 'POST', body: { action: 'save', data: { ...surface.dataModel, total: 'many' } } });
    assert.equal(refused.status, 422, 'a total that is not a number is refused');
    const answered = await cliRequest(server, `/api/runs/${runId}/answer`, { method: 'POST', body: { action: 'save', data: { ...surface.dataModel, total: '1250.75' } } });
    assert.equal(answered.status, 202, JSON.stringify(answered.body));
    const done = await waitForStatus(runId, 'completed');
    assert.deepEqual(done.result.finalContext.invoice, {
        fields: { number: 'INV-7', total: 1250.75, currency: 'BRL' },
        confidence: { number: 0.96, total: 0.42, currency: 0.9 },
        reviewed: ['total'],
        corrected: ['total']
    });
    assert.ok(done.events.some(event => event.kind === 'dialog.answered' && event.nodeId === 'extract'));
    assert.equal(fake.requests.length, 1, 'the resume does not ask the model again');
});
