import { Cron } from 'croner';
import { registerMessages, t } from './i18n';
import type { FlowStudioBlockIssueWriter, FlowStudioBudgetSpec, FlowStudioScheduleTrigger } from './types';

registerMessages('triggers', {
    en: {
        everyOrCron: 'The trigger "{id}" needs "every" or "cron".',
        everyInvalid: 'The trigger "{id}" has an invalid "every" value "{every}". Use minutes (1m to 59m), hours (1h to 23h) or days (1d to 31d), for example "30m".',
        everyDaysWithDays: 'The trigger "{id}" cannot combine "every" of more than one day with "days"; use "1d" or a cron expression.',
        cronInvalid: 'The trigger "{id}" has an invalid cron expression "{cron}": {detail}',
        cronAndEvery: 'The trigger "{id}" has both "cron" and "every"; "cron" is used and "every", "window" and "days" are ignored.',
        timeInvalid: 'The trigger "{id}" has an invalid time "{time}"; use HH:MM from 00:00 to 23:59.',
        windowOrder: 'The trigger "{id}" has a window that ends ({to}) before or when it starts ({from}).',
        timeZone: 'The trigger "{id}" uses an unknown time zone "{tz}".',
        duplicateId: 'Two triggers share the id "{id}".',
        presetRequired: 'The trigger "{id}" needs "inputPreset": the Entry has required fields without defaults ({fields}).',
        budgetExceeds: 'The budget of the trigger "{id}" exceeds the graph budget at "{field}".',
        noNextRun: 'The trigger "{id}" never runs: no time matches its schedule.'
    },
    'pt-BR': {
        everyOrCron: 'O gatilho "{id}" precisa de "every" ou "cron".',
        everyInvalid: 'O gatilho "{id}" tem um valor "every" inválido "{every}". Use minutos (1m a 59m), horas (1h a 23h) ou dias (1d a 31d), por exemplo "30m".',
        everyDaysWithDays: 'O gatilho "{id}" não pode combinar "every" de mais de um dia com "days"; use "1d" ou uma expressão cron.',
        cronInvalid: 'O gatilho "{id}" tem uma expressão cron inválida "{cron}": {detail}',
        cronAndEvery: 'O gatilho "{id}" tem "cron" e "every"; "cron" é usado e "every", "window" e "days" são ignorados.',
        timeInvalid: 'O gatilho "{id}" tem um horário inválido "{time}"; use HH:MM de 00:00 a 23:59.',
        windowOrder: 'O gatilho "{id}" tem uma janela que termina ({to}) antes ou quando começa ({from}).',
        timeZone: 'O gatilho "{id}" usa um fuso horário desconhecido "{tz}".',
        duplicateId: 'Dois gatilhos têm o mesmo id "{id}".',
        presetRequired: 'O gatilho "{id}" precisa de "inputPreset": a Entrada tem campos obrigatórios sem padrão ({fields}).',
        budgetExceeds: 'O orçamento do gatilho "{id}" excede o orçamento do grafo em "{field}".',
        noNextRun: 'O gatilho "{id}" nunca roda: nenhum horário corresponde ao agendamento.'
    }
});

/** Upper bound of candidate times examined per query, so that a window no cron time falls into cannot loop forever. */
const MAX_CANDIDATES = 20_000;
const EVERY_PATTERN = /^(\d+)\s*(m|h|d)$/i;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/;

interface ParsedTime { hour: number; minute: number }

function parseTime(value: string | undefined): ParsedTime | undefined {
    const match = value ? TIME_PATTERN.exec(value) : null;
    if (!match) return undefined;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour <= 23 && minute <= 59 ? { hour, minute } : undefined;
}

const minutesOf = (time: ParsedTime): number => time.hour * 60 + time.minute;

function parseEvery(every: string): { amount: number; unit: 'm' | 'h' | 'd' } | undefined {
    const match = EVERY_PATTERN.exec(every.trim());
    if (!match) return undefined;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase() as 'm' | 'h' | 'd';
    const limit = unit === 'm' ? 59 : unit === 'h' ? 23 : 31;
    return amount >= 1 && amount <= limit ? { amount, unit } : undefined;
}

export function isKnownTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

/**
 * The 5-field cron expression of a trigger, as shown to the user. An explicit `cron` wins; otherwise it is built from
 * `every`, `window` and `days`. The window end is exclusive ("06:00" to "23:00" every 30 minutes ends at 22:30); a
 * window bound with minutes is applied exactly by `nextRuns`. Throws when the schedule cannot be compiled.
 */
export function compileSchedule(trigger: Pick<FlowStudioScheduleTrigger, 'id' | 'schedule'>): string {
    const { schedule } = trigger;
    if (schedule.cron?.trim()) return schedule.cron.trim().split(/\s+/).join(' ');
    if (!schedule.every?.trim()) throw new Error(t('triggers.everyOrCron', { id: trigger.id }));
    const every = parseEvery(schedule.every);
    if (!every) throw new Error(t('triggers.everyInvalid', { id: trigger.id, every: schedule.every }));
    const from = schedule.window ? parseTime(schedule.window.from) : undefined;
    const to = schedule.window ? parseTime(schedule.window.to) : undefined;
    if (schedule.window && (!from || !to)) throw new Error(t('triggers.timeInvalid', { id: trigger.id, time: !from ? schedule.window.from : schedule.window.to }));
    if (from && to && minutesOf(to) <= minutesOf(from)) throw new Error(t('triggers.windowOrder', { id: trigger.id, from: schedule.window!.from, to: schedule.window!.to }));
    const days = schedule.days?.length ? [...new Set(schedule.days)].sort((a, b) => a - b).join(',') : '*';
    // Hours that contain at least one minute of the window [from, to).
    const lastHour = to ? (to.minute > 0 ? to.hour : to.hour - 1) : 23;
    const hours = from && to ? (from.hour === lastHour ? String(from.hour) : `${from.hour}-${lastHour}`) : '*';
    if (every.unit === 'm') return `${every.amount === 1 ? '*' : `*/${every.amount}`} ${hours} * * ${days}`;
    const minute = from ? from.minute : 0;
    if (every.unit === 'h') {
        const start = from ? from.hour : 0;
        const end = from && to ? lastHour : 23;
        const range = every.amount === 1 ? (from && to ? (start === end ? String(start) : `${start}-${end}`) : '*') : `${start}-${end}/${every.amount}`;
        return `${minute} ${range} * * ${days}`;
    }
    if (every.amount > 1 && days !== '*') throw new Error(t('triggers.everyDaysWithDays', { id: trigger.id }));
    return `${minute} ${from ? from.hour : 0} ${every.amount === 1 ? '*' : `*/${every.amount}`} * ${days}`;
}

/** Minutes since midnight of `date` in the time zone `tz`. */
function localMinutes(date: Date, tz: string): number {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    const read = (type: string): number => Number(parts.find(part => part.type === type)?.value || 0);
    return read('hour') * 60 + read('minute');
}

function insideWindow(trigger: FlowStudioScheduleTrigger, date: Date): boolean {
    const window = trigger.schedule.cron?.trim() ? undefined : trigger.schedule.window;
    if (!window) return true;
    const from = parseTime(window.from);
    const to = parseTime(window.to);
    if (!from || !to) return true;
    const local = localMinutes(date, trigger.schedule.tz);
    return local >= minutesOf(from) && local < minutesOf(to);
}

function cronOf(trigger: FlowStudioScheduleTrigger): Cron {
    return new Cron(compileSchedule(trigger), { timezone: trigger.schedule.tz, paused: true, mode: '5-part' });
}

/** Scheduled times strictly after `after` and at or before `until`, oldest first, at most `limit`. */
export function runsBetween(trigger: FlowStudioScheduleTrigger, after: Date, until: Date, limit = 1000): Date[] {
    const cron = cronOf(trigger);
    const found: Date[] = [];
    let cursor: Date | null = after;
    for (let examined = 0; examined < MAX_CANDIDATES && found.length < limit; examined++) {
        cursor = cron.nextRun(cursor);
        if (!cursor || cursor.getTime() > until.getTime()) break;
        if (insideWindow(trigger, cursor)) found.push(cursor);
    }
    return found;
}

/** The next `count` run times of a trigger strictly after `from`; empty when the schedule cannot be compiled. */
export function nextRuns(trigger: FlowStudioScheduleTrigger, from: Date, count: number): Date[] {
    let cron: Cron;
    try {
        cron = cronOf(trigger);
    } catch {
        return [];
    }
    const found: Date[] = [];
    let cursor: Date | null = from;
    for (let examined = 0; examined < MAX_CANDIDATES && found.length < count; examined++) {
        try {
            cursor = cron.nextRun(cursor);
        } catch {
            return found;
        }
        if (!cursor) break;
        if (insideWindow(trigger, cursor)) found.push(cursor);
    }
    return found;
}

/** The budget of a scheduled run: the trigger budget, never above the graph budget. */
export function triggerRunBudget(graphBudget: FlowStudioBudgetSpec | undefined, triggerBudget: FlowStudioBudgetSpec | undefined): FlowStudioBudgetSpec | undefined {
    if (!triggerBudget) return graphBudget;
    const merged: Record<string, unknown> = { ...(graphBudget || {}) };
    for (const [field, value] of Object.entries(triggerBudget)) {
        const limit = (graphBudget as Record<string, unknown> | undefined)?.[field];
        merged[field] = typeof value === 'number' && typeof limit === 'number' ? Math.min(value, limit) : value;
    }
    return merged as FlowStudioBudgetSpec;
}

/**
 * The schedule-only checks of a trigger: a compilable `every` or a parseable cron, `window.from < window.to`, a known
 * time zone, and a time that matches. Paths are relative to the trigger.
 */
export function validateScheduleFields(trigger: FlowStudioScheduleTrigger, issue: FlowStudioBlockIssueWriter): void {
    if (!trigger || typeof trigger !== 'object' || !trigger.schedule || typeof trigger.schedule !== 'object') return;
    const id = String(trigger.id);
    const { schedule } = trigger;
    if (typeof schedule.tz !== 'string' || !isKnownTimeZone(schedule.tz)) issue('error', 'trigger.tz', t('triggers.timeZone', { id, tz: String(schedule.tz) }), 'schedule/tz');
    if (schedule.cron?.trim() && schedule.every?.trim()) issue('warning', 'trigger.cron-and-every', t('triggers.cronAndEvery', { id }), 'schedule');
    const usesCron = Boolean(schedule.cron?.trim());
    let scheduleValid = true;
    const fail = (code: string, message: string, at: string): void => {
        scheduleValid = false;
        issue('error', code, message, at);
    };
    if (schedule.window && !usesCron) {
        const from = parseTime(schedule.window.from);
        const to = parseTime(schedule.window.to);
        if (!from) fail('trigger.window.time', t('triggers.timeInvalid', { id, time: String(schedule.window.from) }), 'schedule/window/from');
        if (!to) fail('trigger.window.time', t('triggers.timeInvalid', { id, time: String(schedule.window.to) }), 'schedule/window/to');
        if (from && to && minutesOf(to) <= minutesOf(from)) fail('trigger.window', t('triggers.windowOrder', { id, from: schedule.window.from, to: schedule.window.to }), 'schedule/window');
    }
    if (!usesCron && !schedule.every?.trim()) fail('trigger.schedule', t('triggers.everyOrCron', { id }), 'schedule');
    else if (!usesCron && !parseEvery(schedule.every!)) fail('trigger.every', t('triggers.everyInvalid', { id, every: String(schedule.every) }), 'schedule/every');
    let compiled = false;
    if (scheduleValid) {
        let expression = '';
        try {
            expression = compileSchedule(trigger);
            new Cron(expression, { paused: true, mode: '5-part' });
            compiled = true;
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            issue('error', usesCron ? 'trigger.cron' : 'trigger.schedule', expression ? t('triggers.cronInvalid', { id, cron: expression, detail }) : detail, usesCron ? 'schedule/cron' : 'schedule');
        }
    }
    if (compiled && isKnownTimeZone(schedule.tz) && !nextRuns(trigger, new Date(), 1).length) issue('warning', 'trigger.never', t('triggers.noNextRun', { id }), 'schedule');
}
