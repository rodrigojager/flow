'use strict';

// Telegram command trigger (slice K6), with the fake Bot API: `/run <command> hello` from the configured chat starts
// the flow with `hello` as `input.event.text` and the bot answers with the run id; `/flows` lists the commands; a
// message from another chat starts nothing. With the daemon and a `flow serve` of the same workspace announcing a
// Telegram dialog, only the daemon polls the bot (`maxConcurrentPolls` stays 1), and it answers a button of the
// dialog it does not hold as expired, pointing to the Studio.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { childEnv, daemonStatus, runCli, setClock, startDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');
const { startFakeTelegram } = require('./helpers/fake-telegram');
const { cliRequest, startCliServer, stopCliServer } = require('./helpers/cli-server');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

/** Fake secret value: it reaches the fake Bot API and nothing else. */
const FAKE_BOT_TOKEN = '777001:fake-command-bot-token-not-a-secret';
const CHAT_ID = '3003';
const OTHER_CHAT_ID = '4004';
const T0 = '2026-12-02T09:00:00.000Z';

const ana = { id: 7, is_bot: false, first_name: 'Ana', last_name: 'Lima', username: 'ana' };
let nextMessageId = 500;
const say = (telegram, text, chatId = CHAT_ID) => telegram.pushUpdate({
    message: { message_id: nextMessageId++, date: 1, chat: { id: Number(chatId), type: 'private' }, from: ana, text }
});
const sent = telegram => telegram.calls('sendMessage').map(call => ({ chat: String(call.params.chat_id), text: call.params.text }));

function graph(id, name, triggers) {
    return {
        format: FLOW_GRAPH_FORMAT, id, name, start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers
    };
}

function dialogGraph() {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'review', name: 'Review', start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'ask' },
            {
                id: 'ask', type: 'dialog', label: 'Ask',
                dialog: {
                    title: 'Approve?', message: 'Check it.',
                    surface: { components: [{ id: 'root', component: 'Column', children: [] }], dataModel: {} },
                    actions: [{ id: 'yes', label: 'Yes', next: 'done' }],
                    channels: ['studio', 'telegram'], outputPath: 'review.answer'
                }
            },
            { id: 'done', type: 'end', label: 'Done' }
        ],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }
    };
}

const base = { enabled: true, overlap: 'queue', mode: 'simulate' };

async function fixture(t) {
    const configDir = await tempDir(t, 'flow-telegram-config-');
    const workspace = await tempDir(t, 'flow-telegram-ws-');
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    t.after(() => telegram.close());
    await writeJson(path.join(workspace, 'report.graph.json'), graph('weekly-report', 'Weekly report', [{ id: 'chat', kind: 'telegram', ...base, telegram: { command: 'report' } }]));
    await writeJson(path.join(workspace, 'ping.graph.json'), graph('ping', 'Ping', [{ id: 'chat', kind: 'telegram', ...base }]));
    await writeJson(path.join(workspace, '.flow-studio', 'settings.json'), { telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } });
    await writeDaemonSettingsFile(configDir);
    const env = childEnv(configDir, { FLOW_TEST_BOT_TOKEN: FAKE_BOT_TOKEN, FLOW_TELEGRAM_POLL_SECONDS: '1' });
    const cli = args => runCli(args, { cwd: workspace, env });
    const stored = await cli(['secrets', 'set', 'TELEGRAM_BOT', '--value-env', 'FLOW_TEST_BOT_TOKEN']);
    assert.equal(stored.code, 0, stored.stderr);
    assert.equal((await cli(['daemon', 'register', workspace])).code, 0);
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile, env: { FLOW_TELEGRAM_POLL_SECONDS: '1' } });
    const status = await until('the daemon polling the bot', async () => {
        const current = await daemonStatus(daemon);
        return current.modules?.telegram?.state === 'on' && current.modules.telegram.bots.length === 1 ? current : undefined;
    });
    return { configDir, workspace, telegram, daemon, status };
}

test('/run <command> starts the flow with the text and answers the run id; /flows lists the commands; another chat starts nothing', { timeout: 180_000 }, async t => {
    const { workspace, telegram, daemon } = await fixture(t);
    const history = (current, graphId) => current.triggers.find(item => item.graphId === graphId && item.triggerId === 'chat').history;

    say(telegram, '/run report hello');
    const answer = await until('the run answer', () => sent(telegram).find(message => /^Weekly report: started, run /.test(message.text)));
    assert.equal(answer.chat, CHAT_ID);
    const runId = /run (\S+)$/.exec(answer.text)[1];
    const record = await until('the run record', async () => {
        const value = JSON.parse(await fs.readFile(path.join(workspace, '.flow-studio', 'runs', `${runId}.json`), 'utf8'));
        return value.status === 'running' ? undefined : value;
    });
    assert.equal(record.status, 'completed');
    assert.equal(record.input.event.text, 'hello');
    assert.equal(record.input.event.command, 'report');
    assert.equal(record.input.event.chatId, CHAT_ID);
    assert.deepEqual(record.input.event.from, { id: 7, username: 'ana', name: 'Ana Lima' });
    assert.deepEqual(record.trigger, { kind: 'telegram', triggerId: 'chat', summary: '/run report from Ana Lima' });

    say(telegram, '/flows');
    const flows = await until('the command list', () => sent(telegram).find(message => message.text.startsWith('Commands:')));
    assert.match(flows.text, /\/run report - Weekly report/);
    assert.match(flows.text, /\/run ping - Ping/);

    say(telegram, '/run nothing-here');
    await until('the unknown command answer', () => sent(telegram).find(message => message.text.includes('No flow answers /run nothing-here')));

    // Another chat: nothing starts and nothing is answered there.
    say(telegram, '/run report from elsewhere', OTHER_CHAT_ID);
    say(telegram, '/flows');
    await until('a later answer', () => sent(telegram).filter(message => message.text.startsWith('Commands:')).length === 2);
    const current = await daemonStatus(daemon);
    assert.equal(history(current, 'weekly-report').length, 1);
    assert.equal(history(current, 'ping').length, 0);
    assert.ok(!sent(telegram).some(message => message.chat === OTHER_CHAT_ID));
});

test('with the daemon and flow serve announcing a Telegram dialog, only the daemon polls the bot', { timeout: 180_000 }, async t => {
    const { configDir, workspace, telegram } = await fixture(t);
    await writeJson(path.join(workspace, 'flow.graph.json'), dialogGraph());
    const server = await startCliServer({
        workspace, graphPath: path.join(workspace, 'flow.graph.json'),
        env: { FLOW_CONFIG_DIR: configDir, FLOW_LOCALE: 'en', FLOW_TELEGRAM_POLL_SECONDS: '1', FLOW_TEST_HOOKS: '1', FLOW_TELEGRAM_OWNER_CHECK_MS: '200' }
    });
    t.after(() => stopCliServer(server));

    const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph: dialogGraph(), input: {} } });
    assert.ok(started.status < 300, JSON.stringify(started.body));
    const actions = await until('the dialog announced by flow serve', () => telegram.calls('sendMessage').find(call => call.params.reply_markup?.inline_keyboard?.length));
    // Several poll rounds of one second, plus re-checks of the owner every 200 ms.
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.equal(telegram.maxConcurrentPolls, 1);

    // The daemon owns the bot: a button of the dialog flow serve announced is answered as expired, pointing to the Studio.
    const data = actions.params.reply_markup.inline_keyboard[0][0].callback_data;
    telegram.pushUpdate({ callback_query: { id: 'cb-expired', from: ana, chat_instance: 'c', data, message: { message_id: 1, date: 1, chat: { id: Number(CHAT_ID), type: 'private' } } } });
    const answered = await until('the expired answer', () => telegram.calls('answerCallbackQuery').find(call => call.params.callback_query_id === 'cb-expired'));
    assert.match(answered.params.text, /Flow Studio/);
    assert.equal(telegram.maxConcurrentPolls, 1);
});
