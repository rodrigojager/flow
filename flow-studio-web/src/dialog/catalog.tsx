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

const ChoicePicker = createComponentImplementation(ChoicePickerApi, ({ props, accessibilityRef, validationErrorsRef }) => {
    const checks = useFieldChecks(props);
    const multiple = props.variant !== 'mutuallyExclusive';
    const value: string[] = Array.isArray(props.value) ? props.value.map(String) : [];
    const pick = (option: string) => {
        checks.touch();
        props.setValue(multiple ? (value.includes(option) ? value.filter(item => item !== option) : [...value, option]) : [option]);
    };
    return (
        <FieldFrame label={props.label} errors={checks.errors} errorsRef={validationErrorsRef} group>
            <div className="fs-dlg-chips" role={multiple ? 'group' : 'radiogroup'} aria-label={props.label} ref={accessibilityRef}>
                {(props.options ?? []).map(option => {
                    const on = value.includes(option.value);
                    return (
                        <button
                            type="button"
                            key={option.value}
                            role={multiple ? 'checkbox' : 'radio'}
                            aria-checked={on}
                            className={`fs-dlg-chip${on ? ' is-on' : ''}`}
                            onClick={() => pick(option.value)}
                        >
                            {option.label}
                        </button>
                    );
                })}
            </div>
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
    return (
        <FieldFrame errors={checks.errors} errorsRef={validationErrorsRef}>
            <label className="fs-dlg-field__label" htmlFor={id}>{props.label ?? ''} <output className="mono">{current}</output></label>
            <input
                id={id}
                ref={accessibilityRef}
                className="fs-dlg-slider"
                type="range"
                min={min}
                max={max}
                step={step}
                value={current}
                onChange={event => { checks.touch(); props.setValue(Number(event.target.value)); }}
            />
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
