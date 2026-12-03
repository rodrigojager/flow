import {
    applyQuestionAnswer, initialDialogData, readPointer, t, toActionChoices, toQuestions, validateDialogAnswer,
    type FlowDialogQuestion, type FlowStudioInputField
} from '@cybervinci/flow-shared';
import { askFields, type FlowFieldAsker } from '../input/prompts';
import type { FlowOpenDialog } from './answer';

/** Field name of the action question; data-model keys never start with "__". */
const ACTION_FIELD = '__action';
const MAX_ROUNDS = 5;

let asker: FlowFieldAsker = askFields;

/** Replaces the terminal asker (tests drive the questions without a terminal); no argument restores `askFields`. */
export function setDialogAsker(next?: FlowFieldAsker): void {
    asker = next || askFields;
}

function fieldOf(question: FlowDialogQuestion): FlowStudioInputField {
    const initial = question.initial;
    const base = { name: question.key, required: question.required, hasDefault: initial !== undefined };
    const title = question.label;
    switch (question.kind) {
        case 'confirm':
            return { ...base, widget: 'boolean', schema: { type: 'boolean', title, ...(typeof initial === 'boolean' ? { default: initial } : {}) } };
        case 'select': {
            const first = Array.isArray(initial) ? initial[0] : undefined;
            return { ...base, widget: 'select', schema: { type: 'string', title, enum: (question.options || []).map(option => option.value), ...(first !== undefined ? { default: first } : {}) } };
        }
        case 'multiselect':
            return { ...base, widget: 'multiselect', schema: { type: 'array', title, items: { enum: (question.options || []).map(option => option.value) }, ...(Array.isArray(initial) && initial.length ? { default: initial } : {}) } };
        case 'slider':
        case 'number':
            return { ...base, widget: 'number', schema: { type: 'number', title, ...(question.min !== undefined ? { description: `${question.min}-${question.max}` } : {}), ...(typeof initial === 'number' || (typeof initial === 'string' && initial) ? { default: initial } : {}) } };
        case 'multiline':
            return { ...base, widget: 'textarea', schema: { type: 'string', title, ...(typeof initial === 'string' && initial ? { default: initial } : {}) } };
        case 'datetime':
            return { ...base, widget: 'date-time', schema: { type: 'string', format: 'date-time', title, ...(typeof initial === 'string' && initial ? { default: initial } : {}) } };
        case 'file':
            return { ...base, widget: 'file', schema: { type: 'string', title } };
        default:
            return { ...base, widget: 'text', schema: { type: 'string', title, ...(typeof initial === 'string' && initial ? { default: initial } : {}) } };
    }
}

/** Option labels, as a hint, when they differ from the option values the prompt shows. */
function hintOf(question: FlowDialogQuestion): string | undefined {
    const labelled = (question.options || []).filter(option => option.label !== option.value);
    return labelled.length ? labelled.map(option => `${option.value} = ${option.label}`).join(', ') : undefined;
}

/**
 * Asks an open dialog in the terminal: its viewers' text, one question per field, then the action. The answer is
 * checked with the server's own validation; fields with errors are asked again (up to five rounds).
 */
export async function askDialogInTerminal(open: FlowOpenDialog, write: (line: string) => void = line => process.stderr.write(`${line}\n`)): Promise<{ action: string; data: Record<string, unknown> }> {
    const dialog = open.dialog;
    write(`\n${dialog.title}`);
    if (dialog.message) write(dialog.message);
    for (const viewer of open.show) {
        if (typeof viewer.text === 'string' && viewer.text) write(`\n${viewer.title ? `${viewer.title}\n` : ''}${viewer.text}`);
        else if (viewer.data !== undefined) write(`\n${viewer.title ? `${viewer.title}\n` : ''}${JSON.stringify(viewer.data, null, 2)}`);
        else write(t('dialog.telegram.onComputer', { what: viewer.title || viewer.kind }));
    }
    const questions = toQuestions(dialog);
    const actions = toActionChoices(dialog);
    const actionField: FlowStudioInputField = {
        name: ACTION_FIELD, required: true, hasDefault: true, widget: 'select',
        schema: { type: 'string', title: t('dialog.terminal.action'), enum: actions.map(action => action.id), default: (actions.find(action => action.primary) || actions[0]).id }
    };
    const actionHint = actions.filter(action => action.label !== action.id).map(action => `${action.id} = ${action.label}`).join(', ');
    let data = initialDialogData(dialog);
    let pending = questions;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
        const hints: Record<string, string> = actionHint ? { [ACTION_FIELD]: actionHint } : {};
        for (const question of pending) {
            const hint = hintOf(question);
            if (hint) hints[question.key] = hint;
        }
        const values = await asker([...pending.map(fieldOf), actionField], hints);
        for (const question of pending) {
            if (values[question.key] !== undefined) data = applyQuestionAnswer(data, question, values[question.key]);
        }
        const action = String(values[ACTION_FIELD] ?? actionField.schema.default);
        const validation = validateDialogAnswer(open.config, { action, data });
        if (validation.valid) return { action, data };
        write(t('dialog.terminal.invalid'));
        for (const error of validation.errors) write(`- ${error.message}`);
        const failed = new Set(validation.errors.map(error => error.field));
        pending = questions.filter(question => failed.has(question.key) || failed.has(question.key.split('/')[0]));
        if (!pending.length) pending = questions;
        for (const question of pending) question.initial = readPointer(data, question.pointer);
    }
    throw new Error(t('dialog.terminal.tooManyAttempts'));
}
