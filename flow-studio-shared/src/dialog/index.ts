import { registerMessages, t } from '../i18n';
import type { FlowStudioDialogAction, FlowStudioDialogAnswer, FlowStudioDialogConfig } from '../types';
import { deriveChecks, DIALOG_TYPED_VALUE_MAX_LENGTH, evaluateCheck, FlowDialogSurfaceError, readPointer, type FlowDialogField, type FlowDialogFieldError } from './checks';

registerMessages('dialog', {
    en: {
        'check.answerObject': 'The answer data must be an object.',
        'check.actionUnknown': 'The dialog has no action "{action}".',
        'check.surface': 'The dialog surface is invalid: {detail}.',
        'check.unknownField': 'The dialog has no field "{field}".',
        'check.required': '"{label}" is required.',
        'check.text': '"{label}" expects text.',
        'check.boolean': '"{label}" expects yes or no.',
        'check.number': '"{label}" expects a number from {min} to {max}.',
        'check.step': '"{label}" is not on a slider step.',
        'check.list': '"{label}" expects a list of options.',
        'check.option': '"{label}" has an option that does not exist: {value}.',
        'check.typedEmpty': '"{label}" has a typed value that is empty.',
        'check.typedTooLong': '"{label}" has a typed value longer than {max} characters.',
        'check.single': '"{label}" accepts only one option.',
        'check.duplicate': '"{label}" repeats an option.',
        'check.datetime': '"{label}" expects a date and time (ISO 8601).',
        'check.failed': '"{label}" is not valid.',
        'event.opened': 'Dialog "{title}" is waiting for an answer.',
        'event.answered': 'Dialog "{title}" answered with "{action}" by {by} through {channel}.',
        'event.timeout': 'Dialog "{title}" timed out; the action "{action}" applies.',
        'event.invalid': 'The answer to dialog "{title}" was rejected: {errors}',
        'error.timeoutNoAction': 'The dialog "{nodeId}" timed out and has no "onTimeout" action.',
        'error.failAction': 'The dialog "{nodeId}" was answered with "{action}", which fails the run.',
        'error.noRoute': 'The dialog "{nodeId}" was answered with "{action}" but has no next node for it.',
        'error.notDialog': 'The node "{nodeId}" is not a dialog.',
        'evidence.name': 'dialog-answer'
    },
    'pt-BR': {
        'check.answerObject': 'Os dados da resposta devem ser um objeto.',
        'check.actionUnknown': 'O diálogo não tem a ação "{action}".',
        'check.surface': 'A superfície do diálogo é inválida: {detail}.',
        'check.unknownField': 'O diálogo não tem o campo "{field}".',
        'check.required': '"{label}" é obrigatório.',
        'check.text': '"{label}" espera um texto.',
        'check.boolean': '"{label}" espera sim ou não.',
        'check.number': '"{label}" espera um número de {min} a {max}.',
        'check.step': '"{label}" não está em um passo do controle deslizante.',
        'check.list': '"{label}" espera uma lista de opções.',
        'check.option': '"{label}" tem uma opção que não existe: {value}.',
        'check.typedEmpty': '"{label}" tem um valor digitado vazio.',
        'check.typedTooLong': '"{label}" tem um valor digitado com mais de {max} caracteres.',
        'check.single': '"{label}" aceita só uma opção.',
        'check.duplicate': '"{label}" repete uma opção.',
        'check.datetime': '"{label}" espera uma data e hora (ISO 8601).',
        'check.failed': '"{label}" não é válido.',
        'event.opened': 'O diálogo "{title}" está aguardando uma resposta.',
        'event.answered': 'O diálogo "{title}" foi respondido com "{action}" por {by} via {channel}.',
        'event.timeout': 'O diálogo "{title}" expirou; vale a ação "{action}".',
        'event.invalid': 'A resposta ao diálogo "{title}" foi rejeitada: {errors}',
        'error.timeoutNoAction': 'O diálogo "{nodeId}" expirou e não tem ação "onTimeout".',
        'error.failAction': 'O diálogo "{nodeId}" foi respondido com "{action}", que faz a execução falhar.',
        'error.noRoute': 'O diálogo "{nodeId}" foi respondido com "{action}", mas não tem próximo nó para ela.',
        'error.notDialog': 'O nó "{nodeId}" não é um diálogo.',
        'evidence.name': 'resposta-do-dialogo'
    }
});

export interface FlowDialogValidation {
    valid: boolean;
    errors: FlowDialogFieldError[];
    /** The answer's data model, unchanged when valid. */
    data: Record<string, unknown>;
    action?: FlowStudioDialogAction;
    /** Data-model key of each choice field → the values typed instead of picked from its options (valid answers only). */
    typed?: Record<string, string[]>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** Type errors of one bound value; values of a choice field outside its options are added to `typed` when accepted. */
function typeErrors(field: FlowDialogField, value: unknown, typed: Record<string, string[]>): FlowDialogFieldError[] {
    const error = (code: string, params: Record<string, unknown> = {}): FlowDialogFieldError => ({ field: field.key, component: field.id, code, message: t(`dialog.check.${code}`, { label: field.label, ...params }) });
    if (isEmpty(value)) return [];
    if (field.type === 'string') return typeof value === 'string' ? [] : [error('text')];
    if (field.type === 'boolean') return typeof value === 'boolean' ? [] : [error('boolean')];
    if (field.type === 'datetime') return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? [] : [error('datetime')];
    if (field.type === 'number') {
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return [error('number', { min, max })];
        if (field.steps) {
            const position = (value - min) / ((max - min) / field.steps);
            if (Math.abs(position - Math.round(position)) > 1e-9) return [error('step')];
        }
        return [];
    }
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return [error('list')];
    const errors: FlowDialogFieldError[] = [];
    const allowed = new Set((field.options || []).map(option => option.value));
    const outside = (value as string[]).filter(item => !allowed.has(item));
    if (outside.length && field.acceptTypedValue === false) errors.push(error('option', { value: outside[0] }));
    else if (outside.some(item => !item.trim())) errors.push(error('typedEmpty'));
    else if (outside.some(item => [...item].length > DIALOG_TYPED_VALUE_MAX_LENGTH)) errors.push(error('typedTooLong', { max: DIALOG_TYPED_VALUE_MAX_LENGTH }));
    else if (outside.length) typed[field.key] = outside;
    if (!field.multiple && value.length > 1) errors.push(error('single'));
    if (new Set(value).size !== value.length) errors.push(error('duplicate'));
    return errors;
}

/**
 * Validates an answer against the dialog: the action exists, the data is an object without unknown fields, each
 * bound value has the component's type, and every `@checks` condition holds. An action with `skipValidation`
 * accepts any data object (for example "redo" with only a comment).
 */
export function validateDialogAnswer(dialog: FlowStudioDialogConfig, answer: Pick<FlowStudioDialogAnswer, 'action' | 'data'>): FlowDialogValidation {
    const action = dialog.actions.find(item => item.id === answer.action);
    const data = isRecord(answer.data) ? answer.data : {};
    if (!action) return { valid: false, data, errors: [{ field: '', code: 'action', message: t('dialog.check.actionUnknown', { action: String(answer.action) }) }] };
    if (!isRecord(answer.data)) return { valid: false, data, action, errors: [{ field: '', code: 'answer', message: t('dialog.check.answerObject') }] };
    if (action.skipValidation) return { valid: true, data, action, errors: [] };
    let fields: FlowDialogField[];
    try {
        fields = deriveChecks(dialog.surface);
    } catch (error) {
        const detail = error instanceof FlowDialogSurfaceError ? error.message : String(error);
        return { valid: false, data, action, errors: [{ field: '', code: 'surface', message: t('dialog.check.surface', { detail }) }] };
    }
    const errors: FlowDialogFieldError[] = [];
    const typed: Record<string, string[]> = {};
    const roots = new Set(fields.map(field => field.key.split('/')[0]));
    for (const key of Object.keys(data)) {
        if (!roots.has(key)) errors.push({ field: key, code: 'unknown', message: t('dialog.check.unknownField', { field: key }) });
    }
    for (const field of fields) {
        const value = readPointer(data, field.pointer);
        errors.push(...typeErrors(field, value, typed));
        for (const check of field.checks) {
            let passed = false;
            try { passed = evaluateCheck(check.condition, data); } catch { passed = false; }
            if (passed) continue;
            const name = String(check.condition['@call'] ?? check.condition.call ?? '');
            const message = check.message || t(name === 'required' ? 'dialog.check.required' : 'dialog.check.failed', { label: field.label });
            errors.push({ field: field.key, component: field.id, code: name || 'check', message });
        }
    }
    const valid = errors.length === 0;
    return { valid, errors, data, action, ...(valid && Object.keys(typed).length ? { typed } : {}) };
}

export {
    deriveChecks, evaluateCheck, lintSurface, readPointer, writePointer, regexProblem, pointerOf, DIALOG_TYPED_VALUE_MAX_LENGTH,
    DIALOG_COMPONENTS, DIALOG_INPUT_COMPONENTS, DIALOG_LAYOUT_COMPONENTS, DIALOG_CHECK_FUNCTIONS, FlowDialogSurfaceError
} from './checks';
export type { FlowDialogCheck, FlowDialogField, FlowDialogFieldError, FlowDialogFieldType } from './checks';
export { toQuestions, toActionChoices, initialDialogData, applyQuestionAnswer } from './questions';
export type { FlowDialogQuestion, FlowDialogQuestionKind, FlowDialogActionChoice } from './questions';
