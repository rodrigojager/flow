'use strict';

/**
 * End-to-end proof of the plan: the news-monitor template, created with `flow template`, runs simulated under
 * `flow daemon run` with a fake clock against a fake web (RSS and Atom feeds) and a fake Telegram Bot API. The first
 * scheduled run is answered on Telegram, the second through `POST /api/runs/{id}/answer` of `flow serve`; each one
 * draws the chart, notifies (Windows through a fake host bridge, and Telegram) and stores the items it saw, so the
 * second run gets only the item it has not seen and the third finds no news. The same flow is then packed as a
 * portable app whose `--self-test` runs it and answers its dialog through the host.
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { startFakeTelegram } = require('./helpers/fake-telegram');
const { startFakeWeb } = require('./helpers/fake-web');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(PACKAGE_ROOT, 'lib', 'index.js');
const GRAPH_FILE = 'news-monitor.graph.json';
/** Fake values: they reach only the fake servers of this test. */
const FAKE_BOT_TOKEN = '987654:fake-e2e-bot-token-not-a-secret';
const FAKE_HOST_TOKEN = 'fake-e2e-host-token';
const CHAT_ID = '3003';
const SERVE_TOKEN = 'e2e-serve-token';

/** Cleanups run last-in first-out: processes stop before their folders are removed. */
function deferrer(t) {
    const tasks = [];
    t.after(async () => {
        for (const task of tasks.reverse()) await Promise.resolve().then(task).catch(() => undefined);
    });
    return task => tasks.push(task);
}

async function until(description, probe, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        try {
            last = await probe();
            if (last) return last;
        } catch (error) {
            last = error;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`timed out waiting for ${description}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

function runCli(args, { cwd, env, stdin }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.stdin.end(stdin ?? '');
    return once(child, 'exit').then(([code]) => ({ code, stdout, stderr }));
}

function startCli(args, { cwd, env }) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += String(chunk); });
    child.stderr.on('data', chunk => { output += String(chunk); });
    return { child, output: () => output };
}

async function stopChild(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
}

/** A host bridge stand-in: records `POST /notify` and `POST /dialog-open` with their token and answers 204. */
async function startFakeHost() {
    const received = [];
    const server = http.createServer((request, response) => {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            received.push({ method: request.method, url: request.url, token: request.headers['x-flow-host-token'], body: body ? JSON.parse(body) : undefined });
            response.writeHead(204);
            response.end();
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        received,
        endpoint: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); })
    };
}

async function freePort() {
    return new Promise(resolve => {
        const probe = http.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    });
}

async function readRuns(workspace) {
    const dir = path.join(workspace, '.flow-studio', 'runs');
    const records = [];
    for (const name of (await fs.readdir(dir).catch(() => [])).filter(file => file.endsWith('.json'))) {
        try { records.push(JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))); } catch { /* being written */ }
    }
    return records.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

async function daemonControl(configDir, method, pathname) {
    const info = JSON.parse(await fs.readFile(path.join(configDir, 'daemon-control.json'), 'utf8'));
    const response = await fetch(`${info.endpoint}${pathname}`, { method, headers: { 'x-flow-daemon-token': info.token }, signal: AbortSignal.timeout(10_000) });
    return response.json();
}

function newsItem(feed, index, published) {
    return { title: `${feed} story ${index}`, link: `http://news.test/${feed}/${index}`, published, summary: `About ${feed} ${index}` };
}

/** The Telegram messages the fake Bot API received, with their inline buttons. */
function sentMessages(telegram) {
    return telegram.calls('sendMessage').map(call => ({ text: call.params.text, buttons: call.params.reply_markup?.inline_keyboard?.flat() || [] }));
}

test('news monitor end to end: daemon with a fake clock, Telegram and API answers, chart, notifications, seen items; then packed and self-tested', { timeout: 900_000 }, async t => {
    const defer = deferrer(t);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-e2e-'));
    defer(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    const workspace = path.join(root, 'workspace');
    const configDir = path.join(root, 'config');
    await Promise.all([workspace, configDir, path.join(root, 'local'), path.join(root, 'roaming')].map(dir => fs.mkdir(dir, { recursive: true })));

    const web = await startFakeWeb();
    defer(() => web.close());
    const telegram = await startFakeTelegram({ token: FAKE_BOT_TOKEN });
    defer(() => telegram.close());
    const host = await startFakeHost();
    defer(() => host.close());
    const env = {
        ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: configDir, FLOW_TEST_HOOKS: '1',
        FLOW_TELEGRAM_POLL_SECONDS: '1', FLOW_NOTIFY_TOAST: '0', FLOW_HOST_ENDPOINT: host.endpoint, FLOW_HOST_TOKEN: FAKE_HOST_TOKEN,
        LOCALAPPDATA: path.join(root, 'local'), APPDATA: path.join(root, 'roaming')
    };

    // The workspace: the template, pointed at the fake feeds, scheduled in UTC and simulated (no AI provider).
    const created = await runCli(['template', 'news-monitor'], { cwd: workspace, env });
    assert.equal(created.code, 0, created.stderr);
    assert.match(created.stdout, /Created "News monitor" from the template news-monitor/);
    const graphPath = path.join(workspace, GRAPH_FILE);
    const graph = JSON.parse(await fs.readFile(graphPath, 'utf8'));
    graph.nodes.find(node => node.id === 'read-feeds').rss.feeds = [`${web.base}/feeds/alpha.xml`, `${web.base}/feeds/beta.xml`];
    graph.permissions.networkHosts = [web.host];
    Object.assign(graph.triggers[0], { mode: 'simulate', schedule: { ...graph.triggers[0].schedule, tz: 'UTC' } });
    await fs.writeFile(graphPath, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');
    web.feeds.alpha.push(newsItem('alpha', 1, '2026-12-01T08:00:00.000Z'), newsItem('alpha', 2, '2026-12-01T09:00:00.000Z'));
    web.feeds.beta.push(newsItem('beta', 1, '2026-12-01T10:00:00.000Z'));

    // Telegram: the bot token goes to the vault (standard input), the workspace settings name it.
    const stored = await runCli(['secrets', 'set', 'TELEGRAM_BOT'], { cwd: workspace, env, stdin: FAKE_BOT_TOKEN });
    assert.equal(stored.code, 0, stored.stderr);
    await fs.mkdir(path.join(workspace, '.flow-studio'), { recursive: true });
    await fs.writeFile(path.join(workspace, '.flow-studio', 'settings.json'), JSON.stringify({ telegram: { botSecret: 'TELEGRAM_BOT', chatId: CHAT_ID, apiRoot: telegram.apiRoot } }));

    const registered = await runCli(['daemon', 'register', workspace], { cwd: workspace, env });
    assert.equal(registered.code, 0, registered.stderr);

    const clockFile = path.join(configDir, 'clock.txt');
    const setClock = async iso => {
        await fs.writeFile(clockFile, iso, 'utf8');
        await until(`tick at ${iso}`, async () => (await daemonControl(configDir, 'GET', '/status')).lastTickAt === iso);
    };
    await fs.writeFile(clockFile, '2026-12-02T05:59:30.000Z', 'utf8');
    const daemon = startCli(['daemon', 'run', '--clock', clockFile], { cwd: workspace, env });
    defer(() => stopChild(daemon.child));
    await until('the daemon control endpoint', () => fs.readFile(path.join(configDir, 'daemon-control.json'), 'utf8').then(Boolean));
    await setClock('2026-12-02T05:59:30.000Z');
    assert.equal((await readRuns(workspace)).length, 0, 'nothing runs before the window opens');

    const waitFor = (description, index, statuses) => until(description, async () => {
        const record = (await readRuns(workspace))[index];
        assert.notEqual(record?.status, 'failed', record?.error);
        return record && statuses.includes(record.status) ? record : undefined;
    }, 120_000);

    // Run 1 at 06:00: three new items, the Review dialog waits; it is answered on Telegram.
    await setClock('2026-12-02T06:00:10.000Z');
    let record = await waitFor('run 1 to wait for the review', 0, ['waiting']);
    assert.deepEqual(record.trigger, { kind: 'schedule', triggerId: 'every-30-minutes', scheduledFor: '2026-12-02T06:00:00.000Z' });
    assert.equal(record.result.waiting.kind, 'dialog');
    assert.equal(record.result.waiting.nodeId, 'review');
    const actions = await until('the Telegram dialog', () => sentMessages(telegram).find(message => message.buttons.some(button => button.text === 'Approve')));
    assert.ok(host.received.some(call => call.url === '/dialog-open' && call.body.runId === record.id && call.token === FAKE_HOST_TOKEN), 'the app channel is told the dialog opened');
    const telegramFiles = () => [...telegram.calls('sendPhoto'), ...telegram.calls('sendDocument')];
    const filesBeforeAnswer = telegramFiles().length;
    const approve = actions.buttons.find(button => button.text === 'Approve');
    telegram.pushUpdate({
        callback_query: {
            id: 'cb-e2e-1', from: { id: 7, is_bot: false, first_name: 'Ana', username: 'ana' }, chat_instance: 'c', data: approve.callback_data,
            message: { message_id: 1, date: 1, chat: { id: Number(CHAT_ID), type: 'private' } }
        }
    });
    record = await waitFor('run 1 to complete', 0, ['completed']);
    let context = record.result.finalContext;
    assert.equal(context.news.items.length, 3);
    assert.equal(context.news.fresh.length, 3);
    assert.equal(context.news.summaries.results.length, 3);
    assert.equal(context.review.answer.action, 'approve');
    assert.equal(context.review.answer.channel, 'telegram');
    assert.equal(context.review.answer.by, '@ana');
    assert.ok(record.result.visited.includes('done'));

    // The chart: a simulated run renders the SVG only (chart block), with one bar per feed.
    const charts = context.charts.bySource.files;
    assert.deepEqual(charts.map(file => file.format), ['svg']);
    const chartFile = charts[0].path;
    assert.equal(path.dirname(chartFile), path.join(workspace, '.flow-studio', 'artifacts', record.id));
    const svg = await fs.readFile(chartFile, 'utf8');
    assert.ok(svg.includes('alpha.xml') && svg.includes('beta.xml'), 'the chart groups by feed');

    // The notification: Windows through the host bridge with the chart, and Telegram with the chart attached.
    const notified = () => host.received.filter(call => call.url === '/notify' && call.body.tag?.endsWith(':notify'));
    await until('the Windows notification of run 1', () => notified().length === 1);
    assert.equal(notified()[0].token, FAKE_HOST_TOKEN);
    assert.ok(notified()[0].body.title && notified()[0].body.body, 'the toast has a title and the bulletin');
    await until('the Telegram notification of run 1', () => telegramFiles().length === filesBeforeAnswer + 1);
    const sentChart = telegramFiles().at(-1).params;
    assert.equal(String(sentChart.chat_id), CHAT_ID);
    assert.ok(Object.values(sentChart.__files || {}).some(file => file.filename === path.basename(chartFile)), 'the chart goes with the Telegram notification');
    assert.ok(!JSON.stringify(record).includes(FAKE_BOT_TOKEN), 'the bot token never reaches the run record');

    // Run 2 at 06:30: one new item and one already seen (republished); only the new one goes on. Answered by the API.
    web.feeds.alpha.push(newsItem('alpha', 3, '2026-12-02T06:20:00.000Z'));
    web.feeds.beta.push({ ...newsItem('beta', 1, '2026-12-02T06:25:00.000Z'), title: 'beta story 1 (updated)' });
    await setClock('2026-12-02T06:30:10.000Z');
    record = await waitFor('run 2 to wait for the review', 1, ['waiting']);
    assert.equal(record.trigger.scheduledFor, '2026-12-02T06:30:00.000Z');
    const port = await freePort();
    const serve = startCli(['serve', GRAPH_FILE, '--port', String(port), '--token', SERVE_TOKEN, '--simulate'], { cwd: workspace, env });
    defer(() => stopChild(serve.child));
    const api = (method, pathname, body) => fetch(`http://127.0.0.1:${port}${pathname}`, {
        method, headers: { 'x-flow-studio-token': SERVE_TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000)
    });
    await until('flow serve', async () => (await api('GET', '/api/health')).ok);
    const studio = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(studio.status, 200);
    assert.match(await studio.text(), /<div id="root"/, 'flow serve serves the Studio');
    const dialog = await (await api('GET', `/api/runs/${record.id}/dialog`)).json();
    assert.equal(dialog.dialog.nodeId, 'review');
    assert.deepEqual(dialog.dialog.actions.map(action => action.id), ['approve', 'redo', 'discard']);
    const answered = await api('POST', `/api/runs/${record.id}/answer`, { action: 'approve', data: { comment: 'Good.' } });
    assert.equal(answered.status, 202, await answered.text());
    record = await waitFor('run 2 to complete', 1, ['completed']);
    context = record.result.finalContext;
    assert.deepEqual(context.news.items.map(item => item.link).sort(), ['http://news.test/alpha/3', 'http://news.test/beta/1']);
    assert.deepEqual(context.news.fresh.map(item => item.link), ['http://news.test/alpha/3'], 'the Data block filters the item already seen');
    assert.equal(context.review.answer.channel, 'studio');
    assert.equal(context.review.answer.data.comment, 'Good.');
    await until('the Windows notification of run 2', () => notified().length === 2);
    const late = await api('POST', `/api/runs/${record.id}/answer`, { action: 'discard' });
    assert.equal(late.status, 409, 'a second answer is refused');

    // Run 3 at 07:00: nothing new, the flow ends without asking or notifying.
    await setClock('2026-12-02T07:00:10.000Z');
    record = await waitFor('run 3 to complete', 2, ['completed']);
    assert.ok(record.result.visited.includes('no-news'));
    assert.ok(!record.result.visited.includes('review'));
    assert.equal(notified().length, 2);

    const status = await daemonControl(configDir, 'GET', '/status');
    const history = status.triggers.find(item => item.triggerId === 'every-30-minutes').history;
    assert.deepEqual(history.map(entry => entry.scheduledFor), ['2026-12-02T06:00:00.000Z', '2026-12-02T06:30:00.000Z', '2026-12-02T07:00:00.000Z']);
    assert.ok(history.every(entry => entry.decision === 'ran'));

    await stopChild(serve.child);
    await daemonControl(configDir, 'POST', '/stop');
    const [code] = await once(daemon.child, 'exit');
    assert.equal(code, 0, daemon.output());

    // The same flow packed as a portable app; its self-test runs it simulated and answers the dialog through the host.
    if (process.platform !== 'win32') {
        t.diagnostic('flow pack builds Windows apps only: the packed self-test is skipped on this platform');
        return;
    }
    if (!existsSync(path.join(PACKAGE_ROOT, 'lib', 'runtime', 'runtime.json'))) {
        spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'scripts', 'build-runtime.mjs')], { stdio: 'inherit' });
    }
    const outDir = path.join(root, 'dist');
    const packed = await runCli(['pack', GRAPH_FILE, '--name', 'News Monitor', '--icon', 'newspaper', '--portable', '--out', outDir, '--json'], { cwd: workspace, env });
    assert.equal(packed.code, 0, packed.stderr);
    const app = JSON.parse(packed.stdout).file;
    assert.equal(app, path.join(outDir, 'News Monitor.exe'));
    const appBytes = await fs.readFile(app);
    assert.ok(!appBytes.includes(Buffer.from(FAKE_BOT_TOKEN)), 'no vault value goes inside the package');
    const report = path.join(root, 'self-test.json');
    const { FLOW_HOST_ENDPOINT: _endpoint, FLOW_HOST_TOKEN: _token, FLOW_TEST_HOOKS: _hooks, ...appEnv } = env;
    delete appEnv.Path;
    // Spawned without blocking: the packed runtime reads the fake feeds served by this process.
    const selfTest = spawn(app, ['--self-test'], {
        env: { ...appEnv, PATH: `${process.env.SystemRoot}\\System32`, FLOW_HOST_SELF_TEST_OUT: report, FLOW_HOST_TOAST: '0' },
        windowsHide: true, stdio: 'ignore', timeout: 300_000
    });
    defer(() => stopChild(selfTest));
    await once(selfTest, 'exit');
    const result = JSON.parse(await fs.readFile(report, 'utf8'));
    if (!result.ok) {
        const appData = path.join(root, 'local', 'Flow Apps', 'news-monitor');
        const logs = await Promise.all(['host.log', 'runtime.log'].map(name => fs.readFile(path.join(appData, name), 'utf8').then(text => `${name}:\n${text.slice(-4000)}`, () => `${name}: missing`)));
        assert.fail(`${JSON.stringify(result)}\n${logs.join('\n')}`);
    }
    assert.equal(result.status, 'completed');
    assert.equal(result.dialogsAnswered, 1);
});
