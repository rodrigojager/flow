/**
 * The Triggers screen's form model: the editable fields of one `FlowStudioTrigger` of any kind and the conversion
 * both ways. The form never computes times: the generated cron and the next runs come from `GET /api/schedule`.
 */
import type {
    FlowStudioBudgetSpec,
    FlowStudioEmailTriggerConfig,
    FlowStudioFolderTriggerConfig,
    FlowStudioRunFinishedTriggerConfig,
    FlowStudioScheduleTrigger,
    FlowStudioTrigger,
    FlowStudioTriggerKind,
    FlowStudioTriggerSchedule,
    FlowStudioWebhookTriggerConfig
} from 'flow-studio-shared';

/** Every trigger kind, in the order the kind picker shows them (the shared `FLOW_STUDIO_TRIGGER_KINDS`). */
export const TRIGGER_KINDS = ['schedule', 'webhook', 'folder', 'run', 'email', 'git', 'logon', 'telegram'] as const satisfies readonly FlowStudioTriggerKind[];
/** Fails to compile when the shared types gain a kind this list misses. */
const ALL_KINDS_LISTED: [Exclude<FlowStudioTriggerKind, (typeof TRIGGER_KINDS)[number]>] extends [never] ? true : false = true;
void ALL_KINDS_LISTED;

/** One trigger as `GET /api/schedule` lists it (the CLI's `FlowTriggerListing`). */
export interface TriggerListing {
    workspace: string;
    /** Workspace-relative graph path with forward slashes. */
    graph: string;
    graphId: string;
    graphName: string;
    triggerId: string;
    kind: FlowStudioTriggerKind;
    enabled: boolean;
    /** Schedules only: null, '' and [] for the other kinds. */
    cron: string | null;
    tz: string;
    overlap: FlowStudioTrigger['overlap'];
    catchUp: FlowStudioScheduleTrigger['catchUp'] | null;
    mode: FlowStudioTrigger['mode'];
    nextRuns: string[];
    /** Webhooks only: the listener path and its local address. */
    address: { path: string; localUrl: string } | null;
    /** Events waiting for the active run to end (overlap "queue"). */
    queuedEvents: number;
    lastHandled: string | null;
    activeRunId: string | null;
    queued: string | null;
    invalid: string | null;
    history: TriggerHistoryEntry[];
}

export const HISTORY_DECISIONS = ['ran', 'caught-up', 'run-now', 'skipped', 'queued', 'missed', 'cancelled-previous', 'failed', 'invalid', 'refused', 'error', 'dropped'] as const;

export interface TriggerHistoryEntry {
    at: string;
    scheduledFor?: string;
    decision: (typeof HISTORY_DECISIONS)[number];
    runId?: string;
    runStatus?: 'running' | 'completed' | 'failed' | 'cancelled' | 'waiting';
    waited?: boolean;
    missed?: number;
    reason?: string;
    /** The event summary. */
    event?: string;
}

/** One part of the daemon (a trigger source or the tunnel) as its status reports it. */
export interface DaemonModuleStatus {
    state: 'off' | 'on' | 'error';
    detail?: string;
    [key: string]: unknown;
}

export interface DaemonStatus {
    running: boolean;
    paused: boolean;
    pid?: number;
    startedAt?: string;
    lastTickAt?: string | null;
    /** One key per trigger kind plus `tunnel`, while the daemon runs. */
    modules?: Record<string, DaemonModuleStatus>;
}

/** The payload of `GET /api/schedule`. */
export interface ScheduleOverview {
    ok: boolean;
    daemon: DaemonStatus;
    registered: boolean;
    triggers: TriggerListing[];
    /** The local port of the webhook listener (`flow daemon settings`). */
    webhookPort?: number;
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
export const WEBHOOK_CHECKS = ['token', 'hmac-sha256'] as const;
export const WEBHOOK_ENCODINGS = ['hex', 'base64'] as const;
export const WEBHOOK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type WebhookMethod = (typeof WEBHOOK_METHODS)[number];
export const RUN_STATUSES = ['completed', 'failed', 'cancelled'] as const;
export type RunFinishedStatus = (typeof RUN_STATUSES)[number];

export interface ScheduleForm {
    frequency: Frequency;
    /** The number of `every` ("30" of "30m"). */
    amount: string;
    cron: string;
    windowOn: boolean;
    from: string;
    to: string;
    days: string[];
    tz: string;
    catchUp: FlowStudioScheduleTrigger['catchUp'];
}

export interface WebhookForm {
    secret: string;
    check: FlowStudioWebhookTriggerConfig['check'];
    header: string;
    prefix: string;
    encoding: (typeof WEBHOOK_ENCODINGS)[number];
    methods: WebhookMethod[];
}

export interface FolderForm {
    path: string;
    pattern: string;
    includeExisting: boolean;
    moveWhenDone: boolean;
    recursive: boolean;
}

export interface RunForm {
    graph: string;
    statuses: RunFinishedStatus[];
}

export interface EmailForm {
    host: string;
    port: string;
    secure: boolean;
    user: string;
    passwordSecret: string;
    mailbox: string;
    from: string;
    subject: string;
    markRead: boolean;
}

export interface GitForm {
    repository: string;
    branch: string;
}

export interface TelegramForm {
    command: string;
}

/** The fields of each kind; logon has none. */
export interface KindForms {
    schedule: ScheduleForm;
    webhook: WebhookForm;
    folder: FolderForm;
    run: RunForm;
    email: EmailForm;
    git: GitForm;
    telegram: TelegramForm;
}

/** The shared fields plus the fields of every kind; only the part of `kind` is written back. */
export interface TriggerForm extends KindForms {
    id: string;
    kind: FlowStudioTriggerKind;
    enabled: boolean;
    /** Empty = no preset. */
    preset: string;
    overlap: FlowStudioTrigger['overlap'];
    mode: FlowStudioTrigger['mode'];
    maxCostUsd: string;
    maxSteps: string;
    notifyOn: NotifyOn[];
}

const UNIT: Record<Exclude<Frequency, 'cron'>, string> = { minutes: 'm', hours: 'h', days: 'd' };
const EVERY = /^(\d+)\s*(m|h|d)$/i;
const DEFAULT_METHODS: readonly WebhookMethod[] = ['POST'];
const DEFAULT_STATUSES: readonly RunFinishedStatus[] = ['completed'];
/** The keys that hold the fields of one kind, dropped from the base before the form's kind is written. */
const KIND_KEYS = ['schedule', 'catchUp', 'webhook', 'folder', 'run', 'email', 'git', 'telegram'] as const;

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

export interface TimeZoneGroup {
    /** `''` for the zones without a region (UTC). */
    region: string;
    zones: Array<{ value: string; label: string }>;
}

/**
 * The time zone list of the schedule form, grouped by region (`America`, `Europe`...), each zone labelled by its
 * place (`Sao Paulo`). UTC comes first; `current` is kept even when the browser does not list it.
 */
export function timeZoneGroups(zones: readonly string[], current: string): TimeZoneGroup[] {
    const all = new Set(['UTC', ...zones, ...(current ? [current] : [])]);
    const groups = new Map<string, TimeZoneGroup>();
    for (const value of all) {
        const cut = value.indexOf('/');
        const region = cut > 0 ? value.slice(0, cut) : '';
        const label = (cut > 0 ? value.slice(cut + 1) : value).replace(/_/g, ' ').replace(/\//g, ' / ');
        if (!groups.has(region)) groups.set(region, { region, zones: [] });
        groups.get(region)!.zones.push({ value, label });
    }
    return [...groups.values()]
        .sort((a, b) => (a.region === '' ? -1 : b.region === '' ? 1 : a.region.localeCompare(b.region)))
        .map(group => ({ ...group, zones: group.zones.sort((a, b) => (a.value === 'UTC' ? -1 : b.value === 'UTC' ? 1 : a.label.localeCompare(b.label))) }));
}

/** A trigger id not used yet in the graph: `<kind>-1`, `<kind>-2`, ... */
export function freshTriggerId(existing: readonly FlowStudioTrigger[], kind: FlowStudioTriggerKind): string {
    const ids = new Set(existing.map(trigger => trigger.id));
    let index = 1;
    while (ids.has(`${kind}-${index}`)) index += 1;
    return `${kind}-${index}`;
}

/**
 * The defaults of a new trigger: enabled, real runs; schedules run every hour in the local time zone, skip overlaps
 * and catch up once; event kinds queue overlapping events. Required text fields start empty for the person to fill.
 */
export function newTrigger(kind: FlowStudioTriggerKind, id: string): FlowStudioTrigger {
    const shared = { id, enabled: true, mode: 'real' as const };
    switch (kind) {
        case 'schedule': return { ...shared, kind, schedule: { every: '1h', tz: localTimeZone() }, overlap: 'skip', catchUp: 'once' };
        case 'webhook': return { ...shared, kind, overlap: 'queue', webhook: { secret: '', check: 'token' } };
        case 'folder': return { ...shared, kind, overlap: 'queue', folder: { path: '' } };
        case 'run': return { ...shared, kind, overlap: 'queue', run: { graph: '' } };
        case 'email': return { ...shared, kind, overlap: 'queue', email: { host: '', port: 993, secure: true, user: '', passwordSecret: '' } };
        case 'git': return { ...shared, kind, overlap: 'queue', git: { repository: '', branch: 'main' } };
        case 'logon': return { ...shared, kind, overlap: 'queue' };
        case 'telegram': return { ...shared, kind, overlap: 'queue' };
    }
}

function scheduleForm(schedule: FlowStudioTriggerSchedule, catchUp: ScheduleForm['catchUp'] | undefined): ScheduleForm {
    const every = schedule.every ? EVERY.exec(schedule.every.trim()) : null;
    const unit = every?.[2].toLowerCase();
    const frequency: Frequency = schedule.cron?.trim() || !every ? 'cron' : unit === 'm' ? 'minutes' : unit === 'h' ? 'hours' : 'days';
    return {
        frequency,
        amount: every ? every[1] : '1',
        cron: schedule.cron ?? '',
        windowOn: Boolean(schedule.window),
        from: schedule.window?.from ?? '06:00',
        to: schedule.window?.to ?? '23:00',
        days: (schedule.days ?? []).map(String),
        tz: schedule.tz || localTimeZone(),
        catchUp: catchUp || 'once'
    };
}

function webhookForm(config: Partial<FlowStudioWebhookTriggerConfig>): WebhookForm {
    return {
        secret: config.secret ?? '',
        check: config.check ?? 'token',
        header: config.header ?? '',
        prefix: config.prefix ?? '',
        encoding: config.encoding ?? 'hex',
        methods: [...(config.methods ?? DEFAULT_METHODS)]
    };
}

function folderForm(config: Partial<FlowStudioFolderTriggerConfig>): FolderForm {
    return {
        path: config.path ?? '',
        pattern: config.pattern ?? '',
        includeExisting: config.includeExisting === true,
        moveWhenDone: config.moveWhenDone === true,
        recursive: config.recursive === true
    };
}

function runForm(config: Partial<FlowStudioRunFinishedTriggerConfig>): RunForm {
    return { graph: config.graph ?? '', statuses: [...(config.statuses ?? DEFAULT_STATUSES)] };
}

function emailForm(config: Partial<FlowStudioEmailTriggerConfig>): EmailForm {
    return {
        host: config.host ?? '',
        port: config.port === undefined ? '993' : String(config.port),
        secure: config.secure !== false,
        user: config.user ?? '',
        passwordSecret: config.passwordSecret ?? '',
        mailbox: config.mailbox ?? '',
        from: config.from ?? '',
        subject: config.subject ?? '',
        markRead: config.markRead !== false
    };
}

export function formFromTrigger(trigger: FlowStudioTrigger): TriggerForm {
    return {
        id: trigger.id,
        kind: trigger.kind,
        enabled: trigger.enabled !== false,
        preset: trigger.inputPreset ?? '',
        overlap: trigger.overlap || (trigger.kind === 'schedule' ? 'skip' : 'queue'),
        mode: trigger.mode || 'real',
        maxCostUsd: trigger.budget?.maxCostUsd === undefined ? '' : String(trigger.budget.maxCostUsd),
        maxSteps: trigger.budget?.maxSteps === undefined ? '' : String(trigger.budget.maxSteps),
        notifyOn: [...(trigger.notifyOn ?? [])],
        schedule: trigger.kind === 'schedule' ? scheduleForm(trigger.schedule, trigger.catchUp) : scheduleForm({ every: '1h', tz: localTimeZone() }, 'once'),
        webhook: webhookForm(trigger.kind === 'webhook' ? trigger.webhook : {}),
        folder: folderForm(trigger.kind === 'folder' ? trigger.folder : {}),
        run: runForm(trigger.kind === 'run' ? trigger.run : {}),
        email: emailForm(trigger.kind === 'email' ? trigger.email : {}),
        git: { repository: trigger.kind === 'git' ? trigger.git.repository : '', branch: trigger.kind === 'git' ? trigger.git.branch : 'main' },
        telegram: { command: trigger.kind === 'telegram' ? trigger.telegram?.command ?? '' : '' }
    };
}

const numberOrUndefined = (text: string): number | undefined => {
    const value = Number(text.trim());
    return text.trim() === '' || !Number.isFinite(value) ? undefined : value;
};

/** `{ [key]: text }` when the trimmed text is not empty: optional strings are omitted, never written empty. */
const optionalText = <K extends string>(key: K, text: string): Partial<Record<K, string>> => {
    const value = text.trim();
    return value ? { [key]: value } as Record<K, string> : {};
};

/** An optional flag: written when it differs from its default, or when the saved trigger already had it. */
function optionalFlag<K extends string>(key: K, value: boolean, fallback: boolean, base: object | undefined): Partial<Record<K, boolean>> {
    return value !== fallback || (base !== undefined && key in base) ? { [key]: value } as Record<K, boolean> : {};
}

/** An optional list with a default: written when it is not empty and differs from the default or the saved one had it. */
function optionalList<K extends string, T extends string>(key: K, values: readonly T[], fallback: readonly T[], base: object | undefined, order: readonly T[]): Partial<Record<K, T[]>> {
    const sorted = order.filter(item => values.includes(item));
    if (!sorted.length) return {};
    const same = sorted.length === fallback.length && sorted.every(item => fallback.includes(item));
    return !same || (base !== undefined && key in base) ? { [key]: sorted } as Record<K, T[]> : {};
}

/** The base trigger's own config of a kind, when the base has that kind. */
function baseConfig(base: FlowStudioTrigger | undefined, kind: FlowStudioTriggerKind): object | undefined {
    if (!base || base.kind !== kind) return undefined;
    const config = (base as unknown as Record<string, unknown>)[kind];
    return config && typeof config === 'object' ? config : undefined;
}

function scheduleFromForm(form: ScheduleForm): FlowStudioTriggerSchedule {
    return form.frequency === 'cron'
        ? { cron: form.cron.trim(), tz: form.tz.trim() }
        : {
            every: `${form.amount.trim()}${UNIT[form.frequency]}`,
            ...(form.windowOn ? { window: { from: form.from, to: form.to } } : {}),
            ...(form.days.length ? { days: [...form.days].map(Number).sort((a, b) => a - b) } : {}),
            tz: form.tz.trim()
        };
}

/** The fields of the form's kind, as the trigger keeps them. Values are passed as typed; the server validates. */
function kindFields(form: TriggerForm, base: FlowStudioTrigger | undefined): Record<string, unknown> {
    const own = baseConfig(base, form.kind);
    switch (form.kind) {
        case 'schedule':
            return { schedule: scheduleFromForm(form.schedule), catchUp: form.schedule.catchUp };
        case 'webhook': {
            const hook = form.webhook;
            const webhook: FlowStudioWebhookTriggerConfig = {
                secret: hook.secret.trim(),
                check: hook.check,
                ...optionalText('header', hook.header),
                ...optionalText('prefix', hook.prefix),
                ...(hook.encoding !== 'hex' || (own && 'encoding' in own) ? { encoding: hook.encoding } : {}),
                ...optionalList('methods', hook.methods, DEFAULT_METHODS, own, WEBHOOK_METHODS)
            };
            return { webhook };
        }
        case 'folder': {
            const folder: FlowStudioFolderTriggerConfig = {
                path: form.folder.path.trim(),
                ...optionalText('pattern', form.folder.pattern),
                ...optionalFlag('includeExisting', form.folder.includeExisting, false, own),
                ...optionalFlag('moveWhenDone', form.folder.moveWhenDone, false, own),
                ...optionalFlag('recursive', form.folder.recursive, false, own)
            };
            return { folder };
        }
        case 'run': {
            const run: FlowStudioRunFinishedTriggerConfig = {
                graph: form.run.graph.trim(),
                ...optionalList('statuses', form.run.statuses, DEFAULT_STATUSES, own, RUN_STATUSES)
            };
            return { run };
        }
        case 'email': {
            const mail = form.email;
            const port = Number(mail.port.trim());
            const email: FlowStudioEmailTriggerConfig = {
                host: mail.host.trim(),
                port: mail.port.trim() && Number.isFinite(port) ? port : 0,
                secure: mail.secure,
                user: mail.user.trim(),
                passwordSecret: mail.passwordSecret.trim(),
                ...optionalText('mailbox', mail.mailbox),
                ...optionalText('from', mail.from),
                ...optionalText('subject', mail.subject),
                ...optionalFlag('markRead', mail.markRead, true, own)
            };
            return { email };
        }
        case 'git':
            return { git: { repository: form.git.repository.trim(), branch: form.git.branch.trim() } };
        case 'logon':
            return {};
        case 'telegram': {
            const command = optionalText('command', form.telegram.command);
            return Object.keys(command).length || own ? { telegram: command } : {};
        }
    }
}

/**
 * The trigger the form describes, on top of `base` (the saved trigger), so shared fields the form does not edit
 * survive. Empty optional strings are omitted; values are passed as typed and the server's validator reports errors.
 */
export function triggerFromForm(form: TriggerForm, base?: FlowStudioTrigger): FlowStudioTrigger {
    const budget: FlowStudioBudgetSpec = { ...(base?.budget ?? {}) };
    delete budget.maxCostUsd;
    delete budget.maxSteps;
    const cost = numberOrUndefined(form.maxCostUsd);
    const steps = numberOrUndefined(form.maxSteps);
    if (cost !== undefined) budget.maxCostUsd = cost;
    if (steps !== undefined) budget.maxSteps = steps;
    const rest: Record<string, unknown> = { ...(base ?? newTrigger(form.kind, form.id)) };
    for (const key of ['budget', 'inputPreset', 'notifyOn', ...KIND_KEYS]) delete rest[key];
    return {
        ...rest,
        id: form.id.trim(),
        kind: form.kind,
        enabled: form.enabled,
        ...kindFields(form, base),
        ...(form.preset ? { inputPreset: form.preset } : {}),
        overlap: form.overlap,
        mode: form.mode,
        ...(Object.keys(budget).length ? { budget } : {}),
        ...(form.notifyOn.length ? { notifyOn: [...form.notifyOn] } : {})
    } as FlowStudioTrigger;
}

/** Replaces the trigger `originalId` (or appends when absent) and returns the new trigger list. */
export function replaceTrigger(triggers: readonly FlowStudioTrigger[], originalId: string | undefined, next: FlowStudioTrigger): FlowStudioTrigger[] {
    const index = originalId === undefined ? -1 : triggers.findIndex(trigger => trigger.id === originalId);
    if (index < 0) return [...triggers, next];
    return triggers.map((trigger, position) => (position === index ? next : trigger));
}

/**
 * The listed graph path a deep link names: the same workspace-relative path, else the listed path an absolute file
 * path ends with (the editor knows its file by its absolute path); the longest match wins.
 */
export function matchGraphPath(listed: readonly string[], wanted: string | undefined): string | undefined {
    if (!wanted) return undefined;
    if (listed.includes(wanted)) return wanted;
    const normal = (text: string) => text.replace(/\\/g, '/').toLowerCase();
    const target = normal(wanted);
    return listed
        .filter(path => target === normal(path) || target.endsWith(`/${normal(path)}`))
        .sort((left, right) => right.length - left.length)[0];
}
