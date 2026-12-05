import { describe, expect, it } from 'vitest';
import type { FlowStudioTrigger, FlowStudioTriggerKind } from 'flow-studio-shared';
import { formFromTrigger, freshTriggerId, matchGraphPath, newTrigger, replaceTrigger, timeZoneGroups, TRIGGER_KINDS, triggerFromForm, type TriggerForm } from '../../src/screens/triggers/model';
import { RUN_ORIGINS } from '../../src/screens/runs/runs-api';

const shared = { enabled: true, overlap: 'queue' as const, mode: 'simulate' as const };

/** One trigger of each kind with its optional fields set, as the form writes them. */
const FULL: Record<FlowStudioTriggerKind, FlowStudioTrigger> = {
    schedule: {
        id: 'weekdays', kind: 'schedule', enabled: true,
        schedule: { every: '2h', window: { from: '06:00', to: '18:00' }, days: [1, 2, 3, 4, 5], tz: 'UTC' },
        overlap: 'queue', catchUp: 'ignore', mode: 'simulate', budget: { maxSteps: 10 }, notifyOn: ['failure'], inputPreset: 'morning'
    },
    webhook: { id: 'hook', kind: 'webhook', ...shared, webhook: { secret: 'GITHUB_SECRET', check: 'hmac-sha256', header: 'X-Hub-Signature-256', prefix: 'sha256=', encoding: 'base64', methods: ['POST', 'PUT'] } },
    folder: { id: 'inbox', kind: 'folder', ...shared, folder: { path: 'inbox', pattern: '*.pdf', includeExisting: true, moveWhenDone: true, recursive: true } },
    run: { id: 'after', kind: 'run', ...shared, run: { graph: 'other-flow', statuses: ['completed', 'failed'] } },
    email: { id: 'mail', kind: 'email', ...shared, email: { host: 'imap.example.com', port: 993, secure: true, user: 'me@example.com', passwordSecret: 'MAIL_PASSWORD', mailbox: 'Reports', from: 'boss', subject: 'weekly', markRead: false } },
    git: { id: 'repo', kind: 'git', ...shared, git: { repository: 'C:/code/site', branch: 'main' } },
    logon: { id: 'hello', kind: 'logon', ...shared, budget: { maxCostUsd: 0.5 } },
    telegram: { id: 'chat', kind: 'telegram', ...shared, telegram: { command: 'report' }, notifyOn: ['needs-you'] }
};

/** Each kind with only its required fields. */
const MINIMAL: Record<FlowStudioTriggerKind, FlowStudioTrigger> = {
    schedule: { id: 's', kind: 'schedule', enabled: false, schedule: { cron: '0 7 * * 1-5', tz: 'America/Sao_Paulo' }, overlap: 'skip', catchUp: 'once', mode: 'real' },
    webhook: { id: 'w', kind: 'webhook', ...shared, webhook: { secret: 'TOKEN', check: 'token' } },
    folder: { id: 'f', kind: 'folder', ...shared, folder: { path: 'C:/drop' } },
    run: { id: 'r', kind: 'run', ...shared, run: { graph: 'other' } },
    email: { id: 'e', kind: 'email', ...shared, email: { host: 'h', port: 143, secure: false, user: 'u', passwordSecret: 'P' } },
    git: { id: 'g', kind: 'git', ...shared, git: { repository: '.', branch: 'dev' } },
    logon: { id: 'l', kind: 'logon', ...shared },
    telegram: { id: 't', kind: 'telegram', ...shared }
};

/** A form of the kind with every field of the kind edited (the other kinds' parts keep their defaults). */
function editedForm(kind: FlowStudioTriggerKind): TriggerForm {
    const form = formFromTrigger(newTrigger(kind, `${kind}-1`));
    const edited: TriggerForm = { ...form, id: `${kind}-edited`, enabled: false, preset: 'p', overlap: 'cancel', mode: 'simulate', maxCostUsd: '1.5', maxSteps: '7', notifyOn: ['failure', 'needs-you'] };
    switch (kind) {
        case 'schedule': return { ...edited, schedule: { ...form.schedule, frequency: 'minutes', amount: '30', windowOn: true, from: '08:00', to: '20:00', days: ['1', '3'], tz: 'UTC', catchUp: 'ignore' } };
        case 'webhook': return { ...edited, webhook: { secret: 'S', check: 'hmac-sha256', header: 'X-Sig', prefix: 'sha256=', encoding: 'base64', methods: ['GET', 'POST'] } };
        case 'folder': return { ...edited, folder: { path: 'in', pattern: '*.csv', includeExisting: true, moveWhenDone: false, recursive: true } };
        case 'run': return { ...edited, run: { graph: 'other', statuses: ['failed', 'cancelled'] } };
        case 'email': return { ...edited, email: { host: 'imap.h', port: '995', secure: true, user: 'u', passwordSecret: 'PW', mailbox: 'INBOX', from: 'a', subject: 'b', markRead: false } };
        case 'git': return { ...edited, git: { repository: 'repo', branch: 'release' } };
        case 'logon': return edited;
        case 'telegram': return { ...edited, telegram: { command: 'go_now' } };
    }
}

describe('trigger form model', () => {
    it('lists every trigger kind once', () => {
        expect([...TRIGGER_KINDS].sort()).toEqual(['email', 'folder', 'git', 'logon', 'run', 'schedule', 'telegram', 'webhook']);
    });

    for (const kind of TRIGGER_KINDS) {
        it(`${kind}: trigger → form → trigger keeps every field`, () => {
            for (const trigger of [FULL[kind], MINIMAL[kind]]) {
                expect(triggerFromForm(formFromTrigger(trigger), trigger)).toEqual(trigger);
                // Without the saved trigger as base, the same trigger comes back too.
                expect(triggerFromForm(formFromTrigger(trigger))).toEqual(trigger);
            }
        });

        it(`${kind}: form → trigger → form keeps every field`, () => {
            const form = editedForm(kind);
            const trigger = triggerFromForm(form);
            expect(trigger.kind).toBe(kind);
            expect(formFromTrigger(trigger)).toEqual(form);
        });

        it(`${kind}: a new trigger has the kind's defaults and an id <kind>-<n>`, () => {
            const id = freshTriggerId([newTrigger(kind, `${kind}-1`), newTrigger(kind, `${kind}-2`)], kind);
            expect(id).toBe(`${kind}-3`);
            const trigger = newTrigger(kind, id);
            expect(trigger).toMatchObject({ id, kind, enabled: true, mode: 'real', overlap: kind === 'schedule' ? 'skip' : 'queue' });
            expect(triggerFromForm(formFromTrigger(trigger))).toEqual(trigger);
        });
    }

    it('omits empty optional strings and default lists', () => {
        const form = formFromTrigger(newTrigger('webhook', 'webhook-1'));
        const hook = triggerFromForm({ ...form, webhook: { ...form.webhook, secret: 'S', header: '  ', prefix: '', methods: ['POST'] } });
        expect(hook).toEqual({ id: 'webhook-1', kind: 'webhook', enabled: true, mode: 'real', overlap: 'queue', webhook: { secret: 'S', check: 'token' } });

        const mailForm = formFromTrigger(MINIMAL.email);
        expect(triggerFromForm({ ...mailForm, email: { ...mailForm.email, mailbox: ' ', from: '', subject: '' } })).toEqual(MINIMAL.email);

        const chat = formFromTrigger(newTrigger('telegram', 'telegram-1'));
        expect(triggerFromForm({ ...chat, telegram: { command: '' } })).not.toHaveProperty('telegram');
        expect(triggerFromForm({ ...chat, preset: '' })).not.toHaveProperty('inputPreset');
    });

    it('drops the fields of the other kinds and keeps shared fields the form does not edit', () => {
        const base = { ...MINIMAL.git, budget: { maxSteps: 3, maxDurationMs: 1000 } } as FlowStudioTrigger;
        const trigger = triggerFromForm({ ...formFromTrigger(base), maxSteps: '' }, base);
        expect(trigger).toEqual({ ...MINIMAL.git, budget: { maxDurationMs: 1000 } });
        expect(trigger).not.toHaveProperty('schedule');
        expect(trigger).not.toHaveProperty('catchUp');
    });

    it('replaces a trigger in place or appends a new one', () => {
        const list = [MINIMAL.git, MINIMAL.logon];
        expect(replaceTrigger(list, 'g', MINIMAL.run)).toEqual([MINIMAL.run, MINIMAL.logon]);
        expect(replaceTrigger(list, undefined, MINIMAL.run)).toEqual([...list, MINIMAL.run]);
    });

    it('resolves a deep link to a listed graph path, relative or absolute', () => {
        const listed = ['flow.graph.json', 'sub/flow.graph.json', 'other.graph.json'];
        expect(matchGraphPath(listed, 'other.graph.json')).toBe('other.graph.json');
        expect(matchGraphPath(listed, 'C:\\Work\\Space\\sub\\flow.graph.json')).toBe('sub/flow.graph.json');
        expect(matchGraphPath(listed, '/home/me/ws/flow.graph.json')).toBe('flow.graph.json');
        expect(matchGraphPath(listed, 'missing.graph.json')).toBeUndefined();
        expect(matchGraphPath(listed, undefined)).toBeUndefined();
    });

    it('offers every run origin in the Runs filter', () => {
        expect([...RUN_ORIGINS].sort()).toEqual(['api', 'email', 'failure', 'folder', 'git', 'logon', 'manual', 'run', 'schedule', 'telegram', 'webhook']);
    });
});

describe('time zone list of the schedule form', () => {
    it('puts UTC first, then the regions in order, each zone labelled by its place', () => {
        const groups = timeZoneGroups(['Europe/Lisbon', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires', 'America/Bahia'], 'America/Sao_Paulo');
        expect(groups.map(group => group.region)).toEqual(['', 'America', 'Europe']);
        expect(groups[0].zones).toEqual([{ value: 'UTC', label: 'UTC' }]);
        expect(groups[1].zones.map(zone => zone.label)).toEqual(['Argentina / Buenos Aires', 'Bahia', 'Sao Paulo']);
    });

    it('keeps the saved zone even when the browser does not list it', () => {
        const values = timeZoneGroups(['Europe/Lisbon'], 'Etc/GMT+3').flatMap(group => group.zones.map(zone => zone.value));
        expect(values).toContain('Etc/GMT+3');
        expect(values.filter(value => value === 'UTC')).toHaveLength(1);
    });
});
