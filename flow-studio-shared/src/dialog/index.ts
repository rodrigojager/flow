import type { FieldChecks, FieldError } from '@jgenui/core';
import { registerMessages, t } from '../i18n';
import { jgenuiCatalog, jgenuiCore } from '../jgenui';
import type { A2uiSurface, FlowStudioDialogAction, FlowStudioDialogAnswer, FlowStudioDialogConfig } from '../types';
import { isRecord } from '../guards';
import { dialogRecipe } from './recipe';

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
        'check.variantMissing': 'The ChoicePicker "{component}" has no "variant": set "mutuallyExclusive" for one option or "multipleSelection" for several.',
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
        'check.variantMissing': 'O ChoicePicker "{component}" não tem "variant": defina "mutuallyExclusive" para uma opção ou "multipleSelection" para várias.',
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

export interface FlowDialogFieldError {
    /** Data-model key of the field (`''` for the answer itself). */
    field: string;
    component?: string;
    code: string;
    message: string;
}

export interface FlowDialogValidation {
    valid: boolean;
    errors: FlowDialogFieldError[];
    /** The answer's data model, unchanged when valid. */
    data: Record<string, unknown>;
    action?: FlowStudioDialogAction;
    /** Data-model key of each choice field → the values typed instead of picked from its options (valid answers only). */
    typed?: Record<string, string[]>;
}

/** A problem of a dialog surface; `path` is a dotted path inside the dialog config (`surface.components.2.variant`). */
export interface FlowDialogSurfaceProblem {
    path: string;
    message: string;
}

/** Codes whose message only names the field. */
const LABEL_CODES = new Set(['text', 'boolean', 'datetime', 'list', 'step', 'typedEmpty', 'single', 'duplicate']);

const numberOr = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** The values of a choice answer outside its options; the first one names the refused option. */
function valueOutsideOptions(component: Record<string, unknown> | undefined, value: unknown): string {
    const options = new Set((Array.isArray(component?.options) ? component.options : []).filter(isRecord).map(option => String(option.value ?? '')));
    const values = Array.isArray(value) ? value.map(String) : value === undefined ? [] : [String(value)];
    return values.find(item => !options.has(item)) ?? '';
}

/**
 * jgenui's error in Flow's words: by code, into the `dialog.check.<code>` messages with the field's label, so that
 * answers are refused in the run's language. An author's check message is kept as written.
 */
function translateError(error: FieldError, fields: Map<string, FieldChecks>, components: Map<string, Record<string, unknown>>, data: Record<string, unknown>): FlowDialogFieldError {
    const code = error.code || 'check';
    if (code === 'action') return { field: '', code, message: error.message };
    if (code === 'answer') return { field: '', code, message: t('dialog.check.answerObject') };
    const key = error.field ?? '';
    if (code === 'unknown') return { field: key, code, message: t('dialog.check.unknownField', { field: key }) };
    const field = fields.get(key);
    if (!field) return { field: key, code, message: error.message };
    const base = { field: key, component: field.id, code };
    const label = field.label;
    const component = components.get(field.id);
    if (LABEL_CODES.has(code)) return { ...base, message: t(`dialog.check.${code}`, { label }) };
    if (code === 'number') return { ...base, message: t('dialog.check.number', { label, min: numberOr(component?.min, 0), max: numberOr(component?.max, 100) }) };
    if (code === 'option') return { ...base, message: t('dialog.check.option', { label, value: valueOutsideOptions(component, jgenuiCore().readPointer(data, field.path)) }) };
    if (code === 'typedTooLong') return { ...base, message: t('dialog.check.typedTooLong', { label, max: jgenuiCore().TYPED_VALUE_MAX_LENGTH }) };
    const check = field.checks.find(item => jgenuiCore().callNameOf(item.condition) === code);
    if (check?.message) return { ...base, message: check.message };
    return { ...base, message: t(code === 'required' ? 'dialog.check.required' : 'dialog.check.failed', { label }) };
}

/**
 * Validates an answer against the dialog with jgenui's rules (`validateAnswer` on the dialog's recipe): the action
 * exists, the data is an object without unknown fields, each bound value has the component's type and passes its
 * rules (choices, typed values, slider steps), and every `@checks` condition holds. An action with `skipValidation`
 * accepts any data object (for example "redo" with only a comment). `typed` is jgenui's, on accepted answers only.
 */
export function validateDialogAnswer(dialog: FlowStudioDialogConfig, answer: Pick<FlowStudioDialogAnswer, 'action' | 'data'>): FlowDialogValidation {
    const action = dialog.actions.find(item => item.id === answer.action);
    const data = isRecord(answer.data) ? answer.data : {};
    if (!action) return { valid: false, data, errors: [{ field: '', code: 'action', message: t('dialog.check.actionUnknown', { action: String(answer.action) }) }] };
    if (!isRecord(answer.data)) return { valid: false, data, action, errors: [{ field: '', code: 'answer', message: t('dialog.check.answerObject') }] };
    const { baseCatalog } = jgenuiCatalog();
    const core = jgenuiCore();
    const recipe = dialogRecipe(dialog);
    let result: ReturnType<typeof core.validateAnswer>;
    let fields: FieldChecks[];
    try {
        result = core.validateAnswer(recipe, { action: action.id, data }, baseCatalog);
        fields = result.ok ? [] : core.collectChecks(recipe, baseCatalog);
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return { valid: false, data, action, errors: [{ field: '', code: 'surface', message: t('dialog.check.surface', { detail }) }] };
    }
    if (result.ok) return { valid: true, errors: [], data, action, ...(result.typed && Object.keys(result.typed).length ? { typed: result.typed } : {}) };
    const byKey = new Map(fields.map(field => [field.key, field]));
    const components = new Map((dialog.surface?.components || []).filter(isRecord).map(component => [String(component.id ?? ''), component]));
    return { valid: false, data, action, errors: result.errors.map(error => translateError(error, byKey, components, data)) };
}

/**
 * One problem per ChoicePicker without `variant`. A2UI and jgenui read a missing `variant` as a single choice, Flow 2.1
 * read it as a multiple one; with no compatibility code (ADR-0007) every ChoicePicker of a dialog surface says which.
 */
export function choiceVariantProblems(surface: A2uiSurface): FlowDialogSurfaceProblem[] {
    const problems: FlowDialogSurfaceProblem[] = [];
    (surface?.components || []).forEach((component, index) => {
        if (!isRecord(component) || component.component !== 'ChoicePicker' || component.variant !== undefined) return;
        problems.push({ path: `surface.components.${index}.variant`, message: t('dialog.check.variantMissing', { component: String(component.id ?? index) }) });
    });
    return problems;
}

/** `/surface/components/2/value` as `surface.components.2.value`. */
const dottedPath = (pointer: string): string => pointer.split('/').slice(1).map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~')).join('.');

/**
 * Authoring problems of a dialog's surface: jgenui's `validateRecipe` on the base catalog (components, properties,
 * `@path` and `@call` bindings to keys the `dataModel` declares, checks, URLs; not the text stage), then
 * `choiceVariantProblems`. The title and actions are the config schema's to check, so the surface is checked inside a
 * stand-in envelope.
 */
export function dialogSurfaceProblems(dialog: Pick<FlowStudioDialogConfig, 'surface'>): FlowDialogSurfaceProblem[] {
    const surface = dialog.surface || { components: [] };
    const recipe = dialogRecipe({ title: 'dialog', surface, actions: [{ id: 'ok', label: 'OK' }], channels: ['studio'], outputPath: 'answer' });
    const problems = jgenuiCore().validateRecipe(recipe, { catalog: jgenuiCatalog().baseCatalog })
        .filter(problem => problem.stage !== 'text')
        .map(problem => ({ path: dottedPath(problem.path), message: problem.message }));
    return [...problems, ...choiceVariantProblems(surface)];
}

export { dialogRecipe } from './recipe';
