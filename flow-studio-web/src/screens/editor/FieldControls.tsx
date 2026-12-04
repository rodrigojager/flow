/**
 * Renders a list of `FieldSpec` against one object (a node, a tool, a dialog action) and reports the edited object.
 * Values are read and written by GraphSpec path; clearing an optional field removes it (and empty parents).
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Button, Chips, Field, MappingTable, Segmented, Toggle, type MappingRow } from '../../design';
import { t } from '../../i18n';
import { fieldLabelKey, type FieldSpec } from './fields';
import { RuleBuilder } from './RuleBuilder';
import { AgentToolsControl } from './AgentToolsControl';

export interface FieldEnvironment {
    /** Owner id used in undo coalescing keys (node id). */
    ownerId: string;
    nodes: Array<{ id: string; label: string }>;
    profiles: string[];
    /** Commits with an undo coalescing key. */
    commit(next: Record<string, unknown>, coalesce: string): void;
}

const EnvironmentContext = createContext<FieldEnvironment | undefined>(undefined);

export function FieldEnvironmentProvider({ value, children }: { value: FieldEnvironment; children: ReactNode }) {
    return <EnvironmentContext.Provider value={value}>{children}</EnvironmentContext.Provider>;
}

function useEnvironment(): FieldEnvironment {
    const value = useContext(EnvironmentContext);
    if (!value) throw new Error('FieldEnvironmentProvider is missing');
    return value;
}

type Bag = Record<string, unknown>;

export function getPath(target: unknown, path: string): unknown {
    return path.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Bag)[key] : undefined), target);
}

const isEmptyObject = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Bag).length === 0;

/** A copy of `target` with `path` set; `undefined` removes the key and any parent it leaves empty. */
export function setPath<T extends Bag>(target: T, path: string, value: unknown): T {
    const [head, ...rest] = path.split('.');
    const copy: Bag = { ...target };
    if (!rest.length) {
        if (value === undefined) delete copy[head];
        else copy[head] = value;
        return copy as T;
    }
    const child = copy[head] && typeof copy[head] === 'object' && !Array.isArray(copy[head]) ? (copy[head] as Bag) : {};
    const next = setPath(child, rest.join('.'), value);
    if (isEmptyObject(next) && value === undefined) delete copy[head];
    else copy[head] = next;
    return copy as T;
}

const textValue = (value: unknown) => (value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value));

export function JsonControl({ value, onChange, label, testId }: { value: unknown; onChange(value: unknown): void; label: string; testId: string }) {
    const serialized = value === undefined ? '' : JSON.stringify(value, null, 2);
    const [text, setText] = useState(serialized);
    const [error, setError] = useState<string>();
    useEffect(() => {
        setText(current => {
            try {
                if (current.trim() && JSON.stringify(JSON.parse(current)) === JSON.stringify(value)) return current;
            } catch {
                // An unparsable draft is replaced by the committed value.
            }
            return serialized;
        });
    }, [serialized, value]);
    return (
        <Field label={label} error={error}>
            <textarea
                className="fs-input mono fs-code"
                data-testid={testId}
                spellCheck={false}
                rows={6}
                value={text}
                onChange={event => {
                    setText(event.target.value);
                    if (!event.target.value.trim()) {
                        setError(undefined);
                        onChange(undefined);
                        return;
                    }
                    try {
                        onChange(JSON.parse(event.target.value));
                        setError(undefined);
                    } catch {
                        setError(t('editor.inspector.jsonInvalid'));
                    }
                }}
            />
        </Field>
    );
}

function MapControl({ value, onChange, label, testId }: { value: unknown; onChange(value: Record<string, string> | undefined): void; label: string; testId: string }) {
    const toRows = (input: unknown): MappingRow[] => Object.entries((input as Record<string, unknown>) ?? {}).map(([key, item]) => ({ key, value: textValue(item) }));
    const [rows, setRows] = useState<MappingRow[]>(() => toRows(value));
    useEffect(() => {
        setRows(current => {
            const committed = Object.fromEntries(current.filter(row => row.key.trim()).map(row => [row.key.trim(), row.value]));
            return JSON.stringify(committed) === JSON.stringify(value ?? {}) ? current : toRows(value);
        });
    }, [value]);
    return (
        <div className="fs-ifield" data-testid={testId} role="group" aria-label={label}>
            <span className="fs-field__label">{label}</span>
            <MappingTable
                rows={rows}
                label={label}
                keyLabel={t('editor.inspector.mapKey')}
                valueLabel={t('editor.inspector.mapValue')}
                addLabel={t('editor.inspector.mapAdd')}
                removeLabel={t('editor.inspector.mapRemove')}
                onChange={next => {
                    setRows(next);
                    const entries = next.filter(row => row.key.trim()).map(row => [row.key.trim(), row.value]);
                    onChange(entries.length ? Object.fromEntries(entries) : undefined);
                }}
            />
        </div>
    );
}

function ObjectsControl({ spec, value, onChange, label, testId, scope }: { spec: Extract<FieldSpec, { kind: 'objects' }>; value: unknown; onChange(value: unknown[] | undefined, path?: string): void; label: string; testId: string; scope: string }) {
    const items = Array.isArray(value) ? (value as Bag[]) : [];
    return (
        <div className="fs-ifield fs-objects" data-testid={testId} role="group" aria-label={label}>
            <span className="fs-field__label">{label}</span>
            {items.map((entry, index) => (
                <div key={index} className="fs-objects__item" data-testid={`${testId}-${index}`}>
                    <FieldList
                        specs={spec.fields}
                        target={entry}
                        item={spec.item}
                        scope={`${scope}.${index}`}
                        onChange={(next, path) => onChange(items.map((current, at) => (at === index ? next : current)), path)}
                    />
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => {
                        const rest = items.filter((_, at) => at !== index);
                        onChange(rest.length ? rest : undefined);
                    }}>
                        {t('editor.inspector.removeItem')}
                    </Button>
                </div>
            ))}
            <Button size="sm" icon="plus" onClick={() => onChange([...items, spec.create(items.length)])}>{t('editor.inspector.addItem', { item: t(`editor.fields.${spec.item}`) })}</Button>
        </div>
    );
}

/**
 * The choice inputs of a dialog surface with their "Accept a typed value" switch: on by default (no property),
 * switching it off writes `acceptTypedValue: false` on that component, switching it on removes the property.
 */
function ChoiceInputsControl({ value, onChange, label, testId }: { value: unknown; onChange(value: unknown): void; label: string; testId: string }) {
    const surface = value && typeof value === 'object' && !Array.isArray(value) ? (value as Bag) : {};
    const components = Array.isArray(surface.components) ? (surface.components as unknown[]) : [];
    const pickers = components.filter((component): component is Bag => Boolean(component) && typeof component === 'object' && (component as Bag).component === 'ChoicePicker');
    const setAccept = (target: Bag, accept: boolean) => {
        const next = components.map(component => {
            if (component !== target) return component;
            const { acceptTypedValue: _previous, ...rest } = component as Bag;
            return accept ? rest : { ...rest, acceptTypedValue: false };
        });
        onChange({ ...surface, components: next });
    };
    return (
        <div className="fs-ifield" data-testid={testId} role="group" aria-label={label}>
            <span className="fs-field__label">{label}</span>
            {pickers.length ? pickers.map((picker, index) => {
                const id = typeof picker.id === 'string' ? picker.id : String(index);
                const name = typeof picker.label === 'string' && picker.label ? picker.label : id;
                return (
                    <div key={`${id}-${index}`} className="fs-ifield" data-testid={`choice-input-${id}`}>
                        <span className="fs-field__label">{name}</span>
                        <Toggle checked={picker.acceptTypedValue !== false} onChange={checked => setAccept(picker, checked)}>{t('editor.inspector.acceptTypedValue')}</Toggle>
                    </div>
                );
            }) : <span className="fs-field__help">{t('editor.inspector.noChoiceInputs')}</span>}
        </div>
    );
}

function Control({ spec, target, item, scope, onChange }: { spec: Exclude<FieldSpec, { kind: 'section' }>; target: Bag; item?: string; scope: string; onChange(next: Bag, path: string): void }) {
    const env = useEnvironment();
    const key = fieldLabelKey(spec, item);
    const label = t(`editor.fields.${key}`);
    const testId = `field-${key}`;
    const value = getPath(target, spec.path);
    const set = (next: unknown, path = scope) => onChange(setPath(target, spec.path, next), path);
    const optional = (next: string) => (next === '' && !('required' in spec && spec.required) ? undefined : next);

    switch (spec.kind) {
        case 'text':
            return <Field label={label}><input className="fs-input" data-testid={testId} value={textValue(value)} onChange={event => set(optional(event.target.value))} /></Field>;
        case 'textarea':
            return <Field label={label}><textarea className="fs-input" data-testid={testId} rows={4} value={textValue(value)} onChange={event => set(optional(event.target.value))} /></Field>;
        case 'code':
            return <Field label={label}><textarea className="fs-input mono fs-code" data-testid={testId} spellCheck={false} rows={3} value={textValue(value)} onChange={event => set(optional(event.target.value))} /></Field>;
        case 'number':
            return (
                <Field label={label}>
                    <input className="fs-input" data-testid={testId} type="number" inputMode="decimal" value={typeof value === 'number' ? String(value) : ''} onChange={event => {
                        const number = Number(event.target.value);
                        set(event.target.value === '' || !Number.isFinite(number) ? undefined : number);
                    }} />
                </Field>
            );
        case 'toggle':
            return <div className="fs-ifield" data-testid={testId}><Toggle checked={value === true} onChange={checked => set(checked)}>{label}</Toggle></div>;
        case 'list':
            return (
                <Field label={label} help={t('editor.inspector.onePerLine')}>
                    <textarea className="fs-input mono" data-testid={testId} rows={3} spellCheck={false} value={Array.isArray(value) ? value.join('\n') : ''} onChange={event => {
                        const lines = event.target.value.split('\n');
                        set(lines.length === 1 && !lines[0] ? undefined : lines.map(line => line.trimEnd()).filter((line, index, all) => line || index < all.length - 1));
                    }} />
                </Field>
            );
        case 'select':
            return (
                <Field label={label}>
                    <select className="fs-input" data-testid={testId} value={textValue(value)} onChange={event => set(event.target.value || undefined)}>
                        {spec.optional || value === undefined ? <option value="">{t('editor.inspector.unset')}</option> : null}
                        {spec.options.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </Field>
            );
        case 'segmented': {
            const options = [...(spec.optional ? [{ value: '', label: t('editor.inspector.unset') }] : []), ...spec.options.map(option => ({ value: option, label: option }))];
            return (
                <div className="fs-ifield">
                    <span className="fs-field__label">{label}</span>
                    <Segmented label={label} testId={testId} value={textValue(value)} options={options} onChange={next => set(next || undefined)} />
                </div>
            );
        }
        case 'chips':
            return (
                <div className="fs-ifield" data-testid={testId}>
                    <span className="fs-field__label">{label}</span>
                    <Chips label={label} options={spec.options.map(option => ({ value: option, label: option }))} selected={Array.isArray(value) ? (value as string[]) : []} onChange={next => set(next.length ? next : undefined)} />
                </div>
            );
        case 'map':
            return <MapControl label={label} testId={testId} value={value} onChange={set} />;
        case 'json':
            return <JsonControl label={label} testId={testId} value={value} onChange={set} />;
        case 'node':
            return (
                <Field label={label}>
                    <select className="fs-input" data-testid={testId} value={textValue(value)} onChange={event => set(event.target.value || undefined)}>
                        <option value="">{t('editor.inspector.noNode')}</option>
                        {typeof value === 'string' && value && !env.nodes.some(node => node.id === value) ? <option value={value}>{value}</option> : null}
                        {env.nodes.map(node => <option key={node.id} value={node.id}>{node.label} ({node.id})</option>)}
                    </select>
                </Field>
            );
        case 'nodes':
            return (
                <div className="fs-ifield" data-testid={testId}>
                    <span className="fs-field__label">{label}</span>
                    <Chips label={label} options={env.nodes.map(node => ({ value: node.id, label: node.label || node.id }))} selected={Array.isArray(value) ? (value as string[]) : []} onChange={set} />
                </div>
            );
        case 'profile': {
            const options = [...new Set([...env.profiles, ...(typeof value === 'string' && value ? [value] : [])])];
            return (
                <Field label={label}>
                    <select className="fs-input" data-testid={testId} value={textValue(value)} onChange={event => set(event.target.value || undefined)}>
                        <option value="">{t('editor.inspector.unset')}</option>
                        {options.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>
                </Field>
            );
        }
        case 'objects':
            return <ObjectsControl spec={spec} label={label} testId={testId} scope={scope} value={value} onChange={(next, path) => set(next, path ?? scope)} />;
        case 'choiceInputs':
            return <ChoiceInputsControl label={label} testId={testId} value={value} onChange={set} />;
        case 'agentTools':
            return <AgentToolsControl testId={testId} value={value} onChange={set} />;
        case 'rules':
            return <RuleBuilder mode={spec.mode} target={target} path={spec.path} label={label} onChange={next => onChange(next, scope)} />;
    }
}

export interface FieldListProps {
    specs: FieldSpec[];
    target: Bag;
    /** `path` is the edited field's path inside the node (undo coalescing key). */
    onChange(next: Bag, path: string): void;
    /** Item name inside an object list (label prefix). */
    item?: string;
    /** Path prefix of `target` inside the node, for undo coalescing. */
    scope?: string;
}

export function FieldList({ specs, target, onChange, item, scope = '' }: FieldListProps) {
    return (
        <div className="fs-fields">
            {specs.map((spec, index) =>
                spec.kind === 'section' ? (
                    <h3 key={`section-${spec.label}-${index}`} className="fs-label fs-isection">{t(`editor.sections.${spec.label}`)}</h3>
                ) : (
                    <Control key={`${spec.path}-${index}`} spec={spec} target={target} item={item} scope={scope ? `${scope}.${spec.path}` : spec.path} onChange={onChange} />
                )
            )}
        </div>
    );
}

/** Wraps `FieldList` for a whole node: each change commits with a coalescing key per field. */
export function NodeFieldList({ specs, node }: { specs: FieldSpec[]; node: Bag }) {
    const env = useEnvironment();
    return <FieldList specs={specs} target={node} onChange={(next, path) => env.commit(next, `${env.ownerId}:${path}`)} />;
}
