import { createHash } from 'node:crypto';
import { registerMessages, t } from '../i18n';
import { FLOW_STUDIO_RULE_SET_SCHEMA } from '../rules';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioBlockRuntime, FlowStudioContext, FlowStudioDataService, FlowStudioRuleSet, FlowStudioStoreConfig } from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { isRecord } from '../guards';

registerMessages('blocks', {
    en: {
        'store.summary': 'Keeps data between runs',
        'store.collectionInvalid': 'The Data node "{nodeId}" has an invalid collection name "{collection}": use up to 64 lowercase letters, digits, "-" or "_".',
        'store.fromRequired': 'The Data node "{nodeId}" needs "from" (the state path of the items) for {operation}.',
        'store.keyRequired': 'The Data node "{nodeId}" needs "key" (the item field that identifies an item) for {operation}.',
        'store.removeAll': 'The Data node "{nodeId}" removes every item of "{collection}" because it has no "where" rules.',
        'store.fromNotItems': 'The Data node "{nodeId}" expected a list of items at "{from}".'
    },
    'pt-BR': {
        'store.summary': 'Guarda dados entre execuções',
        'store.collectionInvalid': 'O nó Dados "{nodeId}" tem um nome de coleção inválido "{collection}": use até 64 letras minúsculas, dígitos, "-" ou "_".',
        'store.fromRequired': 'O nó Dados "{nodeId}" precisa de "from" (o caminho de estado dos itens) para {operation}.',
        'store.keyRequired': 'O nó Dados "{nodeId}" precisa de "key" (o campo que identifica um item) para {operation}.',
        'store.removeAll': 'O nó Dados "{nodeId}" remove todos os itens de "{collection}" porque não tem regras "where".',
        'store.fromNotItems': 'O nó Dados "{nodeId}" esperava uma lista de itens em "{from}".'
    }
});

/** Collection names become quoted SQLite table names; the same rule is enforced by the data service. */
export const FLOW_STUDIO_COLLECTION_NAME = /^[a-z0-9_-]{1,64}$/;

export const STORE_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['collection', 'operation'],
    properties: {
        collection: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z0-9_-]+$' },
        operation: { enum: ['insert', 'find', 'filterNew', 'update', 'remove'] },
        key: { type: 'string', minLength: 1 },
        from: { type: 'string', minLength: 1 },
        where: FLOW_STUDIO_RULE_SET_SCHEMA,
        retentionDays: { type: 'integer', minimum: 1 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

type StoreOperation = FlowStudioStoreConfig['operation'];

/** Operations that take the items of `from` and identify them by `key`. */
const ITEM_OPERATIONS: readonly StoreOperation[] = ['insert', 'filterNew', 'update'];
const READ_OPERATIONS: readonly StoreOperation[] = ['find', 'filterNew'];


export function readStatePath(source: unknown, pathValue: string): unknown {
    let cursor = source;
    for (const part of pathValue.split('.').map(item => item.trim()).filter(Boolean)) {
        if (part === '__proto__' || part === 'prototype' || part === 'constructor') return undefined;
        if (!isRecord(cursor) || !Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
        cursor = cursor[part];
    }
    return cursor;
}

export function writeStatePath(context: FlowStudioContext, pathValue: string, value: unknown): FlowStudioContext {
    const parts = pathValue.split('.').map(item => item.trim()).filter(Boolean);
    const next: FlowStudioContext = { ...context };
    let cursor: Record<string, unknown> = next;
    for (const part of parts.slice(0, -1)) {
        cursor[part] = isRecord(cursor[part]) ? { ...(cursor[part] as Record<string, unknown>) } : {};
        cursor = cursor[part] as Record<string, unknown>;
    }
    cursor[parts[parts.length - 1]] = value;
    return next;
}

const sameValue = (left: unknown, right: unknown): boolean => left === right || JSON.stringify(left) === JSON.stringify(right);

function compare(actual: unknown, expected: unknown): number | undefined {
    if (typeof actual === 'number' && typeof expected === 'number') return actual - expected;
    if (typeof actual === 'string' && typeof expected === 'string') return actual < expected ? -1 : actual > expected ? 1 : 0;
    return undefined;
}

function lengthOf(value: unknown): number | undefined {
    return typeof value === 'string' || Array.isArray(value) ? value.length : undefined;
}

function matchesRule(item: unknown, rule: FlowStudioRuleSet['items'][number]): boolean {
    const actual = readStatePath(item, rule.path);
    const order = compare(actual, rule.value);
    switch (rule.op) {
        case 'exists': return actual !== undefined && actual !== null;
        case 'notExists': return actual === undefined || actual === null;
        case 'eq': return sameValue(actual, rule.value);
        case 'ne': return !sameValue(actual, rule.value);
        case 'gt': return order !== undefined && order > 0;
        case 'gte': return order !== undefined && order >= 0;
        case 'lt': return order !== undefined && order < 0;
        case 'lte': return order !== undefined && order <= 0;
        case 'contains':
            if (typeof actual === 'string') return actual.includes(String(rule.value));
            return Array.isArray(actual) && actual.some(entry => sameValue(entry, rule.value));
        case 'lengthGt': return (lengthOf(actual) ?? -1) > Number(rule.value);
        case 'lengthEq': return lengthOf(actual) === Number(rule.value);
        case 'matches':
            try { return typeof actual === 'string' && new RegExp(String(rule.value)).test(actual); } catch { return false; }
        default: return false;
    }
}

/**
 * Evaluates a rule set against one stored item; rule paths are relative to the item (`title`, `meta.score`).
 * Collections are small, so the Data block and its service filter in JavaScript after reading.
 */
export function matchesRuleSet(item: unknown, rules: FlowStudioRuleSet): boolean {
    if (!rules.items.length) return true;
    return rules.combine === 'any' ? rules.items.some(rule => matchesRule(item, rule)) : rules.items.every(rule => matchesRule(item, rule));
}

/** The value that identifies an item in a collection: the item field at `key`, as text. */
export function storeItemKey(item: unknown, key: string): string | undefined {
    const value = readStatePath(item, key);
    if (value === undefined || value === null || value === '') return undefined;
    return typeof value === 'string' ? value : JSON.stringify(value);
}

function itemsAt(node: { id: string }, config: FlowStudioStoreConfig, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): unknown[] {
    const value = readStatePath(context, config.from as string);
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) return [value];
    throw new Error(runtime.t('blocks.store.fromNotItems', { nodeId: node.id, from: config.from }));
}

/**
 * Deterministic output when no data service is given and the run is a simulation: nothing is stored, so
 * `filterNew` returns every item, `find` returns none and writes report how many items they would touch.
 */
function simulate(config: FlowStudioStoreConfig, items: unknown[]): unknown {
    if (config.operation === 'filterNew') return items;
    if (config.operation === 'find') return [];
    if (config.operation === 'remove') return 0;
    return items.length;
}

async function perform(service: FlowStudioDataService, config: FlowStudioStoreConfig, items: unknown[]): Promise<unknown> {
    const key = config.key as string;
    let result: unknown;
    switch (config.operation) {
        case 'insert': result = await service.insert(config.collection, items, key); break;
        case 'update': result = await service.update(config.collection, items, key); break;
        case 'filterNew': result = await service.filterNew(config.collection, items, key); break;
        case 'find': result = await service.find(config.collection, config.where); break;
        case 'remove': result = await service.remove(config.collection, config.where); break;
    }
    if (config.retentionDays) await service.prune(config.collection, config.retentionDays);
    return result;
}

/**
 * Data block (E4): workspace collections kept between runs, behind `FlowStudioDataService`.
 * `find` and `remove` select with `where`; the item operations apply `where` to the items of `from` first.
 * The result (items for find and filterNew, a count otherwise) goes to `outputPath`.
 */
export const storeBlock: FlowStudioBlockHandler = {
    type: 'store',
    configKey: 'store',
    configSchema: STORE_CONFIG_SCHEMA,
    effect: 'write',
    // Only `find` reads alone; an operation not chosen yet (a tool listing) counts as a write.
    effectOf: node => node.store?.operation === 'find' ? 'read' : 'write',
    tool: {
        name: 'data',
        description: 'Reads or changes a workspace data collection kept between runs. find returns the items matching `where`; filterNew returns the given items whose key is not stored yet; insert and update store the given items by key; remove deletes the items matching `where`.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['operation', 'collection'],
            properties: {
                operation: { type: 'string', enum: ['insert', 'find', 'filterNew', 'update', 'remove'] },
                collection: { type: 'string', pattern: '^[a-z0-9_-]{1,64}$' },
                key: { type: 'string', description: 'The item field that identifies an item (insert, filterNew, update).' },
                items: { type: 'array', items: { type: 'object' }, description: 'The items of insert, filterNew and update.' },
                where: FLOW_STUDIO_RULE_SET_SCHEMA
            }
        },
        toConfig(input, fixed) {
            const picked = pickDefined(input, ['operation', 'collection', 'key', 'where']);
            return { ...picked, ...fixed, from: `${FLOW_TOOL_INPUT_PATH}.items`, outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Data: workspace collections kept between runs; filterNew returns the items of `from` whose key is not stored yet, insert upserts by key, find and remove select with `where` rules, retentionDays prunes old items.',
        example: { collection: 'news', operation: 'filterNew', key: 'link', from: 'news.items', outputPath: 'news.fresh' }
    },
    validate(node, issue) {
        validateBlockConfig(storeBlock, node, issue);
        const config = node.store;
        if (!config) return;
        if (typeof config.collection === 'string' && !FLOW_STUDIO_COLLECTION_NAME.test(config.collection)) {
            issue('error', 'store.collection', t('blocks.store.collectionInvalid', { nodeId: node.id, collection: config.collection }), 'store.collection');
        }
        if (ITEM_OPERATIONS.includes(config.operation)) {
            if (!config.from) issue('error', 'store.from', t('blocks.store.fromRequired', { nodeId: node.id, operation: config.operation }), 'store.from');
            if (!config.key) issue('error', 'store.key', t('blocks.store.keyRequired', { nodeId: node.id, operation: config.operation }), 'store.key');
        }
        if (config.operation === 'remove' && !config.where) {
            issue('warning', 'store.removeAll', t('blocks.store.removeAll', { nodeId: node.id, collection: config.collection }), 'store.where');
        }
    },
    async execute(node, context, runtime) {
        const config = node.store as FlowStudioStoreConfig;
        const service = runtime.services.data;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'store', service: 'data' }));
        let items = ITEM_OPERATIONS.includes(config.operation) ? itemsAt(node, config, context, runtime) : [];
        if (config.where && ITEM_OPERATIONS.includes(config.operation)) items = items.filter(item => matchesRuleSet(item, config.where!));
        const inputDigest = createHash('sha256').update(JSON.stringify({ config, items })).digest('hex').slice(0, 16);
        const result = await runtime.withEffect(
            READ_OPERATIONS.includes(config.operation) ? 'read' : 'write',
            `store:${runtime.runId}:${node.id}:${inputDigest}`,
            async () => service ? perform(service, config, items) : simulate(config, items)
        );
        return { context: config.outputPath ? writeStatePath(context, config.outputPath, result) : context };
    }
};
