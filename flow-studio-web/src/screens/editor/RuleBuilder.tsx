/**
 * The no-code rule builder (field, operator, value; all or any). On a router it writes `rules` and the `condition`
 * that `POST /api/rules/compile` generates from them (the engine evaluates `condition`); "Edit as code" drops `rules`
 * and keeps the condition as hand-written code. On the Data block it writes the `where` filter.
 */
import { useState } from 'react';
import type { FlowStudioGraph, FlowStudioNode, FlowStudioRuleOperator, FlowStudioRuleSet } from '@cybervinci/flow-shared';
import { errorText } from '../../api/client';
import { api } from '../../app/session';
import { Button, CodeBox, Field, Segmented } from '../../design';
import { t } from '../../i18n';
import { useEditor } from './store';

export const RULE_OPERATORS: FlowStudioRuleOperator[] = ['exists', 'notExists', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'lengthGt', 'lengthEq', 'matches'];
const NO_VALUE = new Set<FlowStudioRuleOperator>(['exists', 'notExists']);
const NUMERIC = new Set<FlowStudioRuleOperator>(['gt', 'gte', 'lt', 'lte', 'lengthGt', 'lengthEq']);
const TEXT = new Set<FlowStudioRuleOperator>(['contains', 'matches']);

type Rule = FlowStudioRuleSet['items'][number];
type Bag = Record<string, unknown>;

/** The rule value written from the text box: numbers for comparisons, JSON literals for equality, text otherwise. */
export function parseRuleValue(op: FlowStudioRuleOperator, text: string): unknown {
    if (NO_VALUE.has(op)) return undefined;
    const trimmed = text.trim();
    if (NUMERIC.has(op) && trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed);
    if (TEXT.has(op)) return text;
    if (trimmed === '') return '';
    try {
        const parsed = JSON.parse(trimmed);
        return parsed !== null && typeof parsed === 'object' ? text : parsed;
    } catch {
        return text;
    }
}

function valueText(value: unknown): string {
    return value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
}

async function compile(rules: FlowStudioRuleSet): Promise<string> {
    const result = await api().compileRules({ rules });
    return String(result.condition ?? '');
}

export interface RuleBuilderProps {
    mode: 'router' | 'where';
    /** The node. */
    target: Bag;
    /** Path of the rule set inside the node (`rules`, `store.where`). */
    path: string;
    label: string;
    onChange(next: Bag): void;
}

export function RuleBuilder({ mode, target, path, label, onChange }: RuleBuilderProps) {
    const node = target as unknown as FlowStudioNode;
    const rules = path.split('.').reduce<unknown>((value, key) => (value as Bag | undefined)?.[key], target) as FlowStudioRuleSet | undefined;
    const [showCode, setShowCode] = useState(false);
    const [preview, setPreview] = useState<string>();
    const [error, setError] = useState<string>();

    const write = (next: FlowStudioRuleSet | undefined) => {
        const [head, ...rest] = path.split('.');
        if (!rest.length) {
            const copy: Bag = { ...target };
            if (next) copy[head] = next;
            else delete copy[head];
            onChange(copy);
        } else {
            const parent = { ...((target[head] as Bag) ?? {}) };
            if (next) parent[rest[0]] = next;
            else delete parent[rest[0]];
            onChange({ ...target, [head]: parent });
        }
        if (!next) return;
        compile(next)
            .then(condition => {
                setError(undefined);
                setPreview(condition);
                if (mode !== 'router') return;
                // Writes the generated condition only if the rules are still the ones it was compiled from.
                useEditor.getState().commit(
                    (graph: FlowStudioGraph) => ({
                        ...graph,
                        nodes: graph.nodes.map(item => (item.id === node.id && JSON.stringify(item.rules) === JSON.stringify(next) && item.condition !== condition ? { ...item, condition } : item))
                    }),
                    { coalesce: `${node.id}:${path}` }
                );
            })
            .catch(reason => setError(errorText(reason)));
    };

    if (mode === 'router' && !rules) {
        return (
            <div className="fs-rules" data-testid="rule-builder" data-mode="code" role="group" aria-label={label}>
                <p className="fs-note" data-testid="condition-is-code">{t('editor.rules.conditionIsCode')}</p>
                <Field label={t('editor.rules.condition')}>
                    <textarea className="fs-input mono fs-code" data-testid="field-condition" spellCheck={false} rows={4} value={node.condition ?? ''} onChange={event => onChange({ ...target, condition: event.target.value })} />
                </Field>
                <Button size="sm" icon="sliders" data-testid="rules-use-builder" onClick={() => write({ combine: 'all', items: [{ path: '', op: 'exists' }] })}>{t('editor.rules.useBuilder')}</Button>
            </div>
        );
    }

    const current: FlowStudioRuleSet = rules ?? { combine: 'all', items: [] };
    const setItem = (index: number, patch: Partial<Rule>) => write({ ...current, items: current.items.map((item, at) => (at === index ? cleanRule({ ...item, ...patch }) : item)) });
    const code = mode === 'router' ? node.condition ?? '' : preview ?? '';

    return (
        <div className="fs-rules" data-testid="rule-builder" data-mode="rules" role="group" aria-label={label}>
            <span className="fs-field__label">{label}</span>
            {mode === 'where' && !rules ? (
                <Button size="sm" icon="plus" data-testid="rules-add" onClick={() => write({ combine: 'all', items: [{ path: '', op: 'exists' }] })}>{t('editor.rules.addFilter')}</Button>
            ) : (
                <>
                    <div className="fs-rules__combine">
                        <span>{t('editor.rules.match')}</span>
                        <Segmented
                            label={t('editor.rules.match')}
                            testId="rules-combine"
                            value={current.combine}
                            options={[{ value: 'all', label: t('editor.rules.all') }, { value: 'any', label: t('editor.rules.any') }]}
                            onChange={combine => write({ ...current, combine })}
                        />
                    </div>
                    <ol className="fs-rules__list">
                        {current.items.map((item, index) => (
                            <li key={index} className="fs-rules__row" data-testid={`rule-${index}`}>
                                <input className="fs-input mono" aria-label={t('editor.rules.path')} placeholder={t('editor.rules.pathPlaceholder')} data-testid={`rule-${index}-path`} value={item.path} onChange={event => setItem(index, { path: event.target.value })} />
                                <select className="fs-input" aria-label={t('editor.rules.operator')} data-testid={`rule-${index}-op`} value={item.op} onChange={event => {
                                    const op = event.target.value as FlowStudioRuleOperator;
                                    setItem(index, { op, value: parseRuleValue(op, valueText(item.value)) });
                                }}>
                                    {RULE_OPERATORS.map(op => <option key={op} value={op}>{t(`editor.rules.ops.${op}`)}</option>)}
                                </select>
                                {NO_VALUE.has(item.op) ? <span /> : (
                                    <input className="fs-input mono" aria-label={t('editor.rules.value')} data-testid={`rule-${index}-value`} value={valueText(item.value)} onChange={event => setItem(index, { value: parseRuleValue(item.op, event.target.value) })} />
                                )}
                                <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={t('editor.rules.remove')} onClick={() => {
                                    const items = current.items.filter((_, at) => at !== index);
                                    write(items.length || mode === 'router' ? { ...current, items } : undefined);
                                }} />
                            </li>
                        ))}
                    </ol>
                    <div className="fs-rules__actions">
                        <Button size="sm" icon="plus" data-testid="rules-add" onClick={() => write({ ...current, items: [...current.items, { path: '', op: 'eq', value: '' }] })}>{t('editor.rules.add')}</Button>
                        <Button size="sm" variant="ghost" icon="code" data-testid="rules-view-code" aria-pressed={showCode} onClick={() => {
                            setShowCode(!showCode);
                            if (!showCode && mode === 'where' && rules) compile(rules).then(text => { setPreview(text); setError(undefined); }).catch(reason => setError(errorText(reason)));
                        }}>{t('editor.rules.viewCode')}</Button>
                        {mode === 'router' ? (
                            <Button size="sm" variant="ghost" icon="pencil" data-testid="rules-edit-code" onClick={() => write(undefined)}>{t('editor.rules.editCode')}</Button>
                        ) : null}
                    </div>
                    {error ? <p className="fs-field__error" role="alert" data-testid="rules-error">{error}</p> : null}
                    {showCode ? <div data-testid="rules-code"><CodeBox label={t('editor.rules.generated')} code={code} wrap /></div> : null}
                </>
            )}
        </div>
    );
}

function cleanRule(rule: Rule): Rule {
    if (NO_VALUE.has(rule.op)) {
        const { value: _drop, ...rest } = rule;
        return rest;
    }
    return rule;
}
