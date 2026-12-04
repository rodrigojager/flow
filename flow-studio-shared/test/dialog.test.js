'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runFlowStudioGraph, setLocale, validateFlowStudioGraph, validateDialogAnswer, dialogRecipe, dialogSurfaceProblems, choiceVariantProblems,
    authorFlowStudioGraph, createFlowStudioAuthorPrompt, BLOCK_HANDLERS
} = require('../lib');
const { TYPED_VALUE_MAX_LENGTH } = require('@jgenui/core');

setLocale('en');

/**
 * A publication review: text with required + regex, yes/no, single and multiple pickers, slider, date-time. It is
 * jgenui's Flow dialog fixture (packages/open/core/tests/fixtures/flow-dialog.json at commit 2a2dbfe).
 */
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

test('the jgenui Flow dialog fixture is valid as a recipe on the base catalog and as a Dialog node', () => {
    const dialog = reviewDialog();
    const recipe = dialogRecipe(dialog);
    assert.equal(recipe.catalog, 'jgenui-base@0.1.0');
    assert.equal(recipe.kind, 'dialog');
    assert.deepEqual(recipe.actions, [
        { id: 'approve', label: 'Approve', style: 'primary' }, { id: 'redo', label: 'Redo', skipValidation: true }, { id: 'discard', label: 'Discard', style: 'danger' }
    ], 'Flow keeps next and decision');
    assert.deepEqual(dialogSurfaceProblems(dialog), []);
    assert.deepEqual(validateFlowStudioGraph(graph()).errors, []);
});

test('the graph validator accepts the dialog and flags bad actions, timeouts and surfaces', () => {
    const bad = graph(reviewDialog({
        actions: [{ id: 'a', label: 'A', next: 'nowhere' }, { id: 'a', label: 'Again' }],
        onTimeout: 'missing', timeoutMs: 10,
        surface: {
            components: [{ id: 'root', component: 'Column', children: ['y'] }, { id: 'y', component: 'TextField', label: 'Y', value: { '@path': '/y' }, '@checks': [{ condition: { '@call': 'regex', args: { value: { '@path': '/y' }, pattern: '^([a-z]+)*$' } } }] }],
            dataModel: { y: '' }
        }
    }));
    const messages = validateFlowStudioGraph(bad).errors.map(issue => issue.message).join('\n');
    assert.match(messages, /nowhere/);
    assert.match(messages, /more than one action/);
    assert.match(messages, /"missing"/);
    assert.match(messages, /nested quantifiers/);
});

/** The fixture's surface with one change. */
function surfaceWith(change) {
    const dialog = reviewDialog();
    change(dialog.surface);
    return dialog;
}

test('dialogSurfaceProblems reports unknown components, protocol 0.9 bindings, undeclared keys and a ChoicePicker without variant', () => {
    const unknown = dialogSurfaceProblems(surfaceWith(surface => {
        surface.components.push({ id: 'clip', component: 'Video' });
        surface.components[0].children.push('clip');
    }));
    assert.equal(unknown.length, 1);
    assert.equal(unknown[0].path, 'surface.components.8.component');
    assert.match(unknown[0].message, /"Video" is not in the catalog jgenui-base@0\.1\.0/);

    const oldBinding = dialogSurfaceProblems(surfaceWith(surface => { surface.components[1].value = { path: '/slug' }; }));
    assert.deepEqual(oldBinding.map(problem => problem.path), ['surface.components.1.value']);

    const undeclared = dialogSurfaceProblems(surfaceWith(surface => { delete surface.dataModel.comment; }));
    assert.deepEqual(undeclared.map(problem => problem.path), ['surface.components.7.value']);
    assert.match(undeclared[0].message, /"\/comment" points to no path of the initial data model/);

    const noVariant = surfaceWith(surface => { delete surface.components[3].variant; });
    const problems = dialogSurfaceProblems(noVariant);
    assert.deepEqual(problems, choiceVariantProblems(noVariant.surface));
    assert.deepEqual(problems.map(problem => problem.path), ['surface.components.3.variant']);
    assert.equal(problems[0].message, 'The ChoicePicker "channel" has no "variant": set "mutuallyExclusive" for one option or "multipleSelection" for several.');

    for (const variant of ['mutuallyExclusive', 'multipleSelection']) {
        const dialog = surfaceWith(surface => { surface.components[3].variant = variant; });
        assert.deepEqual(dialogSurfaceProblems(dialog), [], variant);
        assert.deepEqual(validateFlowStudioGraph(graph(dialog)).errors, [], variant);
    }
});

test('the graph validator reports a ChoicePicker without variant as dialog.surface in English and pt-BR', () => {
    const g = graph(surfaceWith(surface => { delete surface.components[4].variant; }));
    try {
        const english = validateFlowStudioGraph(g).errors.filter(issue => issue.code === 'dialog.surface');
        assert.equal(english.length, 1);
        assert.match(english[0].path, /dialog\.surface\.components\.4\.variant$/);
        assert.match(english[0].message, /ChoicePicker "tags" has no "variant": set "mutuallyExclusive" for one option or "multipleSelection" for several/);
        setLocale('pt-BR');
        const portuguese = validateFlowStudioGraph(g).errors.filter(issue => issue.code === 'dialog.surface');
        assert.equal(portuguese.length, 1);
        assert.match(portuguese[0].message, /^Superfície do nó Dialog "review"/);
        assert.match(portuguese[0].message, /O ChoicePicker "tags" não tem "variant": defina "mutuallyExclusive" para uma opção ou "multipleSelection" para várias/);
    } finally {
        setLocale('en');
    }
});

test('the Dialog block authoring example is a valid Dialog node and the AI prompt states the variant rule', () => {
    const handler = BLOCK_HANDLERS.find(item => item.type === 'dialog');
    const example = handler.authoring.example;
    assert.ok(example.surface.components.some(component => component.component === 'ChoicePicker' && component.variant === 'mutuallyExclusive' && component.value['@path'] === '/channel'));
    assert.ok(Object.hasOwn(example.surface.dataModel, 'channel'));
    const g = {
        format: 'flow', id: 'example', name: 'Example', start: 'start',
        nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'ask' }, { id: 'ask', type: 'dialog', label: 'Ask', dialog: { ...example, actions: example.actions.map(({ decision, ...action }) => action) } }, { id: 'end', type: 'end', label: 'End' }],
        edges: [{ id: 'e1', from: 'ask', to: 'end' }]
    };
    assert.deepEqual(validateFlowStudioGraph(g).errors, []);
    const prompt = createFlowStudioAuthorPrompt({ instruction: 'Ask me to pick a channel' });
    assert.match(prompt, /every ChoicePicker declares "variant": "mutuallyExclusive" for one option or "multipleSelection" for several/);
    assert.match(prompt, /accepts a value typed by the person unless it sets "acceptTypedValue": false/);
});

test('authorFlowStudioGraph refuses a draft whose ChoicePicker has no variant', async () => {
    const draft = graph(surfaceWith(surface => { delete surface.components[3].variant; }));
    await assert.rejects(
        authorFlowStudioGraph({ instruction: 'Ask me to review the draft' }, async () => ({ graph: draft, summary: 'replayed' })),
        /surface\.components\.3\.variant[\s\S]*ChoicePicker "channel" has no "variant"/
    );
    const fixed = await authorFlowStudioGraph({ instruction: 'Ask me to review the draft' }, async () => ({ graph: graph(), summary: 'replayed' }));
    assert.equal(fixed.validation.valid, true);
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
    assert.equal(TYPED_VALUE_MAX_LENGTH, 200);
    const long = validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, tags: ['x'.repeat(TYPED_VALUE_MAX_LENGTH + 1)] } });
    assert.deepEqual(long.errors.map(error => `${error.field}:${error.code}`), ['tags:typedTooLong']);
    assert.equal(long.errors[0].message, '"Tags" has a typed value longer than 200 characters.');
    assert.equal(validateDialogAnswer(dialog, { action: 'approve', data: { ...VALID, tags: ['x'.repeat(TYPED_VALUE_MAX_LENGTH)] } }).valid, true);

    const closed = reviewDialog();
    closed.surface.components.find(component => component.id === 'channel').acceptTypedValue = false;
    const refused = validateDialogAnswer(closed, { action: 'approve', data: { ...VALID, channel: ['podcast'] } });
    assert.deepEqual(refused.errors.map(error => `${error.field}:${error.code}`), ['channel:option']);
    assert.equal(refused.errors[0].message, '"Channel" has an option that does not exist: podcast.');
    assert.equal(refused.errors[0].component, 'channel');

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

test('every 2.1 error code keeps its dialog.check message, in English and pt-BR; an author message is kept', () => {
    const dialog = reviewDialog();
    dialog.surface.components.find(component => component.id === 'tags').acceptTypedValue = false;
    const data = { ...VALID, slug: 'Bad Slug', notify: 'yes', channel: ['blog', 'blog'], tags: ['zz'], priority: 9, publishAt: 'tomorrow', comment: 3, extra: 1 };
    const codes = answer => validateDialogAnswer(dialog, answer).errors.map(error => [error.field, error.code, error.message]);
    const english = codes({ action: 'approve', data });
    const expectedEnglish = [
        ['extra', 'unknown', 'The dialog has no field "extra".'],
        ['slug', 'regex', 'Use lowercase letters, digits and dashes.'],
        ['notify', 'boolean', '"Notify subscribers" expects yes or no.'],
        ['channel', 'duplicate', '"Channel" repeats an option.'],
        ['tags', 'option', '"Tags" has an option that does not exist: zz.'],
        ['priority', 'number', '"Priority" expects a number from 1 to 5.'],
        ['publishAt', 'datetime', '"Publish at" expects a date and time (ISO 8601).'],
        ['comment', 'text', '"Comment" expects text.']
    ];
    for (const row of expectedEnglish) assert.ok(english.some(item => JSON.stringify(item) === JSON.stringify(row)), `${JSON.stringify(row)} in ${JSON.stringify(english)}`);
    const more = codes({ action: 'approve', data: { ...VALID, channel: ['blog', 'newsletter'], tags: ['x'.repeat(201)], priority: 4.5 } });
    assert.deepEqual(more.map(([field, code]) => `${field}:${code}`).sort(), ['channel:single', 'priority:step', 'tags:option']);
    const typedOn = reviewDialog();
    const lists = validateDialogAnswer(typedOn, { action: 'approve', data: { ...VALID, channel: 'blog', tags: ['   '] } }).errors.map(error => `${error.field}:${error.code}:${error.message}`);
    assert.ok(lists.includes('channel:list:"Channel" expects a list of options.'), lists.join('\n'));
    assert.ok(lists.includes('tags:typedEmpty:"Tags" has a typed value that is empty.'), lists.join('\n'));
    const authorless = reviewDialog();
    delete authorless.surface.components[1]['@checks'][0].message;
    delete authorless.surface.components[1]['@checks'][1].message;
    assert.deepEqual(validateDialogAnswer(authorless, { action: 'approve', data: { ...VALID, slug: '' } }).errors.map(error => error.message), ['"Slug for {{draft.name}}" is required.']);
    assert.deepEqual(validateDialogAnswer(authorless, { action: 'approve', data: { ...VALID, slug: 'Bad Slug' } }).errors.map(error => error.message), ['"Slug for {{draft.name}}" is not valid.']);
    assert.equal(validateDialogAnswer(dialog, { action: 'approve', data: 5 }).errors[0].message, 'The answer data must be an object.');
    assert.equal(validateDialogAnswer(dialog, { action: 'nope', data: VALID }).errors[0].message, 'The dialog has no action "nope".');

    setLocale('pt-BR');
    try {
        const portuguese = codes({ action: 'approve', data });
        const expectedPortuguese = [
            ['extra', 'unknown', 'O diálogo não tem o campo "extra".'],
            ['slug', 'regex', 'Use lowercase letters, digits and dashes.'],
            ['notify', 'boolean', '"Notify subscribers" espera sim ou não.'],
            ['channel', 'duplicate', '"Channel" repete uma opção.'],
            ['tags', 'option', '"Tags" tem uma opção que não existe: zz.'],
            ['priority', 'number', '"Priority" espera um número de 1 a 5.'],
            ['publishAt', 'datetime', '"Publish at" espera uma data e hora (ISO 8601).'],
            ['comment', 'text', '"Comment" espera um texto.']
        ];
        for (const row of expectedPortuguese) assert.ok(portuguese.some(item => JSON.stringify(item) === JSON.stringify(row)), `${JSON.stringify(row)} in ${JSON.stringify(portuguese)}`);
        const ptMore = validateDialogAnswer(typedOn, { action: 'approve', data: { ...VALID, slug: '', channel: ['blog', 'newsletter'], tags: ['x'.repeat(201)], priority: 4.5 } }).errors.map(error => error.message);
        assert.ok(ptMore.includes('"Channel" aceita só uma opção.'), ptMore.join('\n'));
        assert.ok(ptMore.includes('"Tags" tem um valor digitado com mais de 200 caracteres.'), ptMore.join('\n'));
        assert.ok(ptMore.includes('"Priority" não está em um passo do controle deslizante.'), ptMore.join('\n'));
        assert.ok(ptMore.includes('Slug is required.'), 'an author message is kept as written');
        assert.deepEqual(validateDialogAnswer(authorless, { action: 'approve', data: { ...VALID, slug: '' } }).errors.map(error => error.message), ['"Slug for {{draft.name}}" é obrigatório.']);
        assert.deepEqual(validateDialogAnswer(authorless, { action: 'approve', data: { ...VALID, slug: 'Bad Slug' } }).errors.map(error => error.message), ['"Slug for {{draft.name}}" não é válido.']);
        assert.equal(validateDialogAnswer(typedOn, { action: 'approve', data: { ...VALID, channel: 'blog' } }).errors[0].message, '"Channel" espera uma lista de opções.');
        assert.equal(validateDialogAnswer(typedOn, { action: 'approve', data: { ...VALID, channel: ['   '] } }).errors[0].message, '"Channel" tem um valor digitado vazio.');
        assert.equal(validateDialogAnswer(dialog, { action: 'approve', data: 5 }).errors[0].message, 'Os dados da resposta devem ser um objeto.');
        assert.equal(validateDialogAnswer(dialog, { action: 'nope', data: VALID }).errors[0].message, 'O diálogo não tem a ação "nope".');
    } finally {
        setLocale('en');
    }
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
