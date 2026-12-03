'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setLocale } = require('../../flow-studio-shared/lib');
const { createBlockServices } = require('../lib/features/index');
const { dialogFeature, setDialogAsker, startDialogChannels, stopDialogChannels } = require('../lib/features/dialog/index');
const { writeChannelSettings } = require('../lib/features/notify/index');
const { FlowStudioRunManager } = require('../lib/run-manager');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { createFlowStudioCli } = require('../lib/cli');
const { startFakeTelegram } = require('./helpers/fake-telegram');

setLocale('en');

const HOST = '127.0.0.1';
const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
/** Fake secret value: it reaches the fake Bot API and nothing else. */
const FAKE_BOT_TOKEN = '654321:fake-dialog-bot-token-not-a-secret';
const CHAT_ID = '2002';

function reviewDialog(extra = {}) {
    return {
        title: 'Publish {{draft.name}}?',
        message: 'Check the draft.',
        show: [{ kind: 'markdown', from: 'draft.body' }],
        surface: {
            components: [
                { id: 'root', component: 'Column', children: ['slug', 'channel'] },
                {
                    id: 'slug', component: 'TextField', label: 'Slug', value: { '@path': '/slug' },
                    '@checks': [
                        { condition: { '@call': 'required', args: { value: { '@path': '/slug' } } }, message: 'Slug is required.' },
                        { condition: { '@call': 'regex', args: { value: { '@path': '/slug' }, pattern: '^[a-z0-9][a-z0-9-]*$' } }, message: 'Use lowercase letters, digits and dashes.' }
                    ]
                },
                {
                    id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
                    options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }]
                }
            ],
            dataModel: { slug: '', channel: [] }
        },
        actions: [{ id: 'approve', label: 'Approve', style: 'primary', next: 'published' }, { id: 'later', label: 'Later', skipValidation: true, next: 'parked' }],
        channels: ['studio', 'cli'],
        outputPath: 'review.answer',
        ...extra
    };
}

function graph(dialog = reviewDialog()) {
    return {
        format: 'flow',
        id: 'dialog-feature',
        name: 'Dialog feature',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'review' },
            { id: 'review', type: 'dialog', label: 'Review', dialog },
            { id: 'published', type: 'end', label: 'Published' },
            { id: 'parked', type: 'end', label: 'Parked' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 60_000 }
    };
}

const INPUT = { draft: { name: 'Weekly', body: '# Draft' } };

async function tempDir(t, prefix) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return dir;
}

/** A workspace with a run manager and the dialog channels attached, as `flow serve` does. */
async function inProcessServer(t) {
    const root = await tempDir(t, 'flow-dialog-');
    const secrets = new Map([['TELEGRAM_BOT', FAKE_BOT_TOKEN]]);
    const ctx = { workspaceRoot: root, options: {}, secrets: { get: async name => secrets.get(name), set: async (name, value) => { secrets.set(name, value); } } };
    const store = new FlowStudioFileRunStore(path.join(root, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const launch = {
        workspaceRoot: root, graphPath: path.join(root, 'flow.graph.json'), feature: ctx,
        build: async (g, body) => ({ graph: g, input: body?.input || {}, simulationMode: true, workspaceRoot: root, services: createBlockServices(ctx) })
    };
    await startDialogChannels({ manager, launch }, ctx);
    t.after(() => stopDialogChannels(root));
    return { root, ctx, manager, launch };
}

async function until(check, timeoutMs = 15_000, label = 'condition') {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

async function startWaitingRun(server, dialog) {
    const run = await server.manager.start(await server.launch.build(graph(dialog), { input: INPUT }));
    return until(async () => {
        const record = await server.manager.status(run.id);
        assert.notEqual(record.status, 'failed', record.error);
        return record.status === 'waiting' ? record : undefined;
    }, 15_000, 'the run to wait');
}

/** Calls the answer route as the HTTP handler does. */
async function postAnswer(server, runId, payload) {
    let reply;
    const handled = await dialogFeature.routes[0]({
        method: 'POST', pathname: `/api/runs/${runId}/answer`, manager: server.manager, launch: server.launch, feature: server.ctx,
        sendJson: (status, body) => { reply = { status, body }; }, body: async () => payload
    });
    assert.equal(handled, true);
    return reply;
}

/** Message ids of the fake Bot API: one per sendMessage, sendPhoto, sendDocument and editMessageReplyMarkup, in order. */
function sentMessages(telegram) {
    let id = 0;
    const sent = [];
    for (const call of telegram.state.calls) {
        if (!['sendMessage', 'sendPhoto', 'sendDocument', 'editMessageReplyMarkup'].includes(call.method)) continue;
        id += 1;
        if (call.method === 'sendMessage') sent.push({ id, text: call.params.text, markup: call.params.reply_markup });
    }
    return sent;
}

const chat = { id: Number(CHAT_ID), type: 'private' };
const ana = { id: 7, is_bot: false, first_name: 'Ana', username: 'ana' };
let nextCallback = 1;
const pressButton = (telegram, data, messageId = 1) => {
    const id = `cb-${nextCallback++}`;
    telegram.pushUpdate({ callback_query: { id, from: ana, chat_instance: 'c', data, message: { message_id: messageId, date: 1, chat } } });
    return id;
};
const callbackAnswer = (telegram, id) => telegram.calls('answerCallbackQuery').find(call => call.params.callback_query_id === id);

async function telegramFixture(t, server) {
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    process.env.FLOW_TELEGRAM_POLL_SECONDS = '1';
    t.after(() => { delete process.env.FLOW_TELEGRAM_POLL_SECONDS; });
    await writeChannelSettings(server.root, { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } });
    return telegram;
}

/** Waits for the dialog's Telegram messages and returns the session key, the slug reply message and the action buttons. */
async function telegramDialog(telegram) {
    const actions = await until(() => sentMessages(telegram).find(message => /^Answer "/.test(message.text)), 15_000, 'the Telegram actions');
    const reply = sentMessages(telegram).find(message => message.markup?.force_reply);
    const buttons = actions.markup.inline_keyboard[0].map(button => button.callback_data);
    return { key: buttons[0].split(':')[1], reply, buttons };
}

test('Telegram: replies and buttons build the answer; the action resumes the run as the Telegram user', { timeout: 60_000 }, async t => {
    const server = await inProcessServer(t);
    const telegram = await telegramFixture(t, server);
    const waiting = await startWaitingRun(server, reviewDialog({ channels: ['studio', 'telegram'] }));
    const { key, reply, buttons } = await telegramDialog(telegram);
    assert.match(sentMessages(telegram)[0].text, /Publish Weekly\?[\s\S]*# Draft/);
    assert.ok(buttons.every(data => Buffer.byteLength(data) <= 64));

    const early = pressButton(telegram, buttons[0]);
    await until(() => callbackAnswer(telegram, early), 15_000, 'the invalid answer');
    assert.match(callbackAnswer(telegram, early).params.text, /not valid/);
    await until(() => sentMessages(telegram).some(message => /Slug is required\./.test(message.text)), 15_000, 'the field errors');
    assert.equal((await server.manager.status(waiting.id)).status, 'waiting');

    telegram.pushUpdate({ message: { message_id: 900, date: 1, chat, from: ana, text: 'weekly-48', reply_to_message: { message_id: reply.id, date: 1, chat } } });
    const picked = pressButton(telegram, `f:${key}:1:0`);
    await until(() => callbackAnswer(telegram, picked), 15_000, 'the option press');
    await until(() => sentMessages(telegram).some(message => message.text === 'Saved: Slug.'), 15_000, 'the reply');
    const approve = pressButton(telegram, buttons[0]);
    await until(() => callbackAnswer(telegram, approve), 15_000, 'the action press');
    assert.match(callbackAnswer(telegram, approve).params.text, /Answer recorded/);
    const done = await until(async () => { const record = await server.manager.status(waiting.id); return record.status === 'completed' ? record : undefined; }, 15_000, 'completion');
    assert.deepEqual(done.result.finalContext.review.answer.data, { slug: 'weekly-48', channel: ['blog'] });
    assert.equal(done.result.finalContext.review.answer.by, '@ana');
    assert.equal(done.result.finalContext.review.answer.channel, 'telegram');
    assert.ok(done.result.visited.includes('published'));
    assert.ok(!JSON.stringify(done).includes(FAKE_BOT_TOKEN), 'the bot token never reaches the run record');
});

test('first answer wins: the API and Telegram race and the second gets 409 with who and when', { timeout: 60_000 }, async t => {
    const server = await inProcessServer(t);
    const telegram = await telegramFixture(t, server);
    const waiting = await startWaitingRun(server, reviewDialog({ channels: ['studio', 'telegram'] }));
    const { buttons } = await telegramDialog(telegram);
    const press = pressButton(telegram, buttons[1]);
    const api = await postAnswer(server, waiting.id, { action: 'approve', data: { slug: 'from-api', channel: ['newsletter'] } });
    await until(() => callbackAnswer(telegram, press), 15_000, 'the Telegram press');
    const telegramText = callbackAnswer(telegram, press).params.text;
    const telegramWon = /Answer recorded/.test(telegramText);
    if (telegramWon) {
        assert.equal(api.status, 409);
        assert.equal(api.body.answered.by, '@ana');
        assert.equal(api.body.answered.channel, 'telegram');
        assert.match(api.body.error, /Already answered by @ana at .* through telegram/);
    } else {
        assert.equal(api.status, 202, JSON.stringify(api.body));
        assert.match(telegramText, /Already answered by local user at .* through studio/);
    }
    const done = await until(async () => { const record = await server.manager.status(waiting.id); return record.status === 'completed' ? record : undefined; }, 15_000, 'completion');
    assert.equal(done.result.finalContext.review.answer.channel, telegramWon ? 'telegram' : 'studio');
    const late = await postAnswer(server, waiting.id, { action: 'approve', data: { slug: 'late', channel: ['blog'] } });
    assert.equal(late.status, 409);
    assert.ok(late.body.answered.at);
});

test('a dialog that times out applies its default action, by "timeout"', { timeout: 60_000 }, async t => {
    const server = await inProcessServer(t);
    const waiting = await startWaitingRun(server, reviewDialog({ timeoutMs: 400, onTimeout: 'later' }));
    assert.ok(waiting.result.waiting.detail.dueAt);
    const done = await until(async () => { const record = await server.manager.status(waiting.id); return record.status === 'completed' ? record : undefined; }, 15_000, 'the timeout');
    assert.equal(done.result.finalContext.review.answer.action, 'later');
    assert.equal(done.result.finalContext.review.answer.by, 'timeout');
    assert.equal(done.result.finalContext.review.answer.channel, 'timeout');
    assert.ok(done.result.visited.includes('parked'));
    assert.ok(done.events.some(event => event.kind === 'dialog.timeout'));
});

test('flow serve: GET dialog, 422 field errors, 202 then 409; flow answer resumes another run', { timeout: 120_000 }, async t => {
    const workspace = await tempDir(t, 'flow-dialog-serve-');
    const configDir = await tempDir(t, 'flow-dialog-config-');
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(graph()), 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_CONFIG_DIR: configDir } });
    t.after(() => server.stop());
    const waitFor = async (id, status) => until(async () => {
        const record = (await (await request(server, `/api/runs/${id}`)).json()).run;
        assert.notEqual(record.status, 'failed', record.error);
        return record.status === status ? record : undefined;
    }, 20_000, `run ${status}`);
    const startRun = async () => {
        const started = await request(server, '/api/runs', { method: 'POST', json: { graph: graph(), input: INPUT } });
        assert.equal(started.status, 202);
        const { run } = await started.json();
        await waitFor(run.id, 'waiting');
        return run.id;
    };

    const runId = await startRun();
    const dialog = await request(server, `/api/runs/${runId}/dialog`);
    assert.equal(dialog.status, 200);
    const body = (await dialog.json()).dialog;
    assert.equal(body.title, 'Publish Weekly?');
    assert.deepEqual(body.questions.map(question => question.kind), ['text', 'select']);
    assert.deepEqual(body.actions.map(action => action.id), ['approve', 'later']);

    const invalid = await request(server, `/api/runs/${runId}/answer`, { method: 'POST', json: { action: 'approve', data: { slug: '', channel: [] } } });
    assert.equal(invalid.status, 422);
    assert.deepEqual((await invalid.json()).errors.map(error => [error.field, error.message]), [['slug', 'Slug is required.']]);

    const accepted = await request(server, `/api/runs/${runId}/answer`, { method: 'POST', json: { action: 'approve', data: { slug: 'weekly-48', channel: ['blog'] } } });
    assert.equal(accepted.status, 202);
    const second = await request(server, `/api/runs/${runId}/answer`, { method: 'POST', json: { action: 'later', data: {} } });
    assert.equal(second.status, 409);
    const conflict = await second.json();
    assert.equal(conflict.answered.by, 'local user');
    assert.equal(conflict.answered.channel, 'studio');
    assert.match(conflict.error, /Already answered by local user at/);
    const done = await waitFor(runId, 'completed');
    assert.equal(done.result.finalContext.review.answer.channel, 'studio');
    assert.equal((await request(server, `/api/runs/${runId}/dialog`)).status, 404);

    const otherId = await startRun();
    const rejected = await runCli(['answer', otherId, '--action', 'approve', '--set', 'slug=Bad Slug', '--workspace', workspace], { cwd: workspace, env: { FLOW_CONFIG_DIR: configDir } });
    assert.notEqual(rejected.code, 0);
    assert.match(rejected.stderr, /slug: Use lowercase letters/);
    const answered = await runCli(['answer', otherId, '--action', 'approve', '--set', 'slug=weekly-49', '--set', 'channel=["newsletter"]', '--workspace', workspace], { cwd: workspace, env: { FLOW_CONFIG_DIR: configDir } });
    assert.equal(answered.code, 0, answered.stderr);
    assert.match(answered.stdout, /"status": "completed"/);
    const other = await waitFor(otherId, 'completed');
    assert.deepEqual(other.result.finalContext.review.answer.data, { slug: 'weekly-49', channel: ['newsletter'] });
    assert.equal(other.result.finalContext.review.answer.channel, 'cli');
    assert.equal(other.result.finalContext.review.answer.by, 'local user');
    await server.stop();
});

test('flow run in an interactive terminal asks the dialog questions, asks again on errors and resumes', { timeout: 60_000 }, async t => {
    const workspace = await tempDir(t, 'flow-dialog-run-');
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(graph()), 'utf8');
    const rounds = [];
    setDialogAsker(async fields => {
        rounds.push(fields.map(field => `${field.name}:${field.widget}`));
        return rounds.length === 1 ? { slug: 'Bad Slug', channel: 'blog', __action: 'approve' } : { slug: 'weekly-50', __action: 'approve' };
    });
    const saved = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, write: process.stdout.write, errWrite: process.stderr.write };
    let printed = '';
    let notices = '';
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
    process.stdout.write = chunk => { printed += String(chunk); return true; };
    process.stderr.write = chunk => { notices += String(chunk); return true; };
    try {
        await createFlowStudioCli(['run', graphPath, '--simulate', '--input', JSON.stringify(INPUT)]);
    } finally {
        process.stdin.isTTY = saved.stdin;
        process.stdout.isTTY = saved.stdout;
        process.stdout.write = saved.write;
        process.stderr.write = saved.errWrite;
        setDialogAsker();
    }
    assert.deepEqual(rounds, [['slug:text', 'channel:select', '__action:select'], ['slug:text', '__action:select']]);
    assert.match(notices, /Publish Weekly\?/);
    assert.match(notices, /Use lowercase letters/);
    const result = JSON.parse(printed);
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.review.answer.data, { slug: 'weekly-50', channel: ['blog'] });
    assert.equal(result.finalContext.review.answer.channel, 'cli');
});

/** A dialog whose channel picker turns typed values off. */
function closedChannelDialog(extra = {}) {
    const dialog = reviewDialog(extra);
    dialog.surface.components.find(component => component.id === 'channel').acceptTypedValue = false;
    return dialog;
}

test('flow answer --data --json stores and prints typed values; where typed values are off it exits non-zero with the field error', { timeout: 120_000 }, async t => {
    const workspace = await tempDir(t, 'flow-dialog-data-');
    const configDir = await tempDir(t, 'flow-dialog-data-config-');
    await fs.writeFile(path.join(workspace, 'flow.graph.json'), JSON.stringify(graph()), 'utf8');
    const store = new FlowStudioFileRunStore(path.join(workspace, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const ctx = { workspaceRoot: workspace, options: {}, secrets: { get: async () => undefined, set: async () => undefined } };
    const local = { manager, launch: { build: async (g, body) => ({ graph: g, input: body?.input || {}, simulationMode: true, workspaceRoot: workspace, services: createBlockServices(ctx) }) } };
    const cli = args => runCli(['answer', ...args, '--workspace', workspace], { cwd: workspace, env: { FLOW_CONFIG_DIR: configDir } });

    const open = await startWaitingRun(local, reviewDialog());
    const answered = await cli([open.id, '--action', 'approve', '--data', JSON.stringify({ slug: 'weekly-51', channel: ['Podcast'] }), '--json']);
    assert.equal(answered.code, 0, answered.stderr);
    const printed = JSON.parse(answered.stdout);
    assert.deepEqual(Object.keys(printed).sort(), ['answer', 'runId', 'status']);
    assert.equal(printed.status, 'completed');
    assert.deepEqual(printed.answer.typed, { channel: ['Podcast'] });
    const stored = await manager.status(open.id);
    assert.deepEqual(stored.result.finalContext.review.answer.typed, { channel: ['Podcast'] });
    assert.deepEqual(stored.result.finalContext.review.answer.data, { slug: 'weekly-51', channel: ['Podcast'] });

    const dataFile = path.join(workspace, 'data.json');
    await fs.writeFile(dataFile, JSON.stringify({ slug: 'weekly-52', channel: ['blog'] }), 'utf8');
    const listed = await startWaitingRun(local, reviewDialog());
    const fromFile = await cli([listed.id, '--action', 'approve', '--data', `@${dataFile}`, '--json']);
    assert.equal(fromFile.code, 0, fromFile.stderr);
    assert.equal(Object.hasOwn(JSON.parse(fromFile.stdout).answer, 'typed'), false, 'listed values are not typed');

    const closed = await startWaitingRun(local, closedChannelDialog());
    const refused = await cli([closed.id, '--action', 'approve', '--data', JSON.stringify({ slug: 'weekly-53', channel: ['Podcast'] }), '--json']);
    assert.notEqual(refused.code, 0);
    const errors = JSON.parse(refused.stdout);
    assert.equal(errors.status, 'invalid');
    assert.deepEqual(errors.errors.map(error => `${error.field}:${error.code}`), ['channel:option']);
    assert.match(refused.stderr, /channel: "Channel" has an option that does not exist: Podcast/);
    assert.equal((await manager.status(closed.id)).status, 'waiting');
});

test('Telegram: "Other…" asks for a reply that becomes a typed value; a picker with typed values off has no "Other…"', { timeout: 60_000 }, async t => {
    const server = await inProcessServer(t);
    const telegram = await telegramFixture(t, server);
    const waiting = await startWaitingRun(server, reviewDialog({ channels: ['studio', 'telegram'] }));
    const { key, reply, buttons } = await telegramDialog(telegram);
    const channelButtons = sentMessages(telegram).find(message => message.text === 'Channel').markup.inline_keyboard.flat();
    assert.deepEqual(channelButtons.map(button => button.text), ['Blog', 'Newsletter', 'Other…']);
    const other = pressButton(telegram, `o:${key}:1`);
    await until(() => callbackAnswer(telegram, other), 15_000, 'the "Other…" press');
    const ask = await until(() => sentMessages(telegram).find(message => /Channel: reply to this message with your own value/.test(message.text)), 15_000, 'the typed-value request');
    assert.ok(ask.markup.force_reply);
    telegram.pushUpdate({ message: { message_id: 901, date: 1, chat, from: ana, text: 'Podcast', reply_to_message: { message_id: ask.id, date: 1, chat } } });
    await until(() => sentMessages(telegram).some(message => message.text === 'Saved: Channel.'), 15_000, 'the typed value');
    telegram.pushUpdate({ message: { message_id: 902, date: 1, chat, from: ana, text: 'weekly-60', reply_to_message: { message_id: reply.id, date: 1, chat } } });
    await until(() => sentMessages(telegram).some(message => message.text === 'Saved: Slug.'), 15_000, 'the slug reply');
    const approve = pressButton(telegram, buttons[0]);
    await until(() => callbackAnswer(telegram, approve), 15_000, 'the action press');
    const done = await until(async () => { const record = await server.manager.status(waiting.id); return record.status === 'completed' ? record : undefined; }, 15_000, 'completion');
    assert.deepEqual(done.result.finalContext.review.answer.data, { slug: 'weekly-60', channel: ['Podcast'] });
    assert.deepEqual(done.result.finalContext.review.answer.typed, { channel: ['Podcast'] });

    const before = sentMessages(telegram).length;
    await startWaitingRun(server, closedChannelDialog({ channels: ['studio', 'telegram'] }));
    const closedButtons = await until(() => sentMessages(telegram).slice(before).find(message => message.text === 'Channel'), 15_000, 'the second dialog');
    assert.deepEqual(closedButtons.markup.inline_keyboard.flat().map(button => button.text), ['Blog', 'Newsletter']);
});

test('the interactive terminal offers an "Other" entry that asks for the text; listed options answer as before', { timeout: 60_000 }, async t => {
    const workspace = await tempDir(t, 'flow-dialog-other-');
    const graphPath = path.join(workspace, 'flow.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(graph()), 'utf8');
    const rounds = [];
    setDialogAsker(async fields => {
        rounds.push(fields.map(field => `${field.name}:${field.widget}:${(field.schema.enum || []).join('|')}`));
        return rounds.length === 1 ? { slug: 'weekly-61', channel: 'Other…', __action: 'approve' } : { channel: '  Podcast ' };
    });
    const saved = { stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, write: process.stdout.write, errWrite: process.stderr.write };
    let printed = '';
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
    process.stdout.write = chunk => { printed += String(chunk); return true; };
    process.stderr.write = () => true;
    try {
        await createFlowStudioCli(['run', graphPath, '--simulate', '--input', JSON.stringify(INPUT)]);
    } finally {
        process.stdin.isTTY = saved.stdin;
        process.stdout.isTTY = saved.stdout;
        process.stdout.write = saved.write;
        process.stderr.write = saved.errWrite;
        setDialogAsker();
    }
    assert.deepEqual(rounds, [['slug:text:', 'channel:select:blog|newsletter|Other…', '__action:select:approve|later'], ['channel:text:']]);
    const result = JSON.parse(printed);
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.review.answer.data, { slug: 'weekly-61', channel: ['Podcast'] });
    assert.deepEqual(result.finalContext.review.answer.typed, { channel: ['Podcast'] });
});

function childEnv(extra = {}) {
    return { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_NOTIFY_TOAST: '0', ...extra };
}

async function runCli(args, { cwd, env = {} } = {}) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.stdin.end('');
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

async function startCliServer({ workspace, graphPath, env }) {
    const port = await reservePort();
    const token = `dialog-${process.pid}-${Date.now()}`;
    const child = spawn(process.execPath, [CLI_ENTRY, 'serve', graphPath, '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate'], {
        cwd: workspace, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    const server = { baseUrl: `http://${HOST}:${port}`, token, stop: () => stopChild(child) };
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`CLI exited with ${child.exitCode}: ${output}`);
        try {
            if ((await request(server, '/api/health', { timeoutMs: 1000 })).status === 200) return server;
        } catch { /* not ready yet */ }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    await stopChild(child);
    throw new Error(`CLI did not become ready: ${output}`);
}

async function request(server, pathname, options = {}) {
    const headers = new Headers({ 'x-flow-studio-token': server.token });
    let body;
    if (options.json !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(options.json);
    }
    return fetch(`${server.baseUrl}${pathname}`, { method: options.method || 'GET', headers, body, signal: AbortSignal.timeout(options.timeoutMs || 10_000) });
}

async function reservePort() {
    const probe = net.createServer();
    await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, HOST, resolve); });
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

async function stopChild(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
