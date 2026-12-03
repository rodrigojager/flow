import { isRecord } from './guards';
import { registerMessages, t } from './i18n';
import { entryFields, entrySchema } from './input-schema';
import { validateScheduleFields } from './schedule';
import {
    FLOW_STUDIO_TRIGGER_KINDS,
    type FlowStudioBlockIssueWriter,
    type FlowStudioBudgetSpec,
    type FlowStudioGraph,
    type FlowStudioTrigger,
    type FlowStudioTriggerKind
} from './types';

registerMessages('triggers', {
    en: {
        notObject: 'Every trigger must be an object.',
        kind: 'The trigger "{id}" has an unknown kind "{kind}"; use one of: {kinds}.',
        field: 'The trigger "{id}" needs "{field}".',
        unknownField: 'The trigger "{id}" has an unknown field "{field}".',
        value: 'The trigger "{id}" has an invalid value in "{field}".',
        secretName: 'The trigger "{id}" needs a vault secret name in "{field}" (letters, digits, ".", "_" or "-", up to 128).',
        hmacHeader: 'The trigger "{id}" checks an HMAC signature and needs the header that carries it in "webhook.header".',
        methodsUnique: 'The trigger "{id}" lists a method twice in "webhook.methods".',
        runSelf: 'The trigger "{id}" cannot start its own flow when it ends; choose another flow in "run.graph".',
        port: 'The trigger "{id}" needs a port from 1 to 65535 in "email.port".',
        telegramCommand: 'The trigger "{id}" has an invalid command "{command}"; use 1 to 32 lowercase letters, digits or "_".'
    },
    'pt-BR': {
        notObject: 'Todo gatilho precisa ser um objeto.',
        kind: 'O gatilho "{id}" tem um tipo desconhecido "{kind}"; use um destes: {kinds}.',
        field: 'O gatilho "{id}" precisa de "{field}".',
        unknownField: 'O gatilho "{id}" tem um campo desconhecido "{field}".',
        value: 'O gatilho "{id}" tem um valor inválido em "{field}".',
        secretName: 'O gatilho "{id}" precisa de um nome de segredo do cofre em "{field}" (letras, dígitos, ".", "_" ou "-", até 128).',
        hmacHeader: 'O gatilho "{id}" verifica uma assinatura HMAC e precisa do cabeçalho que a traz em "webhook.header".',
        methodsUnique: 'O gatilho "{id}" lista um método duas vezes em "webhook.methods".',
        runSelf: 'O gatilho "{id}" não pode iniciar o próprio fluxo quando ele termina; escolha outro fluxo em "run.graph".',
        port: 'O gatilho "{id}" precisa de uma porta de 1 a 65535 em "email.port".',
        telegramCommand: 'O gatilho "{id}" tem um comando inválido "{command}"; use de 1 a 32 letras minúsculas, dígitos ou "_".'
    }
});

/** A vault secret name, as webhook and e-mail triggers hold them. */
export const TRIGGER_SECRET_NAME_PATTERN = '^[A-Za-z0-9._-]{1,128}$';
/** A Telegram command: `/run <command>`. */
export const TRIGGER_TELEGRAM_COMMAND_PATTERN = '^[a-z0-9_]{1,32}$';

/** One field of a trigger or of the object of its kind; drives both the JSON Schema and the validator. */
type FieldSpec =
    | { type: 'string'; pattern?: string; message?: string }
    | { type: 'boolean' }
    | { type: 'integer'; minimum: number; maximum: number; message?: string }
    | { type: 'enum'; values: readonly string[] }
    | { type: 'list'; values: readonly string[] }
    | { type: 'object'; schema?: Record<string, unknown>; spec?: ObjectSpec };

interface ObjectSpec {
    required: readonly string[];
    fields: Record<string, FieldSpec>;
}

const SCHEDULE_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['tz'],
    properties: {
        every: { type: 'string', minLength: 1 },
        cron: { type: 'string', minLength: 1 },
        window: {
            type: 'object', additionalProperties: false, required: ['from', 'to'],
            properties: { from: { type: 'string', pattern: '^\\d{2}:\\d{2}$' }, to: { type: 'string', pattern: '^\\d{2}:\\d{2}$' } }
        },
        days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, uniqueItems: true },
        tz: { type: 'string', minLength: 1 }
    }
};

const COMMON_FIELDS: Record<string, FieldSpec> = {
    id: { type: 'string' },
    kind: { type: 'enum', values: FLOW_STUDIO_TRIGGER_KINDS },
    enabled: { type: 'boolean' },
    inputPreset: { type: 'string' },
    overlap: { type: 'enum', values: ['skip', 'queue', 'cancel'] },
    mode: { type: 'enum', values: ['real', 'simulate'] },
    budget: { type: 'object', schema: { type: 'object' } },
    notifyOn: { type: 'list', values: ['failure', 'needs-you'] }
};
const COMMON_REQUIRED = ['id', 'kind', 'enabled', 'overlap', 'mode'] as const;

const KIND_FIELDS: Record<FlowStudioTriggerKind, { required: readonly string[]; fields: Record<string, FieldSpec> }> = {
    schedule: {
        required: ['schedule', 'catchUp'],
        fields: { schedule: { type: 'object', schema: SCHEDULE_SCHEMA }, catchUp: { type: 'enum', values: ['ignore', 'once'] } }
    },
    webhook: {
        required: ['webhook'],
        fields: {
            webhook: {
                type: 'object', spec: {
                    required: ['secret', 'check'],
                    fields: {
                        secret: { type: 'string', pattern: TRIGGER_SECRET_NAME_PATTERN, message: 'triggers.secretName' },
                        check: { type: 'enum', values: ['token', 'hmac-sha256'] },
                        header: { type: 'string' },
                        prefix: { type: 'string' },
                        encoding: { type: 'enum', values: ['hex', 'base64'] },
                        methods: { type: 'list', values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }
                    }
                }
            }
        }
    },
    folder: {
        required: ['folder'],
        fields: {
            folder: {
                type: 'object', spec: {
                    required: ['path'],
                    fields: { path: { type: 'string' }, pattern: { type: 'string' }, includeExisting: { type: 'boolean' }, moveWhenDone: { type: 'boolean' }, recursive: { type: 'boolean' } }
                }
            }
        }
    },
    run: {
        required: ['run'],
        fields: {
            run: {
                type: 'object', spec: {
                    required: ['graph'],
                    fields: { graph: { type: 'string' }, statuses: { type: 'list', values: ['completed', 'failed', 'cancelled'] } }
                }
            }
        }
    },
    email: {
        required: ['email'],
        fields: {
            email: {
                type: 'object', spec: {
                    required: ['host', 'port', 'secure', 'user', 'passwordSecret'],
                    fields: {
                        host: { type: 'string' },
                        port: { type: 'integer', minimum: 1, maximum: 65535, message: 'triggers.port' },
                        secure: { type: 'boolean' },
                        user: { type: 'string' },
                        passwordSecret: { type: 'string', pattern: TRIGGER_SECRET_NAME_PATTERN, message: 'triggers.secretName' },
                        mailbox: { type: 'string' },
                        from: { type: 'string' },
                        subject: { type: 'string' },
                        markRead: { type: 'boolean' }
                    }
                }
            }
        }
    },
    git: {
        required: ['git'],
        fields: { git: { type: 'object', spec: { required: ['repository', 'branch'], fields: { repository: { type: 'string' }, branch: { type: 'string' } } } } }
    },
    logon: { required: [], fields: {} },
    telegram: {
        required: [],
        fields: { telegram: { type: 'object', spec: { required: [], fields: { command: { type: 'string', pattern: TRIGGER_TELEGRAM_COMMAND_PATTERN, message: 'triggers.telegramCommand' } } } } }
    }
};

function fieldSchema(spec: FieldSpec): Record<string, unknown> {
    switch (spec.type) {
        case 'string': return { type: 'string', minLength: 1, ...(spec.pattern ? { pattern: spec.pattern } : {}) };
        case 'boolean': return { type: 'boolean' };
        case 'integer': return { type: 'integer', minimum: spec.minimum, maximum: spec.maximum };
        case 'enum': return { enum: [...spec.values] };
        case 'list': return { type: 'array', items: { enum: [...spec.values] }, uniqueItems: true };
        case 'object': return spec.schema ?? objectSchema(spec.spec!);
    }
}

function objectSchema(spec: ObjectSpec): Record<string, unknown> {
    return {
        type: 'object', additionalProperties: false,
        ...(spec.required.length ? { required: [...spec.required] } : {}),
        properties: Object.fromEntries(Object.entries(spec.fields).map(([name, field]) => [name, fieldSchema(field)]))
    };
}

function kindSpec(kind: FlowStudioTriggerKind): ObjectSpec {
    const own = KIND_FIELDS[kind];
    return { required: [...COMMON_REQUIRED, ...own.required], fields: { ...COMMON_FIELDS, ...own.fields } };
}

/**
 * JSON Schema of one graph trigger: `id` and a known `kind`, then one closed branch per kind. Self-contained (no
 * `$ref`); the per-run budget and the rules between fields are checked by `validateTrigger`.
 */
export const FLOW_STUDIO_TRIGGER_SCHEMA: Record<string, unknown> = {
    type: 'object',
    required: ['id', 'kind'],
    properties: { id: { type: 'string', minLength: 1 }, kind: { enum: [...FLOW_STUDIO_TRIGGER_KINDS] } },
    allOf: FLOW_STUDIO_TRIGGER_KINDS.map(kind => {
        const closed = objectSchema(kindSpec(kind));
        return {
            if: { properties: { kind: { const: kind } }, required: ['kind'] },
            then: { ...closed, properties: { ...closed.properties as Record<string, unknown>, kind: { const: kind } } }
        };
    })
};

export const isTriggerKind = (value: unknown): value is FlowStudioTriggerKind => FLOW_STUDIO_TRIGGER_KINDS.includes(value as FlowStudioTriggerKind);

/** One issue per missing, unknown or invalid field of `value` against `spec`; `at` is the path of `value`. */
function checkFields(id: string, value: Record<string, unknown>, spec: ObjectSpec, at: string, issue: FlowStudioBlockIssueWriter): void {
    const label = (name: string): string => at ? `${at.replace(/\//g, '.')}.${name}` : name;
    const pathOf = (name: string): string => at ? `${at}/${name}` : name;
    for (const name of spec.required) {
        const present = value[name] !== undefined && !(typeof value[name] === 'string' && !(value[name] as string).trim());
        if (!present) issue('error', 'trigger.field', t('triggers.field', { id, field: label(name) }), pathOf(name));
    }
    for (const [name, field] of Object.entries(value)) {
        if (field === undefined) continue;
        const fieldSpec = spec.fields[name];
        if (!fieldSpec) {
            issue('error', 'trigger.unknown-field', t('triggers.unknownField', { id, field: label(name) }), pathOf(name));
            continue;
        }
        if (typeof field === 'string' && !field.trim() && spec.required.includes(name)) continue;
        const problem = fieldProblem(fieldSpec, field);
        if (problem === 'nested' && fieldSpec.type === 'object' && fieldSpec.spec) {
            checkFields(id, field as Record<string, unknown>, fieldSpec.spec, pathOf(name), issue);
        } else if (problem && problem !== 'nested') {
            const key = 'message' in fieldSpec && fieldSpec.message && problem === 'rule' ? fieldSpec.message : 'triggers.value';
            issue('error', key === 'triggers.value' ? 'trigger.value' : `trigger.${key.slice('triggers.'.length)}`,
                t(key, { id, field: label(name), command: String(field) }), pathOf(name));
        }
    }
}

/** `'type'` for a wrong type, `'rule'` for a pattern or range, `'nested'` for an object to check field by field. */
function fieldProblem(spec: FieldSpec, value: unknown): 'type' | 'rule' | 'nested' | undefined {
    switch (spec.type) {
        case 'string':
            if (typeof value !== 'string' || !value.trim()) return 'type';
            return spec.pattern && !new RegExp(spec.pattern).test(value) ? 'rule' : undefined;
        case 'boolean': return typeof value === 'boolean' ? undefined : 'type';
        case 'integer':
            if (typeof value !== 'number' || !Number.isInteger(value)) return spec.message ? 'rule' : 'type';
            return value < spec.minimum || value > spec.maximum ? 'rule' : undefined;
        case 'enum': return spec.values.includes(value as string) ? undefined : 'type';
        case 'list': return Array.isArray(value) && value.every(item => spec.values.includes(item as string)) ? undefined : 'type';
        case 'object':
            if (!isRecord(value)) return 'type';
            return spec.spec ? 'nested' : undefined;
    }
}

const BUDGET_FIELDS: Array<keyof FlowStudioBudgetSpec> = ['maxSteps', 'maxDurationMs', 'maxCostUsd', 'maxParallelism', 'maxInputTokens', 'maxOutputTokens'];

/** Rules between fields of one kind, run once the fields have the right shape. */
function checkKindRules(trigger: FlowStudioTrigger, issue: FlowStudioBlockIssueWriter, graph?: FlowStudioGraph): void {
    const id = String(trigger.id);
    switch (trigger.kind) {
        case 'schedule':
            if (isRecord(trigger.schedule)) validateScheduleFields(trigger, issue);
            return;
        case 'webhook': {
            const webhook = trigger.webhook;
            if (!isRecord(webhook)) return;
            if (webhook.check === 'hmac-sha256' && !webhook.header?.trim()) issue('error', 'trigger.hmac-header', t('triggers.hmacHeader', { id }), 'webhook/header');
            if (Array.isArray(webhook.methods) && new Set(webhook.methods).size !== webhook.methods.length) issue('error', 'trigger.methods-unique', t('triggers.methodsUnique', { id }), 'webhook/methods');
            return;
        }
        case 'run':
            if (isRecord(trigger.run) && graph?.id && trigger.run.graph === graph.id) issue('error', 'trigger.run.self', t('triggers.runSelf', { id }), 'run/graph');
            return;
        default:
            return;
    }
}

/**
 * Checks one trigger: an object with a known `kind`; each missing, unknown or invalid field of its kind (one issue
 * each); the kind's own rules; then the rules of every kind (an `inputPreset` when the Entry has required fields
 * without defaults, a budget within the graph budget). Paths are relative to the trigger.
 */
export function validateTrigger(trigger: FlowStudioTrigger, issue: FlowStudioBlockIssueWriter, graph?: FlowStudioGraph): void {
    if (!isRecord(trigger)) {
        issue('error', 'trigger.invalid', t('triggers.notObject'), '');
        return;
    }
    const raw = trigger as unknown as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!isTriggerKind(raw.kind)) {
        issue('error', 'trigger.kind', t('triggers.kind', { id, kind: String(raw.kind ?? ''), kinds: FLOW_STUDIO_TRIGGER_KINDS.join(', ') }), 'kind');
        return;
    }
    let shaped = true;
    checkFields(id, raw, kindSpec(raw.kind), '', (kind, code, message, at) => {
        if (kind === 'error') shaped = false;
        issue(kind, code, message, at);
    });
    if (shaped) checkKindRules(trigger, issue, graph);
    if (!graph) return;
    const open = entryFields(entrySchema(graph)).filter(field => field.required && !field.hasDefault).map(field => field.name);
    if (open.length && !trigger.inputPreset) issue('error', 'trigger.preset', t('triggers.presetRequired', { id, fields: open.join(', ') }), 'inputPreset');
    if (isRecord(trigger.budget) && graph.budget) {
        for (const field of BUDGET_FIELDS) {
            const own = (trigger.budget as Record<string, unknown>)[field];
            const limit = (graph.budget as Record<string, unknown>)[field];
            if (typeof own === 'number' && typeof limit === 'number' && own > limit) issue('error', 'trigger.budget', t('triggers.budgetExceeds', { id, field }), `budget/${field}`);
        }
    }
}

/** Checks every trigger of a graph, plus unique ids; paths are relative to the graph. */
export function validateGraphTriggers(graph: FlowStudioGraph, issue: FlowStudioBlockIssueWriter): void {
    if (!Array.isArray(graph.triggers)) return;
    const seen = new Set<string>();
    graph.triggers.forEach((trigger, index) => {
        if (isRecord(trigger) && typeof trigger.id === 'string') {
            if (seen.has(trigger.id)) issue('error', 'trigger.duplicate', t('triggers.duplicateId', { id: trigger.id }), `triggers/${index}/id`);
            seen.add(trigger.id);
        }
        validateTrigger(trigger, (kind, code, message, at) => issue(kind, code, message, `triggers/${index}${at ? `/${at}` : ''}`), graph);
    });
}
