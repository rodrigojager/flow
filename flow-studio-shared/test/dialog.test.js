'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runFlowStudioGraph, setLocale, validateFlowStudioGraph, validateDialogAnswer, deriveChecks, lintSurface, toQuestions,
    applyQuestionAnswer, initialDialogData, DIALOG_TYPED_VALUE_MAX_LENGTH
} = require('../lib');

setLocale('en');

/** A publication review: text with required + regex, yes/no, single and multiple pickers, slider, date-time. */
function reviewDialog(extra = {}) {
    return {
        title: 'Publish {{draft.name}}?',
        message: 'Draft by {{draft.author}}',
        show: [{ kind: 'markdown', from: 'draft.body', title: 'Draft' }, { kind: 'table', from: 'draft.rows' }],
        surface: {
            components: [
                { id: 'root', component: 'Column', children: ['slug', 'notify', 'channel', 'tags', 'priority', 'publishAt', 'comment'] },
                {
                    id: 'slug', component: 'TextField', label: 'Slug for {{draft.name}}', value: { '@path': '/slug' },
                    '@checks': [
                        { condition: { '@call': 'required', args: { value: { '@path': '/slug' } } }, message: 'Slug is required.' },
                        { condition: { '@call': 'regex', args: { value: { '@path': '/slug' }, pattern: '^[a-z0-9][a-z0-9-]*$' } }, message: 'Use lowercase letters, digits and dashes.' }
                    ]
                },
                { id: 'notify', component: 'CheckBox', label: 'Notify subscribers', value: { '@path': '/notify' } },
                {
                    id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
                    options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }],
                    '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/channel' } } }, message: 'Pick a channel.' }]
                },
                {
                    id: 'tags', component: 'ChoicePicker', label: 'Tags', variant: 'multipleSelection', value: { '@path': '/tags' },
                    options: [{ label: 'AI', value: 'ai' }, { label: 'Tools', value: 'tools' }, { label: 'News', value: 'news' }],
                    '@checks': [{ condition: { '@call': 'maxItems', args: { value: { '@path': '/tags' }, max: 2 } }, message: 'Pick at most two tags.' }]
                },
                { id: 'priority', component: 'Slider', label: 'Priority', min: 1, max: 5, steps: 4, value: { '@path': '/priority' } },
                { id: 'publishAt', component: 'DateTimeInput', label: 'Publish at', value: { '@path': '/publishAt' } },
                { id: 'comment', component: 'TextField', variant: 'longText', label: 'Comment', value: { '@path': '/comment' } }
            ],
            dataModel: { slug: '', notify: false, channel: [], tags: [], priority: 3, publishAt: '', comment: '' }
        },
        actions: [
            { id: 'approve', label: 'Approve', style: 'primary', next: 'publish' },
            { id: 'redo', label: 'Redo', skipValidation: true, next: 'rewrite' },
            { id: 'discard', label: 'Discard', style: 'danger', decision: 'fail' }
        ],
        channels: ['studio', 'cli'],
        outputPath: 'review.answer',
        ...extra
    };
}

function graph(dialog = reviewDialog()) {
    return {
        format: 'flow',
        id: 'dialog-test',
        name: 'Dialog test',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'review' },
            { id: 'review', type: 'dialog', label: 'Review', dialog },
            { id: 'publish', type: 'end', label: 'Published' },
            { id: 'rewrite', type: 'end', label: 'Rewrite' }
        ],
        edges: [{ id: 'e1', from: 'review', to: 'publish' }]
    };
}

const INPUT = { draft: { name: 'Weekly', author: 'Ana', body: '# Hello', rows: [{ a: 1 }] } };
const VALID = { slug: 'weekly-48', notify: true, channel: ['blog'], tags: ['ai'], priority: 4, publishAt: '2026-12-03T10:00:00.000Z', comment: '' };
const answer = (action, data, extra = {}) => ({ action, data, by: 'local user', at: new Date().toISOString(), channel: 'studio', ...extra });

const quietService = { dialog: { async opened() {}, async closed() {} } };

async function openDialog(dialog, services = quietService) {
    const g = graph(dialog);
    const waiting = await runFlowStudioGraph({ graph: g, input: INPUT, runId: 'run-dialog', simulationMode: true, services });
    assert.equal(waiting.status, 'waiting', waiting.error);
    const checkpoint = waiting.checkpoints.find(item => item.id === waiting.waiting.checkpointId);
    return { g, waiting, checkpoint };
}

test('the graph validator accepts the dialog and flags bad actions, timeouts and surfaces', () => {
    assert.deepEqual(validateFlowStudioGraph(graph()).errors, []);
    const bad = graph(reviewDialog({
        actions: [{ id: 'a', label: 'A', next: 'nowhere' }, { id: 'a', label: 'Again' }],
        onTimeout: 'missing', timeoutMs: 10,
        surface: { components: [{ id: 'x', component: 'Video' }, { id: 'y', component: 'TextField', value: { '@path': '/y' }, '@checks': [{ condition: { '@call': 'regex', args: { value: { '@path': '/y' }, pattern: '^([a-z]+)*$' } } }] }] }
    }));
    const messages = validateFlowStudioGraph(bad).errors.map(issue => issue.message).join('\n');
    assert.match(messages, /nowhere/);
    assert.match(messages, /more than one action/);
    assert.match(messages, /"missing"/);
    assert.match(messages, /Video/);
    assert.match(messages, /nested quantifiers/);
});

test('validateDialogAnswer rejects missing required fields and bad values with field errors; a valid answer passes', () => {
    const dialog = reviewDialog();
    const missing = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, slug: '', channel: [] } });
    assert.equal(missing.valid, false);
    assert.deepEqual(missing.errors.map(error => [error.field, error.message]), [['slug', 'Slug is required.'], ['channel', 'Pick a channel.']]);

    const bad = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, slug: 'Bad Slug', channel: ['blog', 'newsletter'], tags: ['ai', 'tools', 'news'], priority: 4.5, publishAt: 'tomorrow', extra: 1 } });
    assert.deepEqual(bad.errors.map(error => `${error.field}:${error.code}`).sort(), [
        'channel:single', 'extra:unknown', 'priority:step', 'publishAt:datetime', 'slug:regex', 'tags:maxItems'
    ]);
    assert.deepEqual(validateDialogAnswer(dialog, { action: 'approve', data: VALID }).errors, []);
    assert.equal(validateDialogAnswer(dialog, { action: 'redo', data: { comment: 'again' } }).valid, true, 'skipValidation');
    assert.equal(validateDialogAnswer(dialog, { action: 'nope', data: VALID }).errors[0].code, 'action');
});

test('a choice field accepts a typed value unless acceptTypedValue is false; blank and too long are refused; listed values are unchanged', () => {
    const dialog = reviewDialog();
    const accepted = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, channel: ['podcast'], tags: ['ai', 'Local events'] } });
    assert.deepEqual(accepted.errors, []);
    assert.deepEqual(accepted.typed, { channel: ['podcast'], tags: ['Local events'] });
    assert.equal(validateDialogAnswer(dialog, { action: 'approve', data: VALID }).typed, undefined, 'listed values are not typed');

    const blank = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, channel: ['   '] } });
    assert.deepEqual(blank.errors.map(error => `${error.field}:${error.code}`), ['channel:typedEmpty']);
    assert.equal(blank.typed, undefined);
    const long = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, tags: ['x'.repeat(DIALOG_TYPED_VALUE_MAX_LENGTH + 1)] } });
    assert.deepEqual(long.errors.map(error => `${error.field}:${error.code}`), ['tags:typedTooLong']);
    assert.match(long.errors[0].message, /200/);
    assert.equal(validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, tags: ['x'.repeat(DIALOG_TYPED_VALUE_MAX_LENGTH)] } }).valid, true);

    const closed = reviewDialog();
    closed.surface.components.find(component => component.id === 'channel').acceptTypedValue = false;
    const refused = validateDialogAnswer(closed, { action: 'approve', data: { ...VALID, channel: ['podcast'] } });
    assert.deepEqual(refused.errors.map(error => `${error.field}:${error.code}`), ['channel:option']);
    assert.match(refused.errors[0].message, /podcast/);
    assert.equal(deriveChecks(closed.surface).find(field => field.key === 'channel').acceptTypedValue, false);
    assert.equal(deriveChecks(dialog.surface).find(field => field.key === 'channel').acceptTypedValue, true, 'absent means on');

    const tooMany = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, tags: ['ai', 'tools', 'mine'] } });
    assert.deepEqual(tooMany.errors.map(error => `${error.field}:${error.code}`), ['tags:maxItems'], 'item counts apply to the whole selection');
    const two = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, channel: ['blog', 'podcast'] } });
    assert.deepEqual(two.errors.map(error => `${error.field}:${error.code}`), ['channel:single']);
});

test('the recorded answer marks typed values derived by the server and ignores a client "typed"', async () => {
    const { g, waiting, checkpoint } = await openDialog(reviewDialog());
    const typedAnswer = answer('approve', { ...VALID, tags: ['ai', 'Local events'] }, { typed: { slug: ['forged'] } });
    const done = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, services: quietService, resume: { checkpoint, answer: typedAnswer } });
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(done.finalContext.review.answer.typed, { tags: ['Local events'] });
    assert.deepEqual(done.finalContext.review.answer.data.tags, ['ai', 'Local events']);
    const plain = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, services: quietService, resume: { checkpoint, answer: answer('approve', VALID, { typed: { tags: ['ai'] } }) } });
    assert.equal(Object.hasOwn(plain.finalContext.review.answer, 'typed'), false);
});

test('deriveChecks and toQuestions read the surface; answers fold into the data model', () => {
    const dialog = reviewDialog();
    assert.deepEqual(deriveChecks(dialog.surface).map(field => [field.key, field.type, field.required]), [
        ['slug', 'string', true], ['notify', 'boolean', false], ['channel', 'list', true], ['tags', 'list', false],
        ['priority', 'number', false], ['publishAt', 'datetime', false], ['comment', 'string', false]
    ]);
    const questions = toQuestions(dialog);
    assert.deepEqual(questions.map(question => question.kind), ['text', 'confirm', 'select', 'multiselect', 'slider', 'datetime', 'multiline']);
    assert.equal(questions[4].step, 1);
    assert.equal(questions[3].maxItems, 2);
    let data = initialDialogData(dialog);
    const values = { slug: 'weekly-48', notify: 'yes', channel: 'blog', tags: ['ai'], priority: '4', publishAt: '2026-12-03T10:00:00Z', comment: '' };
    for (const question of questions) data = applyQuestionAnswer(data, question, values[question.key]);
    assert.deepEqual(data, VALID);
    assert.deepEqual(lintSurface(dialog.surface), []);
});

test('the dialog pauses with the resolved dialog; a valid answer resumes, is stored at outputPath and as evidence, and routes by action', async () => {
    const opened = [];
    const closed = [];
    const services = { dialog: { async opened(request) { opened.push(request); }, async closed(runId, nodeId, value) { closed.push({ runId, nodeId, value }); } } };
    const { g, waiting, checkpoint } = await openDialog(reviewDialog(), services);
    assert.equal(waiting.waiting.kind, 'dialog');
    assert.equal(checkpoint.reason, 'dialog');
    const dialog = checkpoint.metadata.dialog;
    assert.equal(dialog.title, 'Publish Weekly?');
    assert.equal(dialog.surface.components[1].label, 'Slug for Weekly');
    assert.deepEqual(checkpoint.metadata.show.map(viewer => viewer.text ?? viewer.data), ['# Hello', [{ a: 1 }]]);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].resolved.title, 'Publish Weekly?');
    assert.ok(waiting.events.some(event => event.kind === 'dialog.opened'));

    const invalid = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, services, resume: { checkpoint, answer: answer('approve', { ...VALID, slug: '' }) } });
    assert.equal(invalid.status, 'waiting', 'an invalid answer leaves the dialog open');
    assert.deepEqual(invalid.waiting.detail.answerErrors.map(error => error.field), ['slug']);

    const done = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, services, resume: { checkpoint, answer: answer('approve', VALID) } });
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(done.finalContext.review.answer.data, VALID);
    assert.equal(done.finalContext.review.answer.action, 'approve');
    assert.equal(done.finalContext.review.answer.by, 'local user');
    assert.equal(done.finalContext.review.answer.channel, 'studio');
    assert.ok(done.visited.includes('publish'));
    assert.ok(done.artifacts.some(artifact => artifact.kind === 'evidence' && artifact.payload.action === 'approve'));
    const answered = done.events.find(event => event.kind === 'dialog.answered');
    assert.equal(answered.detail.channel, 'studio');
    assert.equal(closed.length, 1);

    const redo = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, resume: { checkpoint, answer: answer('redo', { comment: 'again' }) } });
    assert.equal(redo.status, 'completed', redo.error);
    assert.ok(redo.visited.includes('rewrite'), 'action.next routes');

    const discard = await runFlowStudioGraph({ graph: g, runId: waiting.runId, simulationMode: true, resume: { checkpoint, answer: answer('discard', VALID) } });
    assert.equal(discard.status, 'failed');
    assert.match(discard.error, /discard/);
});

test('a due dialog applies onTimeout as "timeout"; without onTimeout the run fails', async () => {
    const { g, checkpoint } = await openDialog(reviewDialog({ timeoutMs: 1, onTimeout: 'redo' }));
    await new Promise(resolve => setTimeout(resolve, 5));
    const timedOut = await runFlowStudioGraph({ graph: g, runId: 'run-dialog', simulationMode: true, resume: { checkpoint } });
    assert.equal(timedOut.status, 'completed', timedOut.error);
    assert.equal(timedOut.finalContext.review.answer.by, 'timeout');
    assert.equal(timedOut.finalContext.review.answer.channel, 'timeout');
    assert.equal(timedOut.finalContext.review.answer.action, 'redo');
    assert.ok(timedOut.events.some(event => event.kind === 'dialog.timeout'));

    const notDue = await openDialog(reviewDialog({ timeoutMs: 60_000, onTimeout: 'redo' }));
    const still = await runFlowStudioGraph({ graph: notDue.g, runId: 'run-dialog', simulationMode: true, resume: { checkpoint: notDue.checkpoint } });
    assert.equal(still.status, 'waiting');

    const noAction = await openDialog(reviewDialog({ timeoutMs: 1 }));
    await new Promise(resolve => setTimeout(resolve, 5));
    const failed = await runFlowStudioGraph({ graph: noAction.g, runId: 'run-dialog', simulationMode: true, resume: { checkpoint: noAction.checkpoint } });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /onTimeout/);
});

test('without a dialog service a simulation answers with the primary action and a real run fails', async () => {
    const simulated = await runFlowStudioGraph({ graph: graph(), input: INPUT, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    assert.equal(simulated.finalContext.review.answer.action, 'approve');
    assert.equal(simulated.finalContext.review.answer.by, 'simulation');
    assert.ok(simulated.visited.includes('publish'));
    const real = await runFlowStudioGraph({ graph: graph(), input: INPUT });
    assert.equal(real.status, 'failed');
    assert.match(real.error, /needs the host service "dialog"/);
});
