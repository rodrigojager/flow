'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    FLOW_GRAPH_FORMAT,
    FLOW_STUDIO_TRIGGER_KINDS,
    setLocale,
    validateFlowStudioGraph,
    validateFlowStudioGraphSchema
} = require('../lib');

const base = { enabled: true, overlap: 'queue', mode: 'real' };

/** One valid trigger per kind, with the required fields of its kind (top level and nested). */
const VALID = {
    schedule: { id: 'schedule-1', kind: 'schedule', ...base, overlap: 'skip', schedule: { every: '30m', tz: 'UTC' }, catchUp: 'once' },
    webhook: { id: 'webhook-1', kind: 'webhook', ...base, webhook: { secret: 'HOOK_SECRET', check: 'token' } },
    folder: { id: 'folder-1', kind: 'folder', ...base, folder: { path: 'inbox' } },
    run: { id: 'run-1', kind: 'run', ...base, run: { graph: 'other' } },
    email: { id: 'email-1', kind: 'email', ...base, email: { host: 'imap.example.com', port: 993, secure: true, user: 'me', passwordSecret: 'MAIL_PASSWORD' } },
    git: { id: 'git-1', kind: 'git', ...base, git: { repository: '.', branch: 'main' } },
    logon: { id: 'logon-1', kind: 'logon', ...base },
    telegram: { id: 'telegram-1', kind: 'telegram', ...base, telegram: { command: 'report' } }
};

/** Required fields of each kind, as paths inside the trigger. */
const REQUIRED = {
    schedule: ['schedule', 'catchUp'],
    webhook: ['webhook', 'webhook/secret', 'webhook/check'],
    folder: ['folder', 'folder/path'],
    run: ['run', 'run/graph'],
    email: ['email', 'email/host', 'email/port', 'email/secure', 'email/user', 'email/passwordSecret'],
    git: ['git', 'git/repository', 'git/branch'],
    logon: [],
    telegram: []
};
const COMMON_REQUIRED = ['id', 'enabled', 'overlap', 'mode'];

function graphWith(trigger) {
    return {
        format: FLOW_GRAPH_FORMAT,
        id: 'news',
        name: 'News',
        start: 'entry',
        nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
        edges: [],
        budget: { maxSteps: 50, maxDurationMs: 60_000 },
        triggers: [trigger]
    };
}

function without(trigger, at) {
    const copy = structuredClone(trigger);
    const parts = at.split('/');
    let cursor = copy;
    for (const part of parts.slice(0, -1)) cursor = cursor[part];
    delete cursor[parts[parts.length - 1]];
    return copy;
}

const errorsOf = graph => validateFlowStudioGraph(graph).errors;

for (const language of ['en', 'pt-BR']) {
    test(`every kind validates, and each missing field is one issue (${language})`, () => {
        setLocale(language);
        try {
            assert.deepEqual([...FLOW_STUDIO_TRIGGER_KINDS].sort(), Object.keys(VALID).sort());
            for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
                const valid = graphWith(VALID[kind]);
                assert.deepEqual(errorsOf(valid), [], `${kind} is valid`);
                assert.deepEqual(validateFlowStudioGraphSchema(valid), [], `${kind} matches the schema`);
                for (const field of [...COMMON_REQUIRED, ...REQUIRED[kind]]) {
                    const broken = graphWith(without(VALID[kind], field));
                    const errors = errorsOf(broken);
                    assert.equal(errors.length, 1, `${kind} without ${field}: ${JSON.stringify(errors)}`);
                    assert.equal(errors[0].code, 'trigger.field');
                    assert.equal(errors[0].path, `triggers/0/${field}`);
                    assert.ok(errors[0].message.includes(field.replace(/\//g, '.')), errors[0].message);
                    assert.ok(validateFlowStudioGraphSchema(broken).length > 0, `the schema rejects ${kind} without ${field}`);
                }
            }
            const unknown = graphWith({ ...VALID.logon, kind: 'pigeon' });
            const errors = errorsOf(unknown);
            assert.equal(errors.length, 1, JSON.stringify(errors));
            assert.equal(errors[0].code, 'trigger.kind');
            assert.ok(errors[0].message.includes('pigeon'));
            assert.ok(validateFlowStudioGraphSchema(unknown).length > 0);
            const missingKind = errorsOf(graphWith(without(VALID.logon, 'kind')));
            assert.deepEqual(missingKind.map(issue => issue.code), ['trigger.kind']);
        } finally {
            setLocale('en');
        }
    });
}

test('messages are translated', () => {
    setLocale('pt-BR');
    try {
        const [error] = errorsOf(graphWith(without(VALID.webhook, 'webhook/secret')));
        assert.match(error.message, /precisa de "webhook.secret"/);
        const [unknown] = errorsOf(graphWith({ ...VALID.logon, kind: 'pigeon' }));
        assert.match(unknown.message, /tipo desconhecido/);
    } finally {
        setLocale('en');
    }
    const [error] = errorsOf(graphWith(without(VALID.webhook, 'webhook/secret')));
    assert.match(error.message, /needs "webhook.secret"/);
});

test('the rules of each kind', () => {
    setLocale('en');
    const codes = trigger => errorsOf(graphWith(trigger)).map(issue => [issue.code, issue.path]);
    assert.deepEqual(codes({ ...VALID.webhook, webhook: { secret: 'bad name!', check: 'token' } }), [['trigger.secretName', 'triggers/0/webhook/secret']]);
    assert.deepEqual(codes({ ...VALID.webhook, webhook: { secret: 'S', check: 'hmac-sha256' } }), [['trigger.hmac-header', 'triggers/0/webhook/header']]);
    assert.deepEqual(codes({ ...VALID.webhook, webhook: { secret: 'S', check: 'hmac-sha256', header: 'X-Hub-Signature-256', prefix: 'sha256=' } }), []);
    assert.deepEqual(codes({ ...VALID.webhook, webhook: { secret: 'S', check: 'token', methods: ['POST', 'POST'] } }), [['trigger.methods-unique', 'triggers/0/webhook/methods']]);
    assert.deepEqual(codes({ ...VALID.folder, folder: { path: '  ' } }), [['trigger.field', 'triggers/0/folder/path']]);
    assert.deepEqual(codes({ ...VALID.run, run: { graph: 'news' } }), [['trigger.run.self', 'triggers/0/run/graph']]);
    assert.deepEqual(codes({ ...VALID.email, email: { ...VALID.email.email, port: 70000 } }), [['trigger.port', 'triggers/0/email/port']]);
    assert.deepEqual(codes({ ...VALID.email, email: { ...VALID.email.email, passwordSecret: 'a b' } }), [['trigger.secretName', 'triggers/0/email/passwordSecret']]);
    assert.deepEqual(codes({ ...VALID.git, git: { repository: '', branch: 'main' } }), [['trigger.field', 'triggers/0/git/repository']]);
    assert.deepEqual(codes({ ...VALID.telegram, telegram: { command: 'Bad-Command' } }), [['trigger.telegramCommand', 'triggers/0/telegram/command']]);
    assert.deepEqual(codes({ ...VALID.telegram, telegram: undefined }), []);
    assert.deepEqual(codes({ ...VALID.logon, catchUp: 'once' }), [['trigger.unknown-field', 'triggers/0/catchUp']]);
    assert.deepEqual(codes({ ...VALID.logon, overlap: 'later' }), [['trigger.value', 'triggers/0/overlap']]);
    assert.deepEqual(codes({ ...VALID.folder, folder: { path: 'in', extra: true } }), [['trigger.unknown-field', 'triggers/0/folder/extra']]);
    assert.deepEqual(codes(42), [['trigger.invalid', 'triggers/0']]);
});
