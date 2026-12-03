'use strict';

// E-mail trigger (slice K5): against a local IMAP server, messages present when the trigger is enabled start nothing;
// a new message that passes the filters starts one run a minute later by the test clock, with sender, recipients,
// subject, date, text and the saved attachment in `input.event`, and is then flagged \Seen while the others keep their
// flags; a wrong password is an `error` in the trigger's history and the daemon keeps answering; imapflow is not loaded
// at start.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const hoodiecrow = require('hoodiecrow-imap');
const { ImapFlow } = require('imapflow');
const { childEnv, daemonStatus, defer, runCli, setClock, startDaemon, tempDir, until, writeDaemonSettingsFile, writeJson, PACKAGE_ROOT } = require('./helpers/daemon');

const { FLOW_GRAPH_FORMAT } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));

const T0 = '2026-12-02T09:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const USER = 'testuser';
const PASSWORD = 'testpass';
const WRONG_PASSWORD = 'not-the-password-7f3a';

function graph(id, triggers) {
    return {
        format: FLOW_GRAPH_FORMAT, id, name: id, start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [], budget: { maxSteps: 20, maxDurationMs: 60_000 }, triggers
    };
}

const emailTrigger = (id, port, email) => ({
    id, kind: 'email', enabled: true, overlap: 'queue', mode: 'simulate',
    email: { host: '127.0.0.1', port, secure: false, user: USER, passwordSecret: 'MAIL_PASSWORD', ...email }
});

function plainMessage({ from, subject, text }) {
    return [`From: ${from}`, 'To: Flow <flow@example.com>', `Subject: ${subject}`, 'Date: Wed, 02 Dec 2026 08:59:00 +0000',
        'Message-ID: <plain@example.com>', 'Content-Type: text/plain; charset=utf-8', '', text, ''].join('\r\n');
}

const ATTACHMENT = 'name,total\nwidgets,42\n';
function messageWithAttachment() {
    return [
        'From: Alice Example <alice@example.com>',
        'To: Flow <flow@example.com>, Ops <ops@example.com>',
        'Cc: Boss <boss@example.com>',
        'Subject: Invoice 42 ready',
        'Date: Wed, 02 Dec 2026 09:00:30 +0000',
        'Message-ID: <invoice-42@example.com>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b1"',
        '',
        '--b1',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Please find the invoice attached.',
        '--b1',
        'Content-Type: text/csv; name="invoice:42.csv"',
        'Content-Disposition: attachment; filename="invoice:42.csv"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(ATTACHMENT).toString('base64'),
        '--b1--',
        ''
    ].join('\r\n');
}

async function startImap(t) {
    const server = hoodiecrow({
        storage: {
            INBOX: { messages: [{ raw: plainMessage({ from: 'Alice Example <alice@example.com>', subject: 'Invoice 41 (old)', text: 'Already here.' }), flags: [] }] },
            '': { separator: '/' }
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    defer(t, () => new Promise(resolve => server.close(resolve)));
    return server.server.address().port;
}

/** A client of the test itself, to append messages while the daemon runs and to read their flags. */
async function withMailbox(port, work) {
    const client = new ImapFlow({ host: '127.0.0.1', port, secure: false, auth: { user: USER, pass: PASSWORD }, logger: false, disableAutoIdle: true });
    client.on('error', () => undefined);
    await client.connect();
    try {
        return await work(client);
    } finally {
        await client.logout().catch(() => client.close());
    }
}

const flagsByUid = port => withMailbox(port, async client => {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
        const messages = await client.fetchAll('1:*', { uid: true, flags: true });
        return Object.fromEntries(messages.map(message => [message.uid, [...message.flags].sort()]));
    } finally {
        lock.release();
    }
});

const readRecord = async (workspace, runId) => JSON.parse(await fs.readFile(path.join(workspace, '.flow-studio', 'runs', `${runId}.json`), 'utf8'));

test('imapflow is not loaded when the daemon modules are', () => {
    const script = [
        `require(${JSON.stringify(path.join(PACKAGE_ROOT, 'lib', 'cli.js'))});`,
        `require(${JSON.stringify(path.join(PACKAGE_ROOT, 'lib', 'features', 'triggers', 'sources', 'index.js'))});`,
        `const { loadedHeavyModules } = require(${JSON.stringify(path.join(PACKAGE_ROOT, 'lib', 'heavy-modules.js'))});`,
        'process.stdout.write(JSON.stringify(loadedHeavyModules()));'
    ].join('\n');
    const loaded = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', windowsHide: true }));
    assert.equal(loaded.includes('imapflow'), false, `loaded: ${loaded.join(', ')}`);
});

test('a new matching message starts one run and is marked read; others start nothing; a wrong password is an error', { timeout: 180_000 }, async t => {
    const port = await startImap(t);
    const configDir = await tempDir(t, 'flow-email-config-');
    const workspace = await tempDir(t, 'flow-email-ws-');
    const env = childEnv(configDir, { K5_PASSWORD: PASSWORD, K5_WRONG: WRONG_PASSWORD });
    const cli = args => runCli(args, { cwd: workspace, env });
    await writeJson(path.join(workspace, 'mail.graph.json'), graph('mail', [
        emailTrigger('invoices', port, { from: 'ALICE@example.com', subject: 'invoice' }),
        emailTrigger('wrong', port, { passwordSecret: 'MAIL_WRONG' })
    ]));
    for (const [name, variable] of [['MAIL_PASSWORD', 'K5_PASSWORD'], ['MAIL_WRONG', 'K5_WRONG']]) {
        const stored = await cli(['secrets', 'set', name, '--value-env', variable]);
        assert.equal(stored.code, 0, stored.stderr);
    }
    await writeDaemonSettingsFile(configDir);
    assert.equal((await cli(['daemon', 'register', workspace])).code, 0);
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);

    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile });
    const tickedAt = iso => until(`tick at ${iso}`, async () => {
        const current = await daemonStatus(daemon);
        return current.lastTickAt === iso ? current : undefined;
    }, 60_000);
    const history = (current, triggerId) => current.triggers.find(item => item.triggerId === triggerId).history;

    // Enabling: the message already in the mailbox starts nothing; the wrong password is an error, the daemon runs on.
    let current = await tickedAt(T0);
    assert.deepEqual(history(current, 'invoices'), []);
    const errors = history(current, 'wrong');
    assert.deepEqual(errors.map(entry => entry.decision), ['error']);
    assert.ok(errors[0].reason, 'the error has a reason');
    assert.equal(current.modules.email.state, 'on');
    assert.equal(current.modules.email.checking, 2);
    assert.deepEqual(current.modules.email.errors.map(item => item.trigger), ['mail.graph.json#wrong']);

    // A new message from the filtered sender with the filtered subject and an attachment, and one from another sender.
    await withMailbox(port, async client => {
        await client.append('INBOX', messageWithAttachment(), []);
        await client.append('INBOX', plainMessage({ from: 'Bob <bob@example.com>', subject: 'Invoice 43', text: 'Not from Alice.' }), []);
    });

    // Thirty seconds later the mailbox is not checked again.
    await setClock(clockFile, at(30));
    current = await tickedAt(at(30));
    assert.deepEqual(history(current, 'invoices'), []);
    assert.equal(history(current, 'wrong').length, 1);

    // A minute after the first check: one run for Alice's message, nothing for Bob's.
    await setClock(clockFile, at(60));
    current = await tickedAt(at(60));
    const ran = history(current, 'invoices');
    assert.deepEqual(ran.map(entry => [entry.decision, entry.event]), [['ran', 'From Alice Example <alice@example.com>: Invoice 42 ready']]);
    const record = await until('run settled', async () => {
        const value = await readRecord(workspace, ran[0].runId);
        return value.status === 'running' || value.status === 'waiting' ? undefined : value;
    });
    assert.equal(record.status, 'completed');
    assert.deepEqual(record.trigger, { kind: 'email', triggerId: 'invoices', summary: 'From Alice Example <alice@example.com>: Invoice 42 ready' });
    const event = record.input.event;
    assert.equal(event.messageId, '<invoice-42@example.com>');
    assert.equal(event.from, 'Alice Example <alice@example.com>');
    assert.deepEqual(event.to, ['Flow <flow@example.com>', 'Ops <ops@example.com>']);
    assert.deepEqual(event.cc, ['Boss <boss@example.com>']);
    assert.equal(event.subject, 'Invoice 42 ready');
    assert.equal(event.date, '2026-12-02T09:00:30.000Z');
    assert.equal(event.text.trim(), 'Please find the invoice attached.');
    assert.equal(event.attachments.length, 1);
    const [attachment] = event.attachments;
    assert.equal(attachment.name, 'invoice_42.csv', 'the name is made safe for the file system');
    assert.equal(attachment.contentType, 'text/csv');
    assert.equal(attachment.size, Buffer.byteLength(ATTACHMENT));
    assert.match(attachment.path.split(path.sep).join('/'), /\/\.flow-studio\/inbox\/\d+-2\/invoice_42\.csv$/);
    assert.equal(path.dirname(path.dirname(path.dirname(attachment.path))), path.join(workspace, '.flow-studio'));
    assert.equal(await fs.readFile(attachment.path, 'utf8'), ATTACHMENT);

    // Only the new matching message is flagged \Seen; the old one and Bob's keep their flags.
    assert.deepEqual(await until('message 2 seen', async () => {
        const flags = await flagsByUid(port);
        return flags[2]?.includes('\\Seen') ? flags : undefined;
    }), { 1: [], 2: ['\\Seen'], 3: [] });

    // The wrong password: a second error a minute later, listed by `flow triggers list --json`, without the password.
    assert.deepEqual(history(current, 'wrong').map(entry => entry.decision), ['error', 'error']);
    const listed = await cli(['triggers', 'list', '--json']);
    assert.equal(listed.code, 0, listed.stderr);
    const wrong = JSON.parse(listed.stdout).triggers.find(item => item.triggerId === 'wrong');
    assert.equal(wrong.kind, 'email');
    assert.ok(wrong.history.some(entry => entry.decision === 'error'));
    assert.equal(listed.stdout.includes(WRONG_PASSWORD), false);
    assert.equal(daemon.output().includes(WRONG_PASSWORD), false);
    const state = await fs.readFile(path.join(configDir, 'schedule-state.json'), 'utf8').catch(() => '');
    assert.equal(state.includes(WRONG_PASSWORD), false);
    assert.equal((await daemonStatus(daemon)).running, true, 'the daemon still answers its status');

    // A later minute starts nothing more for the handled message.
    await setClock(clockFile, at(120));
    current = await tickedAt(at(120));
    assert.equal(history(current, 'invoices').length, 1);
});
