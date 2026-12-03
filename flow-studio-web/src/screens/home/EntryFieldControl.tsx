import { Chips, Field, Toggle } from '../../design';
import { t } from '../../i18n';
import type { EntryField } from './entry-fields';

/** The value a control holds while the user edits it: text for inputs, a boolean for switches, a list for multiselects. */
export type FieldDraft = string | boolean | string[];

/** The editing value of a field from a stored value (default or preset). */
export function draftOf(field: EntryField, value: unknown): FieldDraft {
    if (field.widget === 'boolean') return value === true;
    if (field.widget === 'multiselect') return Array.isArray(value) ? value.map(String) : [];
    if (value === undefined || value === null) return '';
    if (field.widget === 'date-time' && typeof value === 'string') {
        const date = new Date(value);
        if (!Number.isNaN(date.getTime())) {
            const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
            return local.toISOString().slice(0, 16);
        }
    }
    return String(value);
}

/** The input value of a field from its editing value; undefined when left empty. */
export function valueOf(field: EntryField, draft: FieldDraft): unknown {
    if (field.widget === 'boolean') return draft === true;
    if (field.widget === 'multiselect') return Array.isArray(draft) && draft.length ? draft : undefined;
    const text = typeof draft === 'string' ? draft : '';
    if (!text.trim()) return undefined;
    if (field.widget === 'number' || field.widget === 'integer') return Number(text);
    if (field.widget === 'date-time') {
        const date = new Date(text);
        return Number.isNaN(date.getTime()) ? text : date.toISOString();
    }
    return text;
}

const INPUT_TYPE: Partial<Record<EntryField['widget'], string>> = { date: 'date', 'date-time': 'datetime-local', uri: 'url', number: 'number', integer: 'number' };

export interface EntryFieldControlProps {
    field: EntryField;
    draft: FieldDraft;
    error?: string;
    onChange(draft: FieldDraft): void;
}

/** One declared Entry field as a labelled control. */
export function EntryFieldControl({ field, draft, error, onChange }: EntryFieldControlProps) {
    const label = field.required ? t('home.run.requiredLabel', { label: field.label }) : field.label;
    if (field.widget === 'boolean') {
        return (
            <div className="fs-field" data-field={field.name}>
                <Toggle checked={draft === true} onChange={onChange}>{label}</Toggle>
                {field.help ? <div className="fs-field__help">{field.help}</div> : null}
                {error ? <div className="fs-field__error" role="alert">{error}</div> : null}
            </div>
        );
    }
    if (field.widget === 'multiselect') {
        return (
            <div className="fs-field" data-field={field.name}>
                <span className="fs-field__label">{label}</span>
                <Chips label={field.label} options={field.options.map(option => ({ value: option, label: option }))} selected={Array.isArray(draft) ? draft : []} onChange={onChange} />
                {field.help ? <div className="fs-field__help">{field.help}</div> : null}
                {error ? <div className="fs-field__error" role="alert">{error}</div> : null}
            </div>
        );
    }
    const text = typeof draft === 'string' ? draft : '';
    const help = field.widget === 'file' ? field.help ?? t('home.run.fileHelp') : field.help;
    let control;
    if (field.widget === 'select') {
        control = (
            <select className="fs-input" name={field.name} value={text} onChange={event => onChange(event.target.value)}>
                <option value="">{t('home.run.choose')}</option>
                {field.options.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
        );
    } else if (field.widget === 'textarea') {
        control = <textarea className="fs-input fs-home-textarea" name={field.name} rows={4} value={text} onChange={event => onChange(event.target.value)} />;
    } else {
        control = (
            <input
                className="fs-input"
                name={field.name}
                type={INPUT_TYPE[field.widget] ?? 'text'}
                step={field.widget === 'integer' ? 1 : field.widget === 'number' ? 'any' : undefined}
                placeholder={field.widget === 'file' ? t('home.run.filePlaceholder') : undefined}
                value={text}
                onChange={event => onChange(event.target.value)}
            />
        );
    }
    return (
        <div data-field={field.name}>
            <Field label={label} help={help} error={error}>{control}</Field>
        </div>
    );
}
