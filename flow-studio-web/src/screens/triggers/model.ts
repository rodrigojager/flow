/**
 * The Schedules screen's form model: the editable fields of one `FlowStudioTrigger` and the conversion both ways.
 * The form never computes times: the generated cron and the next runs come from `GET /api/schedule` after a save.
 */
import type { FlowStudioBudgetSpec, FlowStudioTrigger } from '@cybervinci/flow-shared';

/** One trigger as `GET /api/schedule` lists it (the CLI's `FlowTriggerListing`). */
export interface TriggerListing {
    workspace: string;
    /** Workspace-relative graph path with forward slashes. */
    graph: string;
    graphId: string;
    graphName: string;
    triggerId: string;
    enabled: boolean;
    cron: string | null;
    tz: string;
    overlap: FlowStudioTrigger['overlap'];
    catchUp: FlowStudioTrigger['catchUp'];
    mode: FlowStudioTrigger['mode'];
    nextRuns: string[];
    lastHandled: string | null;
    activeRunId: string | null;
    queued: string | null;
    invalid: string | null;
    history: ScheduleHistoryEntry[];
}

export interface ScheduleHistoryEntry {
    at: string;
    scheduledFor?: string;
    decision: 'ran' | 'caught-up' | 'run-now' | 'skipped' | 'queued' | 'missed' | 'cancelled-previous' | 'failed' | 'invalid';
    runId?: string;
    runStatus?: 'running' | 'completed' | 'failed' | 'cancelled' | 'waiting';
    waited?: boolean;
    missed?: number;
    reason?: string;
}

export interface DaemonStatus {
    running: boolean;
    paused: boolean;
    pid?: number;
    startedAt?: string;
    lastTickAt?: string | null;
}

/** The payload of `GET /api/schedule`. */
export interface ScheduleOverview {
    ok: boolean;
    daemon: DaemonStatus;
    registered: boolean;
    triggers: TriggerListing[];
    /** Whether the daemon's Run value exists (`flow daemon status`). */
    autostart?: boolean;
    /** The last lines of the daemon log. */
    log?: string[];
}

export const FREQUENCIES = ['minutes', 'hours', 'days', 'cron'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const OVERLAPS = ['skip', 'queue', 'cancel'] as const;
export const CATCH_UPS = ['once', 'ignore'] as const;
export const MODES = ['real', 'simulate'] as const;
export const NOTIFY_ON = ['failure', 'needs-you'] as const;
export type NotifyOn = (typeof NOTIFY_ON)[number];
/** 0 = Sunday .. 6, as in `schedule.days`. */
export const DAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;

export interface ScheduleForm {
    id: string;
    enabled: boolean;
    frequency: Frequency;
    /** The number of `every` ("30" of "30m"). */
    amount: string;
    cron: string;
    windowOn: boolean;
    from: string;
    to: string;
    days: string[];
    tz: string;
    /** Empty = no preset. */
    preset: string;
    overlap: FlowStudioTrigger['overlap'];
    catchUp: FlowStudioTrigger['catchUp'];
    mode: FlowStudioTrigger['mode'];
    maxCostUsd: string;
    maxSteps: string;
    notifyOn: NotifyOn[];
}

const UNIT: Record<Exclude<Frequency, 'cron'>, string> = { minutes: 'm', hours: 'h', days: 'd' };
const EVERY = /^(\d+)\s*(m|h|d)$/i;

/** The time zone of this computer, the default of a new schedule. */
export function localTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** IANA time zones the browser knows, for the time zone suggestions. */
export function timeZones(): string[] {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    try {
        return supported ? supported('timeZone') : ['UTC'];
    } catch {
        return ['UTC'];
    }
}

/** A trigger id not used yet in the graph: `schedule-1`, `schedule-2`, ... */
export function freshTriggerId(existing: readonly FlowStudioTrigger[]): string {
    const ids = new Set(existing.map(trigger => trigger.id));
    let index = 1;
    while (ids.has(`schedule-${index}`)) index += 1;
    return `schedule-${index}`;
}

/** The defaults of a new schedule: every hour in the local time zone, skipping overlaps, catching up once. */
export function newTrigger(id: string): FlowStudioTrigger {
    return { id, kind: 'schedule', enabled: true, schedule: { every: '1h', tz: localTimeZone() }, overlap: 'skip', catchUp: 'once', mode: 'real' };
}

export function formFromTrigger(trigger: FlowStudioTrigger): ScheduleForm {
    const { schedule } = trigger;
    const every = schedule.every ? EVERY.exec(schedule.every.trim()) : null;
    const unit = every?.[2].toLowerCase();
    const frequency: Frequency = schedule.cron?.trim() || !every ? 'cron' : unit === 'm' ? 'minutes' : unit === 'h' ? 'hours' : 'days';
    return {
        id: trigger.id,
        enabled: trigger.enabled !== false,
        frequency,
        amount: every ? every[1] : '1',
        cron: schedule.cron ?? '',
        windowOn: Boolean(schedule.window),
        from: schedule.window?.from ?? '06:00',
        to: schedule.window?.to ?? '23:00',
        days: (schedule.days ?? []).map(String),
        tz: schedule.tz || localTimeZone(),
        preset: trigger.inputPreset ?? '',
        overlap: trigger.overlap || 'skip',
        catchUp: trigger.catchUp || 'once',
        mode: trigger.mode || 'real',
        maxCostUsd: trigger.budget?.maxCostUsd === undefined ? '' : String(trigger.budget.maxCostUsd),
        maxSteps: trigger.budget?.maxSteps === undefined ? '' : String(trigger.budget.maxSteps),
        notifyOn: [...(trigger.notifyOn ?? [])]
    };
}

const numberOrUndefined = (text: string): number | undefined => {
    const value = Number(text.trim());
    return text.trim() === '' || !Number.isFinite(value) ? undefined : value;
};

/**
 * The trigger the form describes, on top of `base` (the saved trigger), so fields the form does not edit survive.
 * Values are passed as typed; the server's validator reports what is wrong.
 */
export function triggerFromForm(form: ScheduleForm, base?: FlowStudioTrigger): FlowStudioTrigger {
    const schedule: FlowStudioTrigger['schedule'] = form.frequency === 'cron'
        ? { cron: form.cron.trim(), tz: form.tz.trim() }
        : {
            every: `${form.amount.trim()}${UNIT[form.frequency]}`,
            ...(form.windowOn ? { window: { from: form.from, to: form.to } } : {}),
            ...(form.days.length ? { days: [...form.days].map(Number).sort((a, b) => a - b) } : {}),
            tz: form.tz.trim()
        };
    const budget: FlowStudioBudgetSpec = { ...(base?.budget ?? {}) };
    delete budget.maxCostUsd;
    delete budget.maxSteps;
    const cost = numberOrUndefined(form.maxCostUsd);
    const steps = numberOrUndefined(form.maxSteps);
    if (cost !== undefined) budget.maxCostUsd = cost;
    if (steps !== undefined) budget.maxSteps = steps;
    const { budget: _budget, inputPreset: _preset, notifyOn: _notify, ...rest } = base ?? newTrigger(form.id);
    return {
        ...rest,
        id: form.id.trim(),
        kind: 'schedule',
        enabled: form.enabled,
        schedule,
        ...(form.preset ? { inputPreset: form.preset } : {}),
        overlap: form.overlap,
        catchUp: form.catchUp,
        mode: form.mode,
        ...(Object.keys(budget).length ? { budget } : {}),
        ...(form.notifyOn.length ? { notifyOn: [...form.notifyOn] } : {})
    };
}

/** Replaces the trigger `originalId` (or appends when absent) and returns the new trigger list. */
export function replaceTrigger(triggers: readonly FlowStudioTrigger[], originalId: string | undefined, next: FlowStudioTrigger): FlowStudioTrigger[] {
    const index = originalId === undefined ? -1 : triggers.findIndex(trigger => trigger.id === originalId);
    if (index < 0) return [...triggers, next];
    return triggers.map((trigger, position) => (position === index ? next : trigger));
}
