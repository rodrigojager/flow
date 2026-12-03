import type { FlowStudioDialogConfig } from '../types';
import { deriveChecks, readPointer, writePointer, type FlowDialogField } from './checks';

/**
 * Channel-neutral questions of a dialog, for the channels that ask one field at a time (Telegram, terminal).
 * Each question writes one data-model value; the answer they build is validated by the server like any other.
 */
export type FlowDialogQuestionKind = 'text' | 'multiline' | 'number' | 'confirm' | 'select' | 'multiselect' | 'slider' | 'datetime' | 'file';

export interface FlowDialogQuestion {
    /** Data-model key (the JSON pointer without its leading slash). */
    key: string;
    pointer: string;
    componentId: string;
    kind: FlowDialogQuestionKind;
    label: string;
    required: boolean;
    options?: Array<{ label: string; value: string }>;
    /** select and multiselect: the person may type a value instead of picking an option. */
    acceptTypedValue?: boolean;
    min?: number;
    max?: number;
    step?: number;
    minItems?: number;
    maxItems?: number;
    /** Value of the dialog's data model when it opened. */
    initial?: unknown;
}

export interface FlowDialogActionChoice {
    id: string;
    label: string;
    primary: boolean;
    skipValidation: boolean;
}

function kindOf(field: FlowDialogField): FlowDialogQuestionKind {
    switch (field.component) {
        case 'CheckBox': return 'confirm';
        case 'ChoicePicker': return field.multiple ? 'multiselect' : 'select';
        case 'Slider': return 'slider';
        case 'DateTimeInput': return 'datetime';
        case 'FileInput': return 'file';
        default: return field.numeric ? 'number' : field.multiline ? 'multiline' : 'text';
    }
}

/** One question per bound input, in surface order. */
export function toQuestions(dialog: Pick<FlowStudioDialogConfig, 'surface'>): FlowDialogQuestion[] {
    const dataModel = dialog.surface.dataModel || {};
    return deriveChecks(dialog.surface).map(field => {
        const initial = readPointer(dataModel, field.pointer);
        const question: FlowDialogQuestion = {
            key: field.key, pointer: field.pointer, componentId: field.id, kind: kindOf(field), label: field.label, required: field.required,
            ...(field.options ? { options: field.options } : {}),
            ...(field.acceptTypedValue !== undefined ? { acceptTypedValue: field.acceptTypedValue } : {}),
            ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
            ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
            ...(initial !== undefined ? { initial } : {})
        };
        if (field.type === 'number') {
            question.min = field.min;
            question.max = field.max;
            if (field.steps) question.step = ((field.max ?? 100) - (field.min ?? 0)) / field.steps;
        }
        return question;
    });
}

/** The dialog's actions as choices; the first `primary` action (else the first one) is the default. */
export function toActionChoices(dialog: Pick<FlowStudioDialogConfig, 'actions'>): FlowDialogActionChoice[] {
    return dialog.actions.map(action => ({ id: action.id, label: action.label, primary: action.style === 'primary', skipValidation: action.skipValidation === true }));
}

/** The data model the questions start from: the surface's `dataModel`, copied. */
export function initialDialogData(dialog: Pick<FlowStudioDialogConfig, 'surface'>): Record<string, unknown> {
    return JSON.parse(JSON.stringify(dialog.surface.dataModel || {})) as Record<string, unknown>;
}

/**
 * Writes one question's value into the data model in the shape the surface binds:
 * a ChoicePicker stores a list of option values (a single choice is a one-item list), a slider a number,
 * a yes/no a boolean, a date-time an ISO text; an empty text clears the value.
 */
export function applyQuestionAnswer(data: Record<string, unknown>, question: FlowDialogQuestion, value: unknown): Record<string, unknown> {
    let normalized: unknown = value;
    if (question.kind === 'select') normalized = value === undefined || value === null || value === '' ? [] : Array.isArray(value) ? value.map(String) : [String(value)];
    else if (question.kind === 'multiselect') normalized = Array.isArray(value) ? value.map(String) : [];
    else if (question.kind === 'confirm') normalized = value === true || value === 'true' || value === 'yes';
    else if (question.kind === 'slider') normalized = typeof value === 'number' ? value : Number(value);
    else if (question.kind === 'datetime' && typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value.trim());
        normalized = Number.isNaN(parsed) ? value.trim() : new Date(parsed).toISOString();
    } else if (typeof value === 'string') normalized = value;
    return writePointer(data, question.pointer, normalized);
}
