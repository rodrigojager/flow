'use strict';

// Webhook listener (slice K1): a real daemon on a fake clock and webhook port 0, requests sent to its loopback listener,
// the token and HMAC checks, the answers of each refusal, and `flow triggers url`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
    PACKAGE_ROOT,
    childEnv,
    daemonStatus,
    runCli,
    setClock,
    startDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile,
    writeJson
} = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));
const { workspaceId } = require('../lib/features/triggers/address');
const { checkWebhookSecret, parseWebhookBody } = require('../lib/features/triggers/sources/webhook-listener');

const TOKEN = 'k1-token-value-7f3a';
const HMAC_KEY = 'k1-hmac-key-91bc';
const base = { enabled: true, overlap: 'queue', mode: 'simulate' };

const TRIGGERS = [
    { id: 'token-1', kind: 'webhook', ...base, webhook: { secret: 'HOOK_TOKEN', check: 'token', methods: ['POST', 'PUT'] } },
    { id: 'hmac-1', kind: 'webhook', ...base, webhook: { secret: 'HOOK_HMAC', check: 'hmac-sha256', header: 'X-Hub-Signature-256', prefix: 'sha256=' } },
    { id: 'off-1', kind: 'webhook', ...base, enabled: false, webhook: { secret: 'HOOK_TOKEN', check: 'token' } },
    { id: 'lost-1', kind: 'webhook', ...base, webhook: { secret: 'NOT_IN_VAULT', check: 'token' } }
];
const HELD_TRIGGER = { id: 'held-1', kind: 'webhook', ...base, overlap: 'skip', webhook: { secret: 'HOOK_TOKEN', check: 'token' } };

/** A graph that ends at once, or (`hold`) one that waits for an event. */
function graph(id, triggers, { hold = false } = {}) {
    const nodes = hold
        ? [
            { id: 'entry', type: 'input', label: 'Entry', next: 'hold' },
            { id: 'hold', type: 'wait', label: 'Hold', wait: { kind: 'event', eventName: 'go' }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ]
        : [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }];
    return { format: FLOW_GRAPH_FORMAT, id, name: id, start: 'entry', nodes, edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers };
}

const sign = (body, key = HMAC_KEY) => `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;

async function post(url, { method = 'POST', headers = {}, body } = {}) {
    const response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(15_000) });
    return { status: response.status, payload: await response.json() };
}

test('webhook helpers: body parsing and the secret checks', () => {
    assert.deepEqual(parseWebhookBody(Buffer.alloc(0), 'application/json'), { body: null, bodyType: 'empty' });
    assert.deepEqual(parseWebhookBody(Buffer.from('a=1&a=2&b=x'), 'application/x-www-form-urlencoded; charset=utf-8'), { body: { a: ['1', '2'], b: 'x' }, bodyType: 'form' });
    assert.deepEqual(parseWebhookBody(Buffer.from('{"n":1}'), 'application/json; charset=utf-8'), { body: { n: 1 }, bodyType: 'json' });
    assert.deepEqual(parseWebhookBody(Buffer.from('hi'), undefined), { body: 'hi', bodyType: 'text' });
    assert.throws(() => parseWebhookBody(Buffer.from('{'), 'application/json'));

    const token = { secret: 'S', check: 'token' };
    assert.equal(checkWebhookSecret(token, Buffer.alloc(0), { 'x-flow-token': 'abc' }, {}, 'abc'), true);
    assert.equal(checkWebhookSecret(token, Buffer.alloc(0), {}, { token: 'abc' }, 'abc'), true);
    assert.equal(checkWebhookSecret(token, Buffer.alloc(0), { 'x-flow-token': 'abd' }, {}, 'abc'), false);
    assert.equal(checkWebhookSecret(token, Buffer.alloc(0), {}, {}, 'abc'), false);
    const raw = Buffer.from('{"a":1}');
    const base64 = { secret: 'S', check: 'hmac-sha256', header: 'X-Sig', encoding: 'base64' };
    assert.equal(checkWebhookSecret(base64, raw, { 'x-sig': createHmac('sha256', 'k').update(raw).digest('base64') }, {}, 'k'), true);
    assert.equal(checkWebhookSecret(base64, raw, { 'x-sig': createHmac('sha256', 'other').update(raw).digest('base64') }, {}, 'k'), false);
});

test('the daemon listener starts runs from signed requests and refuses the rest', { timeout: 240_000 }, async t => {
    const configDir = await tempDir(t, 'flow-webhook-config-');
    const workspace = await tempDir(t, 'flow-webhook-ws-');
    const env = childEnv(configDir, { K1_TOKEN: TOKEN, K1_HMAC: HMAC_KEY });
    const cli = args => runCli(args, { cwd: workspace, env });
    await writeJson(path.join(workspace, 'hooks.graph.json'), graph('hooks', TRIGGERS));
    await writeJson(path.join(workspace, 'held.graph.json'), graph('held', [HELD_TRIGGER], { hold: true }));
    for (const [name, variable] of [['HOOK_TOKEN', 'K1_TOKEN'], ['HOOK_HMAC', 'K1_HMAC']]) {
        const stored = await cli(['secrets', 'set', name, '--value-env', variable]);
        assert.equal(stored.code, 0, stored.stderr);
    }
    await writeDaemonSettingsFile(configDir);
    assert.equal((await cli(['daemon', 'register', workspace])).code, 0);

    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, '2026-12-02T08:00:00.000Z');
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const status = await until('first tick', async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt ? current : undefined;
    });

    // The listener is bound to the loopback address on a free port.
    const module = status.modules.webhook;
    assert.equal(module.state, 'on', JSON.stringify(module));
    assert.equal(module.address, '127.0.0.1');
    assert.ok(Number.isInteger(module.port) && module.port > 0);
    const origin = `http://127.0.0.1:${module.port}`;
    const hookUrl = (graphId, triggerId) => `${origin}/hooks/${workspaceId(workspace)}/${graphId}/${triggerId}`;
    const tokenUrl = hookUrl('hooks', 'token-1');

    const runsDir = path.join(workspace, '.flow-studio', 'runs');
    const finished = runId => until(`run ${runId} ended`, async () => {
        const saved = JSON.parse(await fs.readFile(path.join(runsDir, `${runId}.json`), 'utf8'));
        return saved.status === 'completed' ? saved : undefined;
    });
    const triggerListing = async id => (await daemonStatus(daemon)).triggers.find(item => item.triggerId === id);

    // JSON, form and text bodies with the right token start a run whose input.event holds the request.
    const cases = [
        { contentType: 'application/json', body: JSON.stringify({ order: 42, items: ['a'] }), headers: { 'X-Flow-Token': TOKEN }, query: '?source=shop', bodyType: 'json', parsed: { order: 42, items: ['a'] }, query_: { source: 'shop' } },
        { contentType: 'application/x-www-form-urlencoded', body: 'name=Ana&tag=x&tag=y', headers: {}, query: `?token=${TOKEN}&page=2`, bodyType: 'form', parsed: { name: 'Ana', tag: ['x', 'y'] }, query_: { page: '2' } },
        { contentType: 'text/plain', body: 'hello hook', headers: { 'X-Flow-Token': TOKEN }, query: '', bodyType: 'text', parsed: 'hello hook', query_: {}, method: 'PUT' }
    ];
    for (const item of cases) {
        const method = item.method || 'POST';
        const answer = await post(`${tokenUrl}${item.query}`, { method, headers: { 'Content-Type': item.contentType, 'X-Custom': 'Kept', ...item.headers }, body: item.body });
        assert.equal(answer.status, 202, JSON.stringify(answer.payload));
        assert.equal(answer.payload.ok, true);
        const record = await finished(answer.payload.runId);
        const event = record.input.event;
        assert.equal(event.method, method);
        assert.equal(event.path, new URL(tokenUrl).pathname);
        assert.equal(event.bodyType, item.bodyType);
        assert.deepEqual(event.body, item.parsed);
        assert.deepEqual(event.query, item.query_);
        assert.equal(event.headers['x-custom'], 'Kept');
        assert.equal(event.headers['x-flow-token'], undefined, 'the token header is removed');
        assert.doesNotMatch(JSON.stringify(record), new RegExp(TOKEN), 'the token is nowhere in the run');
        assert.equal(event.receivedAt, '2026-12-02T08:00:00.000Z');
        assert.deepEqual(record.trigger, { kind: 'webhook', triggerId: 'token-1', summary: `${method} ${item.bodyType}, ${Buffer.byteLength(item.body)} bytes` });
    }
    const empty = await post(tokenUrl, { headers: { 'X-Flow-Token': TOKEN } });
    assert.equal(empty.status, 202);
    assert.equal((await finished(empty.payload.runId)).input.event.bodyType, 'empty');

    // A wrong or missing token answers 401, starts nothing and is recorded as refused without the secret.
    const before = (await fs.readdir(runsDir)).length;
    assert.equal((await post(tokenUrl, { headers: { 'X-Flow-Token': 'wrong' }, body: '{}' })).status, 401);
    assert.equal((await post(tokenUrl, { body: '{}' })).status, 401);
    assert.equal((await fs.readdir(runsDir)).length, before, 'a refused request starts no run');
    const refused = (await triggerListing('token-1')).history.at(-1);
    assert.equal(refused.decision, 'refused');
    assert.doesNotMatch(JSON.stringify(refused), new RegExp(TOKEN));

    // HMAC-SHA256 over the raw body, header X-Hub-Signature-256 with prefix sha256=.
    const hmacUrl = hookUrl('hooks', 'hmac-1');
    const signedBody = JSON.stringify({ ref: 'refs/heads/main', after: 'abc123' });
    const signed = await post(hmacUrl, { headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(signedBody) }, body: signedBody });
    assert.equal(signed.status, 202, JSON.stringify(signed.payload));
    const signedRecord = await finished(signed.payload.runId);
    assert.deepEqual(signedRecord.input.event.body, JSON.parse(signedBody));
    assert.equal(signedRecord.input.event.headers['x-hub-signature-256'], undefined, 'the signature header is removed');
    const otherBody = await post(hmacUrl, { headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign('{"other":true}') }, body: signedBody });
    assert.equal(otherBody.status, 401, 'a signature of another body is refused');
    assert.equal((await post(hmacUrl, { headers: { 'X-Hub-Signature-256': sign(signedBody, 'wrong-key') }, body: signedBody })).status, 401);
    assert.equal((await post(hmacUrl, { headers: { 'X-Hub-Signature-256': sign(signedBody).slice('sha256='.length) }, body: signedBody })).status, 401, 'the prefix is required');

    // One byte past 1 MB answers 413.
    const large = await post(tokenUrl, { headers: { 'X-Flow-Token': TOKEN, 'Content-Type': 'text/plain' }, body: Buffer.alloc(1_048_577, 0x61) });
    assert.equal(large.status, 413);
    const atLimit = await post(tokenUrl, { headers: { 'X-Flow-Token': TOKEN, 'Content-Type': 'text/plain' }, body: Buffer.alloc(1_048_576, 0x61) });
    assert.equal(atLimit.status, 202, 'exactly 1 MB is accepted');
    await finished(atLimit.payload.runId);

    // Disabled and unknown triggers, other paths and other methods.
    assert.equal((await post(hookUrl('hooks', 'off-1'), { headers: { 'X-Flow-Token': TOKEN } })).status, 404);
    assert.equal((await post(hookUrl('hooks', 'missing'), { headers: { 'X-Flow-Token': TOKEN } })).status, 404);
    assert.equal((await post(`${origin}/status`, { headers: { 'X-Flow-Token': TOKEN } })).status, 404);
    assert.equal((await post(`${origin}/hooks/${workspaceId(workspace)}/hooks`, { headers: { 'X-Flow-Token': TOKEN } })).status, 404);
    assert.equal((await post(hookUrl('hooks', 'hmac-1'), { method: 'GET' })).status, 405);
    assert.equal((await post(tokenUrl, { headers: { 'X-Flow-Token': TOKEN, 'Content-Type': 'application/json' }, body: '{not json' })).status, 400);

    // A secret missing from the vault answers 503 and records an error.
    const lost = await post(hookUrl('hooks', 'lost-1'), { headers: { 'X-Flow-Token': TOKEN } });
    assert.equal(lost.status, 503);
    assert.equal((await triggerListing('lost-1')).history.at(-1).decision, 'error');

    // Overlap skip: while the first run waits at its wait node, a second request answers 429.
    const heldUrl = hookUrl('held', 'held-1');
    const first = await post(heldUrl, { headers: { 'X-Flow-Token': TOKEN } });
    assert.equal(first.status, 202, JSON.stringify(first.payload));
    await until('held run waiting', async () => {
        const saved = JSON.parse(await fs.readFile(path.join(runsDir, `${first.payload.runId}.json`), 'utf8'));
        return saved.status === 'waiting';
    });
    const second = await post(heldUrl, { headers: { 'X-Flow-Token': TOKEN } });
    assert.equal(second.status, 429, JSON.stringify(second.payload));
    assert.equal((await triggerListing('held-1')).history.at(-1).decision, 'skipped');

    // `flow triggers url` prints the local URL with the bound port and the header to send.
    const url = await cli(['triggers', 'url', 'hooks', 'hmac-1', '--json']);
    assert.equal(url.code, 0, url.stderr);
    assert.deepEqual(JSON.parse(url.stdout), {
        ok: true,
        localUrl: hookUrl('hooks', 'hmac-1'),
        path: new URL(hookUrl('hooks', 'hmac-1')).pathname,
        check: 'hmac-sha256',
        header: 'X-Hub-Signature-256'
    });
    const tokenAddress = JSON.parse((await cli(['triggers', 'url', 'hooks.graph.json', 'token-1', '--json'])).stdout);
    assert.equal(tokenAddress.header, 'X-Flow-Token');
    assert.equal(tokenAddress.localUrl, tokenUrl);
    assert.notEqual((await cli(['triggers', 'url', 'hooks', 'missing'])).code, 0);

    // Nothing in the daemon log carries a secret.
    const logFiles = (await fs.readdir(configDir)).filter(name => name.endsWith('.log'));
    for (const name of logFiles) {
        const text = await fs.readFile(path.join(configDir, name), 'utf8');
        assert.doesNotMatch(text, new RegExp(`${TOKEN}|${HMAC_KEY}`), name);
    }
});

test('a busy webhook port leaves the daemon running with the module in error', { timeout: 120_000 }, async t => {
    const http = require('node:http');
    const blocker = http.createServer((_request, response) => response.end());
    await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => blocker.close(resolve)));
    const busyPort = blocker.address().port;

    const configDir = await tempDir(t, 'flow-webhook-busy-config-');
    const workspace = await tempDir(t, 'flow-webhook-busy-ws-');
    await writeDaemonSettingsFile(configDir, { webhookPort: busyPort });
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, '2026-12-02T08:00:00.000Z');
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const status = await daemonStatus(daemon);
    assert.equal(status.running, true);
    assert.equal(status.modules.webhook.state, 'error');
    assert.match(status.modules.webhook.detail, new RegExp(String(busyPort)));
});
