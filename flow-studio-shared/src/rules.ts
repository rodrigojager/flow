import { registerMessages, t } from './i18n';
import type { FlowStudioBlockIssueWriter, FlowStudioGraph, FlowStudioNode, FlowStudioRuleSet } from './types';

registerMessages('rules', {
    en: {
        pathInvalid: 'The rule path "{path}" is not a state path (dot-separated names, without __proto__, prototype or constructor).',
        opUnknown: 'The rule operator "{op}" is unknown.',
        patternInvalid: 'The rule pattern "{pattern}" is not a valid regular expression.',
        valueMissing: 'The rule "{op}" on "{path}" needs a value.',
        invalid: 'The rules of the router "{nodeId}" cannot be compiled: {detail}',
        notRouter: 'The node "{nodeId}" has rules, but only routers use them (the Data block uses "where").',
        conditionStale: 'The condition of the router "{nodeId}" is generated from its rules; saving the flow writes it again.'
    },
    'pt-BR': {
        pathInvalid: 'O caminho de regra "{path}" não é um caminho de estado (nomes separados por ponto, sem __proto__, prototype ou constructor).',
        opUnknown: 'O operador de regra "{op}" é desconhecido.',
        patternInvalid: 'O padrão de regra "{pattern}" não é uma expressão regular válida.',
        valueMissing: 'A regra "{op}" em "{path}" precisa de um valor.',
        invalid: 'As regras do roteador "{nodeId}" não podem ser compiladas: {detail}',
        notRouter: 'O nó "{nodeId}" tem regras, mas só roteadores as usam (o bloco Dados usa "where").',
        conditionStale: 'A condição do roteador "{nodeId}" é gerada a partir das regras; salvar o fluxo a grava de novo.'
    }
});

/** JSON Schema of a no-code rule set; self-contained so block config schemas can embed it. */
export const FLOW_STUDIO_RULE_SET_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['combine', 'items'],
    properties: {
        combine: { enum: ['all', 'any'] },
        items: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false, required: ['path', 'op'],
                properties: {
                    path: { type: 'string', minLength: 1 },
                    op: { enum: ['exists', 'notExists', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'lengthGt', 'lengthEq', 'matches'] },
                    value: {}
                }
            }
        }
    }
};

type FlowStudioRule = FlowStudioRuleSet['items'][number];

const UNSAFE_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const OPS_WITH_VALUE = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'lengthGt', 'lengthEq', 'matches']);
/** The names the engine refuses inside expressions (kept in step with `assertSafeExpressionSource` of engine.ts). */
const EXPRESSION_FORBIDDEN_NAMES = /\b(?:constructor|prototype|__proto__|process|require|module|exports|global|globalThis|Function|eval|WebAssembly)\b/giu;

/**
 * A JavaScript literal for a rule value. Author text may hold a word the engine refuses in expressions
 * ("process"), so the first letter of such a word is written as a \u escape inside its string literal.
 */
function literal(value: unknown): string {
    const json = JSON.stringify(value);
    if (json === undefined) return 'undefined';
    return json.replace(EXPRESSION_FORBIDDEN_NAMES, word => `\\u${word.charCodeAt(0).toString(16).padStart(4, '0')}${word.slice(1)}`);
}

function accessor(pathValue: string): string {
    const segments = pathValue.split('.').map(item => item.trim());
    if (!pathValue.trim() || segments.some(segment => !segment || UNSAFE_SEGMENTS.has(segment))) throw new Error(t('rules.pathInvalid', { path: pathValue }));
    return `context${segments.map(segment => `?.[${literal(segment)}]`).join('')}`;
}

const isText = (value: string): string => `typeof ${value} === "string"`;
const hasLength = (value: string): string => `(${isText(value)} || Array.isArray(${value}))`;

function equals(actual: string, value: unknown): string {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return `${actual} === ${literal(value)}`;
    return `JSON.stringify(${actual}) === ${literal(JSON.stringify(value))}`;
}

function order(actual: string, operator: string, value: unknown): string {
    if (typeof value !== 'number' && typeof value !== 'string') return 'false';
    return `(typeof ${actual} === ${literal(typeof value)} && ${actual} ${operator} ${literal(value)})`;
}

function length(value: unknown): number | undefined {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

/** One rule as an expression; the semantics match `matchesRuleSet` of the Data block. */
function compileRule(rule: FlowStudioRule): string {
    const actual = accessor(rule.path);
    if (OPS_WITH_VALUE.has(rule.op) && rule.value === undefined) throw new Error(t('rules.valueMissing', { op: rule.op, path: rule.path }));
    switch (rule.op) {
        case 'exists': return `${actual} != null`;
        case 'notExists': return `${actual} == null`;
        case 'eq': return equals(actual, rule.value);
        case 'ne': return `!(${equals(actual, rule.value)})`;
        case 'gt': return order(actual, '>', rule.value);
        case 'gte': return order(actual, '>=', rule.value);
        case 'lt': return order(actual, '<', rule.value);
        case 'lte': return order(actual, '<=', rule.value);
        case 'contains': {
            const inArray = rule.value === null || ['string', 'number', 'boolean'].includes(typeof rule.value)
                ? `${actual}.includes(${literal(rule.value)})`
                : `${actual}.some(entry => JSON.stringify(entry) === ${literal(JSON.stringify(rule.value))})`;
            return `(${isText(actual)} ? ${actual}.includes(${literal(String(rule.value))}) : Array.isArray(${actual}) && ${inArray})`;
        }
        case 'lengthGt': {
            const limit = length(rule.value);
            return limit === undefined ? 'false' : `(${hasLength(actual)} ? ${actual}.length : -1) > ${limit}`;
        }
        case 'lengthEq': {
            const limit = length(rule.value);
            return limit === undefined ? 'false' : `(${hasLength(actual)} && ${actual}.length === ${limit})`;
        }
        case 'matches': {
            const pattern = String(rule.value);
            try { new RegExp(pattern); } catch { throw new Error(t('rules.patternInvalid', { pattern })); }
            return `(${isText(actual)} && new RegExp(${literal(pattern)}).test(${actual}))`;
        }
        default: throw new Error(t('rules.opUnknown', { op: String((rule as { op?: unknown }).op) }));
    }
}

/**
 * Compiles a rule set to the `condition` expression the engine evaluates (paths are read from the run's state).
 * Throws a localized error when a path, operator, value or pattern is invalid. An empty rule set is `true`.
 */
export function compileRuleSet(rules: FlowStudioRuleSet): string {
    if (!rules.items.length) return 'true';
    const parts = rules.items.map(compileRule);
    if (parts.length === 1) return parts[0];
    return parts.map(part => `(${part})`).join(rules.combine === 'any' ? ' || ' : ' && ');
}

/** A router with `rules` gets the `condition` compiled from them; any other node is returned unchanged. */
export function applyRouterRules<T extends Pick<FlowStudioNode, 'type' | 'rules' | 'condition'>>(node: T): T {
    if (node.type !== 'router' || !node.rules) return node;
    return { ...node, condition: compileRuleSet(node.rules) };
}

/** What the CLI and the Studio run on save: every router with rules (also in subgraphs) gets its generated condition. */
export function applyGraphRules(graph: FlowStudioGraph): FlowStudioGraph {
    const subgraphs = graph.subgraphs
        ? Object.fromEntries(Object.entries(graph.subgraphs).map(([id, child]) => [id, applyGraphRules(child)]))
        : undefined;
    return { ...graph, nodes: graph.nodes.map(node => applyRouterRules(node)), ...(subgraphs ? { subgraphs } : {}) };
}

/** Called by the validator for each node that has `rules`; paths are relative to the node. */
export function validateRouterRules(node: FlowStudioNode, issue: FlowStudioBlockIssueWriter): void {
    if (!node.rules) return;
    if (node.type !== 'router') {
        issue('warning', 'rules.notRouter', t('rules.notRouter', { nodeId: node.id }), 'rules');
        return;
    }
    let compiled: string;
    try {
        compiled = compileRuleSet(node.rules);
    } catch (error) {
        issue('error', 'rules.invalid', t('rules.invalid', { nodeId: node.id, detail: error instanceof Error ? error.message : String(error) }), 'rules');
        return;
    }
    if ((node.condition || '').trim() !== compiled) issue('warning', 'rules.conditionStale', t('rules.conditionStale', { nodeId: node.id }), 'condition');
}
