'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runFlowStudioGraph, setLocale, validateFlowStudioGraph } = require('../lib');
const { hasNews, notifyIdempotencyKey, resolveNotifyAttachments } = require('../lib/blocks/notify');

setLocale('en');

function graph(nodes) {
    const ids = nodes.map(node => node.id);
    return {
        version: 'flow-studio/v2',
        id: 'blocks-notify',
        name: 'Notify block',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

/** Records every message and answers with `respond(message)` (default: every channel delivered). */
function fakeNotify(respond = message => message.channels.map(channel => ({ channel, ok: true }))) {
    const sent = [];
    return { sent, async send(message) { sent.push(message); return respond(message); } };
}

const codes = result => result.errors.map(issue => issue.code);

test('validation asks for changesFrom, recipients and action URLs', () => {
    const ok = graph([{ id: 'tell', type: 'notify', notify: { channels: ['windows', 'email'], title: 'T', body: 'B', when: 'changes', changesFrom: 'news.fresh', email: { to: ['me@example.test'] }, actions: [{ id: 'open', label: 'Open', opens: 'url', url: 'https://example.test' }] } }]);
    assert.deepEqual(codes(validateFlowStudioGraph(ok)), []);

    const noPath = graph([{ id: 'tell', type: 'notify', notify: { channels: ['windows'], title: 'T', body: 'B', when: 'changes' } }]);
    assert.ok(validateFlowStudioGraph(noPath).errors.some(issue => issue.code === 'notify.changesFrom'));
    const noRecipients = graph([{ id: 'tell', type: 'notify', notify: { channels: ['email'], title: 'T', body: 'B', when: 'always' } }]);
    assert.ok(validateFlowStudioGraph(noRecipients).errors.some(issue => issue.code === 'notify.email'));
    const badAction = graph([{ id: 'tell', type: 'notify', notify: { channels: ['telegram'], title: 'T', body: 'B', when: 'always', actions: [{ id: 'a', label: 'A', opens: 'url' }, { id: 'a', label: 'B', opens: 'panel' }] } }]);
    const actionIssues = validateFlowStudioGraph(badAction).errors.filter(issue => issue.code === 'notify.action');
    assert.equal(actionIssues.length, 2, JSON.stringify(actionIssues));
    const badChannel = graph([{ id: 'tell', type: 'notify', notify: { channels: ['pager'], title: 'T', body: 'B', when: 'always' } }]);
    assert.ok(validateFlowStudioGraph(badChannel).errors.some(issue => issue.code === 'notify.config'));
});

test('"only when there is news" sends nothing on an empty list and sends once when the list has items', async () => {
    const node = {
        id: 'tell', type: 'notify',
        notify: { channels: ['windows', 'telegram'], title: '{{count}} new items', body: 'Top: {{top}}', attach: ['charts.bySource', 'report'], when: 'changes', changesFrom: 'news.fresh', actions: [{ id: 'panel', label: 'Open', opens: 'panel' }] }
    };

    const quiet = fakeNotify();
    const empty = await runFlowStudioGraph({ graph: graph([node]), input: { count: 0, news: { fresh: [] } }, services: { notify: quiet } });
    assert.equal(empty.status, 'completed', empty.error);
    assert.equal(quiet.sent.length, 0);
    assert.equal(empty.effects.length, 0);
    assert.ok(empty.events.some(event => event.kind === 'node.output' && /holds no news/.test(event.message)));

    const notify = fakeNotify();
    const input = {
        count: 2, top: 'First',
        news: { fresh: [{ title: 'First' }, { title: 'Second' }] },
        charts: { bySource: [{ format: 'png', path: 'charts/by-source.png', artifactId: 'a1' }, { format: 'svg', path: 'charts/by-source.svg' }] },
        report: 'out/report.md'
    };
    const result = await runFlowStudioGraph({ graph: graph([node]), input, services: { notify } });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(notify.sent.length, 1);
    const [message] = notify.sent;
    assert.equal(message.title, '2 new items');
    assert.equal(message.body, 'Top: First');
    assert.deepEqual(message.attachments, ['charts/by-source.png', 'charts/by-source.svg', 'out/report.md']);
    assert.deepEqual(message.channels, ['windows', 'telegram']);
    assert.deepEqual(message.actions, [{ id: 'panel', label: 'Open', opens: 'panel' }]);
    assert.equal(message.idempotencyKey, notifyIdempotencyKey(result.runId, 'tell'));
    assert.equal(result.effects.length, 1);
    assert.equal(result.effects[0].kind, 'message');
    assert.equal(result.effects[0].status, 'completed');
});

test('a channel failure is a warning while another channel delivered; all channels failing fails the node', async () => {
    const node = { id: 'tell', type: 'notify', notify: { channels: ['windows', 'email'], title: 'Hi', body: 'There', when: 'always', email: { to: ['{{to}}'] } } };
    const partial = fakeNotify(() => [{ channel: 'windows', ok: true }, { channel: 'email', ok: false, error: 'smtp down' }]);
    const ok = await runFlowStudioGraph({ graph: graph([node]), input: { to: 'me@example.test' }, services: { notify: partial } });
    assert.equal(ok.status, 'completed', ok.error);
    assert.deepEqual(partial.sent[0].email, { to: ['me@example.test'] });
    assert.ok(ok.events.some(event => /could not send through email: email: smtp down/.test(event.message || '')));

    const down = fakeNotify(message => message.channels.map(channel => ({ channel, ok: false, error: 'down' })));
    const failed = await runFlowStudioGraph({ graph: graph([node]), input: { to: 'me@example.test' }, services: { notify: down } });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /could not send any notification/);
});

test('without a service the block simulates in simulation mode and fails otherwise', async () => {
    const node = { id: 'tell', type: 'notify', notify: { channels: ['windows'], title: 'Hi', body: 'There', when: 'always' } };
    const simulated = await runFlowStudioGraph({ graph: graph([node]), simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    const missing = await runFlowStudioGraph({ graph: graph([node]), services: {} });
    assert.equal(missing.status, 'failed');
    assert.match(missing.error, /host service "notify"/);
});

test('"failure" sends when reached, gated by changesFrom when set; helpers', async () => {
    const notify = fakeNotify();
    const node = { id: 'tell', type: 'notify', notify: { channels: ['windows'], title: 'Failed', body: '{{reason}}', when: 'failure', changesFrom: 'errors' } };
    await runFlowStudioGraph({ graph: graph([node]), input: { errors: [] }, services: { notify } });
    assert.equal(notify.sent.length, 0);
    await runFlowStudioGraph({ graph: graph([node]), input: { errors: ['boom'], reason: 'boom' }, services: { notify } });
    assert.equal(notify.sent.length, 1);
    assert.equal(notify.sent[0].body, 'boom');

    assert.equal(hasNews([]), false);
    assert.equal(hasNews({}), false);
    assert.equal(hasNews('  '), false);
    assert.equal(hasNews(0), true);
    assert.deepEqual(resolveNotifyAttachments(['{{dir}}/a.png', 'missing'], { dir: 'out' }, { resolveTemplate: (text, values) => text.replace('{{dir}}', values.dir) }), ['out/a.png']);
});
