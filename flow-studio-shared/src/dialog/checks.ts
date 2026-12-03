import type { A2uiSurface } from '../types';

/**
 * Answer checks of a dialog surface: the pinned A2UI v1.0 subset (spike S5) plus Flow's `FileInput`.
 * The renderer runs the same checks to disable its buttons; the server is the authority (PLAN-interaction.md).
 */

export const DIALOG_INPUT_COMPONENTS = ['TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput', 'FileInput'] as const;
export const DIALOG_LAYOUT_COMPONENTS = ['Column', 'Row', 'Card', 'Divider', 'Text', 'Image'] as const;
export const DIALOG_COMPONENTS: readonly string[] = [...DIALOG_LAYOUT_COMPONENTS, ...DIALOG_INPUT_COMPONENTS];
export const DIALOG_CHECK_FUNCTIONS = ['required', 'regex', 'length', 'numeric', 'email', 'and', 'or', 'not', 'maxItems', 'minItems'] as const;

/** Longest value a person may type in place of a listed option (code points). */
export const DIALOG_TYPED_VALUE_MAX_LENGTH = 200;

/** A2UI's regex dialect is limited to 256 code points. */
const REGEX_MAX_LENGTH = 256;

export type FlowDialogFieldType = 'string' | 'number' | 'boolean' | 'list' | 'datetime';

export interface FlowDialogCheck {
    condition: Record<string, unknown>;
    message?: string;
}

/** One bound input of the surface. `key` is the JSON pointer without its leading slash. */
export interface FlowDialogField {
    id: string;
    component: string;
    pointer: string;
    key: string;
    label: string;
    type: FlowDialogFieldType;
    multiline?: boolean;
    numeric?: boolean;
    options?: Array<{ label: string; value: string }>;
    multiple?: boolean;
    /** ChoicePicker only: a value outside `options` is accepted as typed (Flow property, absent means true). */
    acceptTypedValue?: boolean;
    min?: number;
    max?: number;
    steps?: number;
    enableDate?: boolean;
    enableTime?: boolean;
    required: boolean;
    minItems?: number;
    maxItems?: number;
    checks: FlowDialogCheck[];
}

export interface FlowDialogFieldError {
    /** Data-model key of the field (`''` for the answer itself). */
    field: string;
    component?: string;
    code: string;
    message: string;
}

export class FlowDialogSurfaceError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function pointerOf(binding: unknown): string | undefined {
    if (!isRecord(binding)) return undefined;
    const pointer = binding['@path'] ?? binding.path;
    return typeof pointer === 'string' && pointer.startsWith('/') ? pointer : undefined;
}

const decodeSegment = (segment: string): string => segment.replace(/~1/g, '/').replace(/~0/g, '~');
const UNSAFE_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

export function readPointer(data: unknown, pointer: string): unknown {
    if (!pointer || pointer === '/') return data;
    let cursor = data;
    for (const segment of pointer.split('/').slice(1).map(decodeSegment)) {
        if (UNSAFE_SEGMENTS.has(segment) || !isRecord(cursor) || !Object.prototype.hasOwnProperty.call(cursor, segment)) return undefined;
        cursor = cursor[segment];
    }
    return cursor;
}

/** Returns a copy of `data` with `value` at `pointer`. */
export function writePointer(data: Record<string, unknown>, pointer: string, value: unknown): Record<string, unknown> {
    const segments = pointer.split('/').slice(1).map(decodeSegment);
    if (!segments.length || segments.some(segment => UNSAFE_SEGMENTS.has(segment))) return data;
    const next: Record<string, unknown> = { ...data };
    let cursor = next;
    for (const segment of segments.slice(0, -1)) {
        cursor[segment] = isRecord(cursor[segment]) ? { ...(cursor[segment] as Record<string, unknown>) } : {};
        cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1]] = value;
    return next;
}

const textOf = (value: unknown, fallback: string): string => typeof value === 'string' && value.trim() ? value : fallback;
const numberOf = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function checksOf(component: Record<string, unknown>): FlowDialogCheck[] {
    const raw = component['@checks'] ?? component.checks;
    if (!Array.isArray(raw)) return [];
    return raw.filter(isRecord).filter(check => isRecord(check.condition)).map(check => ({
        condition: check.condition as Record<string, unknown>,
        ...(typeof check.message === 'string' ? { message: check.message } : {})
    }));
}

const callName = (call: Record<string, unknown>): string => String(call['@call'] ?? call.call ?? '');

/** The value of `args[name]` of the first check calling `fn` on `pointer`. */
function checkArgument(checks: FlowDialogCheck[], fn: string, pointer: string, name: string): unknown {
    for (const check of checks) {
        const args = isRecord(check.condition.args) ? check.condition.args : {};
        if (callName(check.condition) === fn && pointerOf(args.value) === pointer) return name === 'value' ? true : args[name];
    }
    return undefined;
}

/** Derives one field per bound input component; throws on a component outside the subset. */
export function deriveChecks(surface: A2uiSurface): FlowDialogField[] {
    const fields: FlowDialogField[] = [];
    for (const component of surface.components || []) {
        const kind = String(component.component ?? '');
        if (!DIALOG_COMPONENTS.includes(kind)) throw new FlowDialogSurfaceError(kind || String(component.id ?? '?'));
        if (!(DIALOG_INPUT_COMPONENTS as readonly string[]).includes(kind)) continue;
        const pointer = pointerOf(component.value);
        if (!pointer) continue;
        const id = String(component.id ?? pointer);
        const checks = checksOf(component);
        const maxItems = numberOf(checkArgument(checks, 'maxItems', pointer, 'max'));
        const minItems = numberOf(checkArgument(checks, 'minItems', pointer, 'min'));
        const field: FlowDialogField = {
            id, component: kind, pointer, key: pointer.slice(1), label: textOf(component.label, id), type: 'string',
            required: checkArgument(checks, 'required', pointer, 'value') === true,
            ...(maxItems !== undefined ? { maxItems } : {}),
            ...(minItems !== undefined ? { minItems } : {}),
            checks
        };
        if (kind === 'TextField') {
            field.multiline = component.variant === 'longText';
            field.numeric = component.variant === 'number';
        } else if (kind === 'CheckBox') {
            field.type = 'boolean';
        } else if (kind === 'ChoicePicker') {
            field.type = 'list';
            field.options = (Array.isArray(component.options) ? component.options : []).filter(isRecord).map(option => ({ label: textOf(option.label, String(option.value ?? '')), value: String(option.value ?? '') }));
            field.multiple = component.variant !== 'mutuallyExclusive';
            field.acceptTypedValue = component.acceptTypedValue !== false;
        } else if (kind === 'Slider') {
            field.type = 'number';
            field.min = numberOf(component.min) ?? 0;
            field.max = numberOf(component.max) ?? 100;
            const steps = numberOf(component.steps);
            if (steps !== undefined && steps > 0) field.steps = steps;
        } else if (kind === 'DateTimeInput') {
            field.type = 'datetime';
            field.enableDate = component.enableDate !== false;
            field.enableTime = component.enableTime !== false;
        }
        fields.push(field);
    }
    return fields;
}

/** Finds nested quantifiers, backreferences and over-long patterns, which A2UI's regex dialect rejects. */
export function regexProblem(pattern: unknown): string | undefined {
    if (typeof pattern !== 'string') return 'pattern must be text';
    if ([...pattern].length > REGEX_MAX_LENGTH) return `pattern longer than ${REGEX_MAX_LENGTH} characters`;
    if (/\\[1-9]|\\k</.test(pattern)) return 'backreferences are not allowed';
    const groups: boolean[] = [];
    let quantifiedInGroup = false;
    let inClass = false;
    for (let index = 0; index < pattern.length; index += 1) {
        const char = pattern[index];
        if (char === '\\') { index += 1; continue; }
        if (inClass) { if (char === ']') inClass = false; continue; }
        if (char === '[') { inClass = true; continue; }
        if (char === '(') { groups.push(quantifiedInGroup); quantifiedInGroup = false; continue; }
        const quantifier = char === '*' || char === '+' || char === '{' || (char === '?' && pattern[index - 1] !== '(');
        if (char === ')') {
            const inner = quantifiedInGroup;
            quantifiedInGroup = groups.pop() ?? false;
            const next = pattern[index + 1];
            if (inner && (next === '*' || next === '+' || next === '{')) return 'nested quantifiers are not allowed';
            if (inner) quantifiedInGroup = true;
            continue;
        }
        if (quantifier) quantifiedInGroup = true;
    }
    try { new RegExp(pattern, 'u'); } catch (error) { return error instanceof Error ? error.message : String(error); }
    return undefined;
}

const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

type CheckFunction = (args: Record<string, unknown>) => boolean;

const CHECKS: Record<string, CheckFunction> = {
    required: ({ value }) => !isEmpty(value),
    regex: ({ value, pattern }) => {
        if (isEmpty(value)) return true;
        if (typeof value !== 'string' || regexProblem(pattern)) return false;
        return new RegExp(String(pattern), 'u').test(value);
    },
    length: ({ value, min, max }) => {
        if (isEmpty(value)) return true;
        if (typeof value !== 'string') return false;
        const size = [...value].length;
        return (typeof min !== 'number' || size >= min) && (typeof max !== 'number' || size <= max);
    },
    numeric: ({ value, min, max }) => {
        if (isEmpty(value)) return true;
        const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
        return Number.isFinite(parsed) && (typeof min !== 'number' || parsed >= min) && (typeof max !== 'number' || parsed <= max);
    },
    email: ({ value }) => isEmpty(value) || (typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
    and: ({ values }) => Array.isArray(values) && values.every(item => item === true),
    or: ({ values }) => Array.isArray(values) && values.some(item => item === true),
    not: ({ value }) => value !== true,
    maxItems: ({ value, max }) => isEmpty(value) || (Array.isArray(value) && typeof max === 'number' && value.length <= max),
    minItems: ({ value, min }) => Array.isArray(value) ? typeof min === 'number' && value.length >= min : isEmpty(value) && min === 0
};

function resolveArgument(argument: unknown, data: unknown): unknown {
    const pointer = pointerOf(argument);
    if (pointer !== undefined) return readPointer(data, pointer);
    if (isRecord(argument) && (argument['@call'] !== undefined || argument.call !== undefined)) return evaluateCheck(argument, data);
    if (Array.isArray(argument)) return argument.map(item => resolveArgument(item, data));
    return argument;
}

/** Evaluates one A2UI check call (`{ "@call": name, args }`) against the data model. */
export function evaluateCheck(call: Record<string, unknown>, data: unknown): boolean {
    const fn = CHECKS[callName(call)];
    if (!fn) throw new FlowDialogSurfaceError(`unknown check function ${callName(call)}`);
    const args = isRecord(call.args) ? call.args : {};
    return fn(Object.fromEntries(Object.entries(args).map(([name, value]) => [name, resolveArgument(value, data)])));
}

/** Authoring-time problems of a surface: components outside the subset, unknown check functions, bad regexes. */
export function lintSurface(surface: A2uiSurface): Array<{ component: string; problem: string }> {
    const problems: Array<{ component: string; problem: string }> = [];
    const visit = (component: string, call: Record<string, unknown>): void => {
        const name = callName(call);
        if (!(DIALOG_CHECK_FUNCTIONS as readonly string[]).includes(name)) problems.push({ component, problem: `unknown check function "${name}"` });
        const args = isRecord(call.args) ? call.args : {};
        if (name === 'regex') {
            const problem = regexProblem(args.pattern);
            if (problem) problems.push({ component, problem: `regex: ${problem}` });
        }
        for (const value of Object.values(args).flatMap(item => Array.isArray(item) ? item : [item])) {
            if (isRecord(value) && (value['@call'] !== undefined || value.call !== undefined)) visit(component, value);
        }
    };
    const ids = new Set<string>();
    for (const component of surface.components || []) {
        const id = String(component.id ?? '');
        const kind = String(component.component ?? '');
        if (!id) problems.push({ component: kind || '?', problem: 'component without "id"' });
        else if (ids.has(id)) problems.push({ component: id, problem: 'duplicate component id' });
        ids.add(id);
        if (!DIALOG_COMPONENTS.includes(kind)) problems.push({ component: id || '?', problem: `component "${kind}" is outside the dialog subset` });
        for (const check of checksOf(component)) visit(id, check.condition);
    }
    return problems;
}
