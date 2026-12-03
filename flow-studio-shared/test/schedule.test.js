'use strict';

process.env.FLOW_LOCALE = 'en';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    FLOW_STUDIO_SCHEMA_VERSION,
    compileSchedule,
    nextRuns,
    runsBetween,
    triggerRunBudget,
    validateFlowStudioGraph,
    validateTrigger
} = require('../lib');

function trigger(schedule, extra = {}) {
    return { id: 'news', kind: 'schedule', enabled: true, schedule, overlap: 'skip', catchUp: 'once', mode: 'real', ...extra };
}

const NEWS = trigger({ every: '30m', window: { from: '06:00', to: '23:00' }, tz: 'America/Sao_Paulo' });

function issuesOf(candidate, graph) {
    const issues = [];
    validateTrigger(candidate, (kind, code, message, path) => issues.push({ kind, code, message, path }), graph);
    return issues;
}

test('compileSchedule builds the cron shown to the user from every, window and days', () => {
    assert.equal(compileSchedule(NEWS), '*/30 6-22 * * *');
    assert.equal(compileSchedule(trigger({ every: '1m', tz: 'UTC' })), '* * * * *');
    assert.equal(compileSchedule(trigger({ every: '1h', tz: 'UTC' })), '0 * * * *');
    assert.equal(compileSchedule(trigger({ every: '2h', window: { from: '08:00', to: '18:00' }, days: [5, 1, 2, 3, 4], tz: 'UTC' })), '0 8-17/2 * * 1,2,3,4,5');
    assert.equal(compileSchedule(trigger({ every: '1d', window: { from: '07:30', to: '08:00' }, tz: 'UTC' })), '30 7 * * *');
    assert.equal(compileSchedule(trigger({ every: '1d', window: { from: '09:00', to: '10:00' }, days: [1], tz: 'UTC' })), '0 9 * * 1', 'weekly');
    assert.equal(compileSchedule(trigger({ cron: '0  9 1 * *', every: '30m', tz: 'UTC' })), '0 9 1 * *', 'cron wins (monthly)');
    assert.throws(() => compileSchedule(trigger({ tz: 'UTC' })), /needs "every" or "cron"/);
    assert.throws(() => compileSchedule(trigger({ every: '90m', tz: 'UTC' })), /invalid "every"/);
});

test('nextRuns: every 30 minutes from 06:00 to 23:00 in America/Sao_Paulo', () => {
    // 22:40 local on December 1st (UTC-3, no daylight saving time).
    const from = new Date('2026-12-02T01:40:00.000Z');
    const next = nextRuns(NEWS, from, 4).map(date => date.toISOString());
    assert.deepEqual(next, ['2026-12-02T09:00:00.000Z', '2026-12-02T09:30:00.000Z', '2026-12-02T10:00:00.000Z', '2026-12-02T10:30:00.000Z']);
    const day = runsBetween(NEWS, new Date('2026-12-02T03:00:00.000Z'), new Date('2026-12-03T03:00:00.000Z'));
    assert.equal(day.length, 34, '06:00 to 22:30 local, every 30 minutes');
    assert.equal(day[day.length - 1].toISOString(), '2026-12-03T01:30:00.000Z', 'the window end is exclusive: last run 22:30 local');
    assert.ok(runsBetween(NEWS, new Date('2026-12-02T09:00:00.000Z'), new Date('2026-12-02T09:00:00.000Z')).length === 0, 'start is exclusive');
    assert.deepEqual(runsBetween(NEWS, new Date('2026-12-02T08:59:00.000Z'), new Date('2026-12-02T09:00:00.000Z')).map(date => date.toISOString()), ['2026-12-02T09:00:00.000Z'], 'end is inclusive');
});

test('nextRuns applies a window bound with minutes exactly and keeps days and time zones', () => {
    const narrow = trigger({ every: '30m', window: { from: '06:15', to: '07:00' }, tz: 'America/Sao_Paulo' });
    assert.deepEqual(nextRuns(narrow, new Date('2026-12-02T08:00:00.000Z'), 2).map(date => date.toISOString()), ['2026-12-02T09:30:00.000Z', '2026-12-03T09:30:00.000Z']);
    const weekdays = trigger({ every: '1d', window: { from: '09:00', to: '10:00' }, days: [1, 2, 3, 4, 5], tz: 'Europe/Lisbon' });
    // 2026-12-05 is a Saturday: the next run is Monday 2026-12-07 09:00 Lisbon (UTC+0 in winter).
    assert.deepEqual(nextRuns(weekdays, new Date('2026-12-04T12:00:00.000Z'), 1).map(date => date.toISOString()), ['2026-12-07T09:00:00.000Z']);
    assert.deepEqual(nextRuns(trigger({ every: 'bad', tz: 'UTC' }), new Date(), 3), [], 'an invalid schedule has no next runs');
});

test('validateTrigger reports every rule with trigger-relative paths', () => {
    assert.deepEqual(issuesOf(NEWS), []);
    const wrong = issuesOf(trigger({ every: '90m', window: { from: '10:00', to: '09:00' }, tz: 'Mars/Base' }));
    assert.deepEqual(wrong.map(issue => [issue.code, issue.path]).sort(), [['trigger.every', 'schedule/every'], ['trigger.tz', 'schedule/tz'], ['trigger.window', 'schedule/window']]);
    assert.deepEqual(issuesOf(trigger({ cron: '61 * * * *', tz: 'UTC' })).map(issue => issue.code), ['trigger.cron']);
    assert.deepEqual(issuesOf(trigger({ tz: 'UTC' })).map(issue => issue.code), ['trigger.schedule']);
    assert.deepEqual(issuesOf(trigger({ every: '1h', window: { from: '7:00', to: '09:00' }, tz: 'UTC' })).map(issue => issue.code), ['trigger.window.time']);
    assert.deepEqual(issuesOf(trigger({ cron: '0 9 * * *', every: '1h', tz: 'UTC' })).map(issue => [issue.kind, issue.code]), [['warning', 'trigger.cron-and-every']]);
    assert.deepEqual(issuesOf(trigger({ cron: '0 0 31 2 *', tz: 'UTC' })).map(issue => [issue.kind, issue.code]), [['warning', 'trigger.never']]);
});

function graph(extra = {}) {
    return {
        version: FLOW_STUDIO_SCHEMA_VERSION,
        id: 'news',
        name: 'News',
        start: 'entry',
        nodes: [
            { id: 'entry', type: 'input', label: 'Entry', next: 'end', ...(extra.entry || {}) },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 50, maxDurationMs: 60_000 },
        ...extra.graph
    };
}

test('the graph validator checks triggers: preset when needed, budget within the graph budget, unique ids', () => {
    const schema = { type: 'object', required: ['topic'], properties: { topic: { type: 'string' } } };
    const needsPreset = graph({ entry: { input: { schema } }, graph: { triggers: [NEWS] } });
    const validation = validateFlowStudioGraph(needsPreset);
    assert.equal(validation.valid, false);
    assert.deepEqual(validation.errors.filter(issue => issue.code.startsWith('trigger.')).map(issue => [issue.code, issue.path]), [['trigger.preset', 'triggers/0/inputPreset']]);
    assert.equal(validateFlowStudioGraph(graph({ entry: { input: { schema } }, graph: { triggers: [{ ...NEWS, inputPreset: 'daily' }] } })).valid, true);

    const overBudget = validateFlowStudioGraph(graph({ graph: { triggers: [{ ...NEWS, budget: { maxSteps: 500 } }, { ...NEWS }] } }));
    assert.deepEqual(overBudget.errors.filter(issue => issue.code.startsWith('trigger.')).map(issue => [issue.code, issue.path]), [['trigger.budget', 'triggers/0/budget/maxSteps'], ['trigger.duplicate', 'triggers/1/id']]);

    const badZone = validateFlowStudioGraph(graph({ graph: { triggers: [{ ...NEWS, schedule: { ...NEWS.schedule, tz: 'Nowhere/City' } }] } }));
    assert.ok(badZone.errors.some(issue => issue.code === 'trigger.tz' && issue.path === 'triggers/0/schedule/tz'));
});

test('triggerRunBudget never exceeds the graph budget', () => {
    assert.deepEqual(triggerRunBudget({ maxSteps: 50, maxCostUsd: 1 }, { maxSteps: 10, maxCostUsd: 5, maxDurationMs: 1000 }), { maxSteps: 10, maxCostUsd: 1, maxDurationMs: 1000 });
    assert.deepEqual(triggerRunBudget({ maxSteps: 50 }, undefined), { maxSteps: 50 });
    assert.equal(triggerRunBudget(undefined, undefined), undefined);
});
