'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runFlowStudioGraph, setLocale } = require('../../flow-studio-shared/lib');
require('../lib/features/index'); // registers every feature's messages, as the CLI does
const { FlowChannelNotifyService, HOST_TOKEN_HEADER, createTelegramGateway, notifyFeature, readChannelSettings, writeChannelSettings } = require('../lib/features/notify/index');
const { startFakeTelegram } = require('./helpers/fake-telegram');
const { startFakeSmtp } = require('./helpers/fake-smtp');

setLocale('en');

/** Fake secret values; they must reach the fakes and nothing else. */
const FAKE_BOT_TOKEN = '123456:fake-bot-token-not-a-secret';
const FAKE_SMTP_PASSWORD = 'fake-smtp-password-not-a-secret';
const CHAT_ID = '1001';
/** A 1x1 PNG. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8cf00000301010018dd8db00000000049454e44ae426082', 'hex');

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-notify-'));
    const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-notify-config-'));
    const saved = { FLOW_CONFIG_DIR: process.env.FLOW_CONFIG_DIR, FLOW_HOST_ENDPOINT: process.env.FLOW_HOST_ENDPOINT, FLOW_HOST_TOKEN: process.env.FLOW_HOST_TOKEN, FLOW_NOTIFY_TOAST: process.env.FLOW_NOTIFY_TOAST };
    process.env.FLOW_CONFIG_DIR = configDir;
    process.env.FLOW_NOTIFY_TOAST = '0';
    delete process.env.FLOW_HOST_ENDPOINT;
    delete process.env.FLOW_HOST_TOKEN;
    t.after(async () => {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(configDir, { recursive: true, force: true });
    });
    const secrets = new Map([['TELEGRAM_BOT', FAKE_BOT_TOKEN], ['SMTP_PASSWORD', FAKE_SMTP_PASSWORD]]);
    const ctx = { workspaceRoot: root, options: {}, secrets: { get: async name => secrets.get(name), set: async (name, value) => { secrets.set(name, value); } } };
    return { root, configDir, ctx };
}

function graph(notify) {
    return {
        version: 'flow-studio/v2',
        id: 'notify-feature',
        name: 'Notify feature',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'tell' },
            { id: 'tell', type: 'notify', label: 'Tell', notify, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** A host bridge stand-in: records POST /notify with its token header and answers 204. */
async function startFakeHost() {
    const received = [];
    const server = http.createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        received.push({ method: req.method, url: req.url, token: req.headers[HOST_TOKEN_HEADER], body: body ? JSON.parse(body) : undefined });
        res.writeHead(204);
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { received, endpoint: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

test('a Telegram message with photo and buttons reaches the fake Bot API; no news sends nothing', async t => {
    const { root, ctx } = await fixture(t);
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    await writeChannelSettings(root, { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } });
    await fs.mkdir(path.join(root, 'charts'), { recursive: true });
    await fs.writeFile(path.join(root, 'charts', 'by-source.png'), PNG);
    const services = notifyFeature.services(ctx);
    const notify = {
        channels: ['telegram'], title: '{{count}} new items', body: 'Top story: {{top}}', attach: ['charts.bySource'],
        actions: [{ id: 'open', label: 'Open panel', opens: 'panel' }, { id: 'site', label: 'Site', opens: 'url', url: 'https://example.test/news' }],
        when: 'changes', changesFrom: 'news'
    };

    const quiet = await runFlowStudioGraph({ graph: graph(notify), workspaceRoot: root, input: { count: 0, top: '', news: [] }, services });
    assert.equal(quiet.status, 'completed', quiet.error);
    assert.equal(telegram.state.calls.length, 0, 'only when there is news: nothing was sent');

    const input = { count: 2, top: 'Flow ships', news: [{ title: 'Flow ships' }, { title: 'More' }], charts: { bySource: [{ format: 'png', path: 'charts/by-source.png' }] } };
    const result = await runFlowStudioGraph({ graph: graph(notify), workspaceRoot: root, input, services });
    assert.equal(result.status, 'completed', result.error);
    const photos = telegram.calls('sendPhoto');
    assert.equal(photos.length, 1, JSON.stringify(telegram.state.calls.map(call => call.method)));
    const [photo] = photos;
    assert.equal(String(photo.params.chat_id), CHAT_ID);
    assert.equal(photo.params.caption, '2 new items\n\nTop story: Flow ships');
    const buttons = photo.params.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map(button => button.text), ['Open panel', 'Site']);
    assert.match(buttons[0].callback_data, /^n:[0-9a-z]{1,8}:open$/i);
    assert.ok(Buffer.byteLength(buttons[0].callback_data) <= 64);
    assert.equal(buttons[1].url, 'https://example.test/news');
    assert.equal(Object.values(photo.params.__files)[0].filename, 'by-source.png');
    assert.equal(Object.values(photo.params.__files)[0].size, PNG.length);
    assert.equal(result.effects.filter(effect => effect.kind === 'message').length, 1);
    assert.ok(!JSON.stringify({ events: result.events, effects: result.effects, state: result.context }).includes(FAKE_BOT_TOKEN), 'the bot token never enters the run');
});

test('the Telegram gateway polls, ignores other chat ids, answers callbacks and edits buttons', async t => {
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    const gateway = createTelegramGateway({ token: FAKE_BOT_TOKEN, chatId: CHAT_ID, apiRoot: telegram.apiRoot });
    const sent = await gateway.sendMessage('Pick one', { buttons: [[{ text: 'Yes', data: 'yes' }, { text: 'No', data: 'no' }]] });
    const callbacks = [];
    const messages = [];
    let handled;
    const done = new Promise(resolve => { handled = resolve; });
    const polling = await gateway.startPolling({
        onCallback: async callback => { callbacks.push(callback); await gateway.answerCallback(callback.id, 'OK'); await gateway.editButtons(callback.messageId, [[{ text: '✔ Yes', data: 'yes' }]]); handled(); },
        onMessage: message => { messages.push(message); }
    }, { timeoutSeconds: 1 });
    t.after(() => polling.stop());
    const callback = (chatId, id) => ({ callback_query: { id, chat_instance: 'x', data: 'yes', from: { id: 7, is_bot: false, first_name: 'Ana', username: 'ana' }, message: { message_id: sent.messageId, date: 0, chat: { id: chatId, type: 'private' }, text: 'Pick one' } } });
    telegram.pushUpdate({ message: { message_id: 90, date: 0, chat: { id: 2002, type: 'private' }, from: { id: 8, is_bot: false, first_name: 'Other' }, text: 'hello' } });
    telegram.pushUpdate(callback(2002, 'cb-other'));
    telegram.pushUpdate(callback(Number(CHAT_ID), 'cb-allowed'));
    await Promise.race([done, new Promise(resolve => setTimeout(resolve, 5000))]);
    await polling.stop();
    assert.deepEqual(callbacks.map(item => item.id), ['cb-allowed']);
    assert.equal(callbacks[0].from.username, 'ana');
    assert.equal(messages.length, 0, 'messages from other chats are dropped');
    assert.deepEqual(telegram.calls('answerCallbackQuery').map(call => call.params.callback_query_id), ['cb-allowed']);
    assert.equal(telegram.calls('editMessageReplyMarkup')[0].params.message_id, sent.messageId);
});

test('an SMTP message with its attachment reaches the fake server', async t => {
    const { root, ctx } = await fixture(t);
    const smtp = await startFakeSmtp();
    t.after(() => smtp.close());
    await writeChannelSettings(root, { smtp: { host: smtp.host, port: smtp.port, secure: false, user: 'flow@example.test', passwordSecret: 'SMTP_PASSWORD', from: 'Flow <flow@example.test>' } });
    await fs.writeFile(path.join(root, 'report.md'), '# Report\n');
    const result = await runFlowStudioGraph({
        graph: graph({ channels: ['email'], title: 'Daily report', body: 'Hello {{name}}', attach: ['report'], actions: [{ id: 'site', label: 'Site', opens: 'url', url: 'https://example.test' }], when: 'always', email: { to: ['ana@example.test', 'bo@example.test'] } }),
        workspaceRoot: root, input: { name: 'Ana', report: 'report.md' }, services: notifyFeature.services(ctx)
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(smtp.messages.length, 1);
    const [mail] = smtp.messages;
    assert.equal(mail.from, 'flow@example.test');
    assert.deepEqual(mail.to, ['ana@example.test', 'bo@example.test']);
    assert.equal(mail.user, 'flow@example.test');
    assert.match(mail.data, /Subject: Daily report/);
    assert.match(mail.data, /Hello Ana/);
    assert.match(mail.data, /Site: https:\/\/example\.test/);
    assert.match(mail.data, /filename=report\.md/);
});

test('the Windows channel posts /notify to FLOW_HOST_ENDPOINT, else to the hosts.json entry, else writes a console notice', async t => {
    const { root, configDir, ctx } = await fixture(t);
    const embedded = await startFakeHost();
    const shared = await startFakeHost();
    t.after(() => embedded.close());
    t.after(() => shared.close());
    await fs.mkdir(path.join(root, 'charts'), { recursive: true });
    await fs.writeFile(path.join(root, 'charts', 'c.png'), PNG);
    const notify = { channels: ['windows'], title: 'News', body: '{{n}} items', attach: ['chart'], actions: [{ id: 'open', label: 'Open', opens: 'panel' }], when: 'always' };
    const input = { n: 3, chart: 'charts/c.png' };

    process.env.FLOW_HOST_ENDPOINT = embedded.endpoint;
    process.env.FLOW_HOST_TOKEN = 'fake-host-token-a';
    const viaEnv = await runFlowStudioGraph({ graph: graph(notify), workspaceRoot: root, input, services: notifyFeature.services(ctx) });
    assert.equal(viaEnv.status, 'completed', viaEnv.error);
    assert.equal(embedded.received.length, 1);
    const [call] = embedded.received;
    assert.equal(call.method, 'POST');
    assert.equal(call.url, '/notify');
    assert.equal(call.token, 'fake-host-token-a');
    assert.deepEqual({ ...call.body, imagePath: undefined }, { title: 'News', body: '3 items', imagePath: undefined, actions: [{ id: 'open', label: 'Open' }], tag: `${viaEnv.runId}:tell` });
    assert.equal(call.body.imagePath, path.join(root, 'charts', 'c.png'));

    delete process.env.FLOW_HOST_ENDPOINT;
    delete process.env.FLOW_HOST_TOKEN;
    await fs.writeFile(path.join(configDir, 'hosts.json'), JSON.stringify({
        [path.join(os.tmpdir(), 'another-workspace')]: { endpoint: embedded.endpoint, token: 'wrong' },
        // Windows paths are compared without case: the entry is written in upper case on purpose.
        [process.platform === 'win32' ? root.toUpperCase() : root]: { endpoint: shared.endpoint, token: 'fake-host-token-b' }
    }));
    const viaRegistry = await runFlowStudioGraph({ graph: graph(notify), workspaceRoot: root, input, services: notifyFeature.services(ctx) });
    assert.equal(viaRegistry.status, 'completed', viaRegistry.error);
    assert.equal(embedded.received.length, 1, 'the embedded host is not called again');
    assert.equal(shared.received.length, 1);
    assert.equal(shared.received[0].url, '/notify');
    assert.equal(shared.received[0].token, 'fake-host-token-b');

    await fs.rm(path.join(configDir, 'hosts.json'));
    const lines = [];
    const consoleOnly = new FlowChannelNotifyService(ctx, { toast: false, console: line => lines.push(line) });
    const results = await consoleOnly.send({ channels: ['windows'], title: 'News', body: '3 items', attachments: [], actions: [], runId: 'r1', nodeId: 'tell', idempotencyKey: 'notify:r1:tell' });
    assert.deepEqual(results, [{ channel: 'windows', ok: true }]);
    assert.deepEqual(lines, ['[Flow] News: 3 items']);
});

test('channels without settings fail on their own and the routes keep secrets by name only', async t => {
    const { root, ctx } = await fixture(t);
    const service = new FlowChannelNotifyService(ctx, { toast: false, console: () => undefined });
    const results = await service.send({ channels: ['telegram', 'email', 'windows'], title: 'T', body: 'B', attachments: [], actions: [], email: { to: ['a@example.test'] }, runId: 'r', nodeId: 'n', idempotencyKey: 'k' });
    assert.deepEqual(results.map(item => [item.channel, item.ok]), [['telegram', false], ['email', false], ['windows', true]]);
    assert.match(results[0].error, /Telegram is not configured/);

    const [route] = notifyFeature.routes;
    const call = async (method, payload) => {
        let answer;
        const handled = await route({ method, pathname: '/api/settings/channels', feature: ctx, sendJson: (status, body) => { answer = { status, body }; }, body: async () => payload });
        assert.equal(handled, true);
        return answer;
    };
    const saved = await call('POST', { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID }, smtp: { host: 'smtp.example.test', port: 587, secure: false, user: 'u', passwordSecret: 'MISSING_SECRET', from: 'flow@example.test' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.channels.telegram, { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, botSecretPresent: true });
    assert.equal(saved.body.channels.smtp.passwordSecretPresent, false);
    const read = await call('GET');
    assert.deepEqual(read.body, saved.body);
    assert.ok(!JSON.stringify(read.body).includes(FAKE_BOT_TOKEN));
    const stored = await fs.readFile(path.join(root, '.flow-studio', 'settings.json'), 'utf8');
    assert.ok(!stored.includes(FAKE_BOT_TOKEN) && !stored.includes(FAKE_SMTP_PASSWORD));

    const invalid = await call('POST', { telegram: { botSecret: 'has spaces', chatId: CHAT_ID } });
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error, /telegram\.botSecret/);
    const removed = await call('POST', { smtp: null });
    assert.equal(removed.body.channels.smtp, null);
    assert.deepEqual(Object.keys(await readChannelSettings(root)), ['telegram']);
    assert.equal(await route({ method: 'GET', pathname: '/api/other', feature: ctx, sendJson: () => undefined, body: async () => undefined }), false);
});
