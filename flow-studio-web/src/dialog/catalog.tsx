/**
 * The Flow dialog catalog (ADR-0003): the pinned A2UI v1.0 basic component APIs (spike S5) rendered by
 * Studio-styled React components, plus Flow's `FileInput` and the `maxItems` / `minItems` check functions the
 * server also runs (`flow-studio-shared/src/dialog/checks.ts`).
 *
 * Every input reports its check state to the nearest `DialogValidityContext`, so `DialogView` can disable the
 * actions that validate while a check fails. Errors show once the person touched the field.
 */
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { Catalog, createFunctionImplementation, sanitizeMediaUrl, spec } from '@a2ui/web_core';
import { CheckRuleSchema, DynamicStringSchema } from '@a2ui/web_core/v1_0';
import {
    CardApi,
    CheckBoxApi,
    ChoicePickerApi,
    ColumnApi,
    createBasicCatalogFunctions,
    DateTimeInputApi,
    DividerApi,
    ImageApi,
    RowApi,
    SliderApi,
    TextApi,
    TextFieldApi
} from '@a2ui/web_core/catalogs/basic/v1';
import { createComponentImplementation } from '@a2ui/react';
import { t } from '../i18n';

export const FLOW_CATALOG_ID = 'https://flow.local/catalogs/dialog/v1.json';

/** Collects the check state of every input of one rendered surface. */
export interface DialogValidity {
    report(key: string, valid: boolean): void;
}

export const DialogValidityContext = createContext<DialogValidity | undefined>(undefined);

interface CheckState {
    isValid?: boolean;
    validationErrors?: string[];
}

/** Reports the field's check state and tells whether its errors may show (after the first change). */
function useFieldChecks(state: CheckState): { touched: boolean; touch(): void; errors: string[] } {
    const key = useId();
    const validity = useContext(DialogValidityContext);
    const [touched, setTouched] = useState(false);
    const valid = state.isValid !== false;
    useEffect(() => {
        validity?.report(key, valid);
    }, [validity, key, valid]);
    useEffect(() => () => validity?.report(key, true), [validity, key]);
    return { touched, touch: () => setTouched(true), errors: touched && !valid ? state.validationErrors ?? [] : [] };
}

function FieldFrame({ label, errors, errorsRef, children, group }: {
    label?: string;
    errors: string[];
    errorsRef?: (element: Element | null) => void;
    children: ReactNode;
    group?: boolean;
}) {
    const Tag = group ? 'fieldset' : 'div';
    return (
        <Tag className={`fs-dlg-field${errors.length ? ' is-invalid' : ''}`}>
            {label ? (group ? <legend className="fs-dlg-field__label">{label}</legend> : <span className="fs-dlg-field__label">{label}</span>) : null}
            {children}
            <div className="fs-dlg-field__error" ref={errorsRef} aria-live="polite">{errors.join(' ')}</div>
        </Tag>
    );
}

type ChildRef = string | { id: string; basePath?: string };

function renderChildren(children: unknown, buildChild: (id: string, basePath?: string) => ReactNode): ReactNode[] {
    if (!Array.isArray(children)) return [];
    return (children as ChildRef[]).map(child => (typeof child === 'string' ? buildChild(child) : buildChild(child.id, child.basePath)));
}

const Column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
    <div className="fs-dlg-column">{renderChildren(props.children, buildChild)}</div>
));

const Row = createComponentImplementation(RowApi, ({ props, buildChild }) => (
    <div className="fs-dlg-row">{renderChildren(props.children, buildChild)}</div>
));

const Card = createComponentImplementation(CardApi, ({ props, buildChild }) => (
    <section className="fs-dlg-card">{typeof props.child === 'string' ? buildChild(props.child) : null}</section>
));

const Text = createComponentImplementation(TextApi, ({ props }) => (
    <p className={`fs-dlg-text fs-dlg-text--${props.variant ?? 'body'}`}>{props.text}</p>
));

const Image = createComponentImplementation(ImageApi, ({ props }) => {
    const url = typeof props.url === 'string' ? sanitizeMediaUrl(props.url) : undefined;
    return url ? <img className="fs-dlg-image" src={url} alt={props.description ?? ''} /> : null;
});

const Divider = createComponentImplementation(DividerApi, () => <hr className="fs-dlg-divider" />);

const TextField = createComponentImplementation(TextFieldApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    const id = useId();
    const common = {
        id,
        ref: accessibilityRef,
        className: 'fs-input',
        placeholder: props.placeholder ?? '',
        value: String(props.value ?? ''),
        onBlur: checks.touch
    };
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-field__label" htmlFor={id}>{props.label}</label>
            {props.variant === 'longText'
                ? <textarea {...common} rows={4} onChange={event => { checks.touch(); props.setValue(event.target.value); }} />
                : (
                    <input
                        {...common}
                        type={props.variant === 'obscured' ? 'password' : props.variant === 'number' ? 'number' : 'text'}
                        onChange={event => { checks.touch(); props.setValue(event.target.value); }}
                    />
                )}
        </FieldFrame>
    );
});

const CheckBox = createComponentImplementation(CheckBoxApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-check">
                <input ref={accessibilityRef} type="checkbox" checked={Boolean(props.value)} onChange={event => { checks.touch(); props.setValue(event.target.checked); }} />
                <span>{props.label}</span>
            </label>
        </FieldFrame>
    );
});

/** Longest typed value the server accepts (`DIALOG_TYPED_VALUE_MAX_LENGTH` of the shared dialog checks). */
export const TYPED_VALUE_MAX_LENGTH = 200;
/** A multiple-choice input with at least this many options shows the select-all control. */
export const SELECT_ALL_MIN_OPTIONS = 3;

/**
 * Flow's ChoicePicker API: the pinned A2UI `ChoicePicker` plus one Flow property, `acceptTypedValue` (absent means
 * true), which offers "Other" and a text box. Values stay plain strings; the server marks the typed ones.
 */
export const FlowChoicePickerApi = {
    name: 'ChoicePicker',
    schema: spec(ChoicePickerApi.schema.extend({ acceptTypedValue: z.boolean().optional() }), { mixins: ['Checkable'] })
};

/** True while every listed option is marked. */
export function allSelected(options: readonly string[], value: readonly string[]): boolean {
    return options.length > 0 && options.every(option => value.includes(option));
}

/** Select-all: marks every option when not all are marked, otherwise clears them (typed values stay). */
export function toggleAllOptions(options: readonly string[], value: readonly string[]): string[] {
    if (allSelected(options, value)) return value.filter(item => !options.includes(item));
    return [...options, ...value.filter(item => !options.includes(item))];
}

/** The slider value nearest to `raw` inside the limits and on a step; undefined when `raw` is not a number. */
export function clampSliderValue(raw: number, min: number, max: number, steps?: number): number | undefined {
    if (!Number.isFinite(raw)) return undefined;
    const bounded = Math.min(max, Math.max(min, raw));
    if (!steps || steps <= 0 || max <= min) return bounded;
    const size = (max - min) / steps;
    // The small offset rounds halves up despite binary fractions (0.35 / 0.1 is 3.4999…).
    return Number(Math.min(max, min + Math.round((bounded - min) / size + 1e-9) * size).toFixed(10));
}

const ChoicePicker = createComponentImplementation(FlowChoicePickerApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    const otherId = useId();
    const multiple = props.variant !== 'mutuallyExclusive';
    const value: string[] = Array.isArray(props.value) ? props.value.map(String) : [];
    const options = (props.options ?? []).map(option => option.value);
    const typed = value.filter(item => !options.includes(item));
    const acceptsTyped = props.acceptTypedValue !== false;
    const [otherOpen, setOtherOpen] = useState(typed.length > 0);
    const [otherText, setOtherText] = useState(typed[0] ?? '');
    const showOther = acceptsTyped && otherOpen;
    const listed = value.filter(item => options.includes(item));
    const update = (next: string[]) => { checks.touch(); props.setValue(next); };
    const pick = (option: string) => {
        if (multiple) update(value.includes(option) ? value.filter(item => item !== option) : [...value, option]);
        else {
            setOtherOpen(false);
            update([option]);
        }
    };
    const toggleOther = () => {
        if (otherOpen && multiple) {
            setOtherOpen(false);
            update(listed);
            return;
        }
        setOtherOpen(true);
        const text = otherText.trim() ? [otherText] : [];
        update(multiple ? [...listed, ...text] : text);
    };
    const typeOther = (text: string) => {
        setOtherText(text);
        const entry = text ? [text] : [];
        update(multiple ? [...listed, ...entry] : entry);
    };
    const chip = (key: string, on: boolean, label: string, onClick: () => void, extra: Record<string, unknown> = {}) => (
        <button type="button" key={key} role={multiple ? 'checkbox' : 'radio'} aria-checked={on} className={`fs-dlg-chip${on ? ' is-on' : ''}`} onClick={onClick} {...extra}>
            {label}
        </button>
    );
    const everything = allSelected(options, value);
    return (
        <FieldFrame label={props.label} errors={checks.errors} errorsRef={validationErrorsRef} group>
            {multiple && options.length >= SELECT_ALL_MIN_OPTIONS ? (
                <label className="fs-dlg-check fs-dlg-selectall">
                    <input type="checkbox" checked={everything} onChange={() => update(toggleAllOptions(options, value))} />
                    <span>{t('dialog.input.selectAll')}</span>
                </label>
            ) : null}
            <div className="fs-dlg-chips" role={multiple ? 'group' : 'radiogroup'} aria-label={props.label} ref={accessibilityRef}>
                {(props.options ?? []).map(option => chip(option.value, value.includes(option.value), option.label, () => pick(option.value)))}
                {acceptsTyped ? chip('\u0000other', showOther, t('dialog.input.other'), toggleOther, { ...(showOther ? { 'aria-controls': otherId } : {}), 'data-other': '' }) : null}
            </div>
            {showOther ? (
                <input
                    id={otherId}
                    className="fs-input fs-dlg-other"
                    type="text"
                    maxLength={TYPED_VALUE_MAX_LENGTH}
                    aria-label={t('dialog.input.otherLabel', { label: props.label ?? '' })}
                    placeholder={t('dialog.input.otherPlaceholder')}
                    value={otherText}
                    onBlur={checks.touch}
                    onChange={event => typeOther(event.target.value)}
                />
            ) : null}
        </FieldFrame>
    );
});

const Slider = createComponentImplementation(SliderApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    const id = useId();
    const min = props.min ?? 0;
    const max = props.max;
    const step = props.steps ? (max - min) / props.steps : 'any';
    const current = typeof props.value === 'number' ? props.value : min;
    // The number box keeps what is being typed and commits it once it is inside the limits and on a step; leaving
    // the box (or Enter) commits the nearest valid value.
    const [draft, setDraft] = useState<string>();
    const commit = (text: string) => {
        const next = text.trim() === '' ? undefined : clampSliderValue(Number(text), min, max, props.steps);
        if (next !== undefined) { checks.touch(); props.setValue(next); }
        setDraft(undefined);
    };
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-field__label" htmlFor={id}>{props.label ?? ''} <output className="mono">{current}</output></label>
            <div className="fs-dlg-slider-row">
                <input
                    id={id}
                    ref={accessibilityRef}
                    className="fs-dlg-slider"
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={current}
                    onChange={event => { checks.touch(); setDraft(undefined); props.setValue(Number(event.target.value)); }}
                />
                <input
                    className="fs-input mono fs-dlg-slider__number"
                    type="number"
                    min={min}
                    max={max}
                    step={step}
                    aria-label={t('dialog.input.sliderNumber')}
                    value={draft ?? String(current)}
                    onChange={event => {
                        const text = event.target.value;
                        setDraft(text);
                        const parsed = Number(text);
                        if (text.trim() !== '' && clampSliderValue(parsed, min, max, props.steps) === parsed) { checks.touch(); props.setValue(parsed); }
                    }}
                    onBlur={event => commit(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Enter') commit((event.target as HTMLInputElement).value); }}
                />
            </div>
        </FieldFrame>
    );
});

/** The data model holds ISO 8601 UTC; the native control shows local time. */
function toLocalInput(value: unknown, type: 'date' | 'time' | 'datetime-local'): string {
    if (typeof value !== 'string' || !value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString();
    return type === 'date' ? local.slice(0, 10) : type === 'time' ? local.slice(11, 16) : local.slice(0, 16);
}

function fromLocalInput(text: string, type: 'date' | 'time' | 'datetime-local'): string {
    if (!text) return '';
    if (type === 'time') {
        const today = new Date();
        const [hours, minutes] = text.split(':').map(Number);
        today.setHours(hours, minutes, 0, 0);
        return today.toISOString();
    }
    const date = new Date(type === 'date' ? `${text}T00:00` : text);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

const DateTimeInput = createComponentImplementation(DateTimeInputApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    const id = useId();
    const type = props.enableDate === false ? 'time' : props.enableTime === false ? 'date' : 'datetime-local';
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-field__label" htmlFor={id}>{props.label ?? ''}</label>
            <input
                id={id}
                ref={accessibilityRef}
                className="fs-input"
                type={type}
                value={toLocalInput(props.value, type)}
                onBlur={checks.touch}
                onChange={event => { checks.touch(); props.setValue(fromLocalInput(event.target.value, type)); }}
            />
        </FieldFrame>
    );
});

/** Flow's file input: the answer holds a path inside the workspace (the server reads it from there). */
export const FileInputApi = {
    name: 'FileInput',
    schema: spec(z.object({
        '@checks': z.array(CheckRuleSchema).optional(),
        label: DynamicStringSchema,
        value: DynamicStringSchema,
        placeholder: DynamicStringSchema.optional(),
        accept: z.string().optional(),
        weight: z.number().optional()
    }).strict(), { mixins: ['Checkable'] })
};

const FileInput = createComponentImplementation(FileInputApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props as CheckState);
    const id = useId();
    const resolved = props as { label?: string; value?: string; placeholder?: string; setValue(value: string): void };
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-field__label" htmlFor={id}>{resolved.label}</label>
            <input
                id={id}
                ref={accessibilityRef}
                className="fs-input mono"
                type="text"
                placeholder={resolved.placeholder || t('dialog.view.filePlaceholder')}
                value={String(resolved.value ?? '')}
                onBlur={checks.touch}
                onChange={event => { checks.touch(); resolved.setValue(event.target.value); }}
            />
        </FieldFrame>
    );
});

// Flow's list checks, missing from the basic catalog (its `length` is for text); the server runs the same ones.
const MaxItems = createFunctionImplementation(
    { name: 'maxItems', returnType: 'boolean', schema: z.object({ value: z.any(), max: z.number().int().min(0) }) },
    args => args.value === undefined || args.value === null || args.value === '' || (Array.isArray(args.value) && args.value.length <= args.max)
);
const MinItems = createFunctionImplementation(
    { name: 'minItems', returnType: 'boolean', schema: z.object({ value: z.any(), min: z.number().int().min(0) }) },
    args => (Array.isArray(args.value) ? args.value.length >= args.min : args.min === 0)
);

export const flowDialogCatalog = new Catalog(
    FLOW_CATALOG_ID,
    '1.0',
    [Text, Image, Column, Row, Card, Divider, TextField, CheckBox, ChoicePicker, Slider, DateTimeInput, FileInput],
    [...createBasicCatalogFunctions(), MaxItems, MinItems]
);
