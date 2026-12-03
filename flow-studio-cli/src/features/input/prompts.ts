import { t, type FlowStudioInputField } from '@cybervinci/flow-shared';

/** The subset of `@clack/prompts` the questions use (the package is ESM-only, loaded on first use). */
interface ClackPrompts {
    text(options: { message: string; placeholder?: string; defaultValue?: string; validate?: (value: string | undefined) => string | Error | undefined }): Promise<string | symbol>;
    multiline(options: { message: string; placeholder?: string; defaultValue?: string }): Promise<string | symbol>;
    confirm(options: { message: string; initialValue?: boolean }): Promise<boolean | symbol>;
    select(options: { message: string; options: Array<{ value: unknown; label?: string }>; initialValue?: unknown }): Promise<unknown>;
    multiselect(options: { message: string; options: Array<{ value: unknown; label?: string }>; initialValues?: unknown[]; required?: boolean }): Promise<unknown>;
    isCancel(value: unknown): value is symbol;
}

/** Asks the given fields one by one; resolves their values by field name. */
export type FlowFieldAsker = (fields: FlowStudioInputField[], hints?: Record<string, string>) => Promise<Record<string, unknown>>;

const importModule = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<unknown>;
let clack: Promise<ClackPrompts> | undefined;
const loadClack = (): Promise<ClackPrompts> => (clack ??= importModule('@clack/prompts') as Promise<ClackPrompts>);

const labelOf = (field: FlowStudioInputField, hint?: string): string => {
    const title = typeof field.schema.title === 'string' && field.schema.title.trim() ? field.schema.title : field.name;
    const help = typeof field.schema.description === 'string' && field.schema.description.trim() ? ` (${field.schema.description})` : '';
    return `${title}${help}${hint ? ` - ${hint}` : ''}`;
};

const enumOf = (schema: Record<string, unknown>): unknown[] => Array.isArray(schema.enum) ? schema.enum : [];

const asNumber = (field: FlowStudioInputField) => (value: string | undefined): string | undefined => {
    if (!value?.trim() && !field.required) return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || (field.widget === 'integer' && !Number.isInteger(parsed))) return t('input.numberExpected');
    return undefined;
};

/**
 * Asks each field in the terminal with `@clack/prompts`: text, long text, number, yes/no, select and multiselect.
 * An optional field left empty is omitted. Cancelling (Ctrl+C or Esc) rejects with `input.cancelled`.
 */
export const askFields: FlowFieldAsker = async (fields, hints = {}) => {
    const prompts = await loadClack();
    const values: Record<string, unknown> = {};
    const settle = <T>(answer: T | symbol): T => {
        if (prompts.isCancel(answer)) throw new Error(t('input.cancelled'));
        return answer as T;
    };
    for (const field of fields) {
        const message = labelOf(field, hints[field.name]);
        const initial = field.schema.default;
        if (field.widget === 'boolean') {
            values[field.name] = settle(await prompts.confirm({ message, initialValue: typeof initial === 'boolean' ? initial : undefined }));
            continue;
        }
        if (field.widget === 'select') {
            values[field.name] = settle(await prompts.select({ message, options: enumOf(field.schema).map(value => ({ value, label: String(value) })), initialValue: initial }));
            continue;
        }
        if (field.widget === 'multiselect') {
            const items = field.schema.items as Record<string, unknown> | undefined;
            values[field.name] = settle(await prompts.multiselect({
                message,
                options: enumOf(items || {}).map(value => ({ value, label: String(value) })),
                initialValues: Array.isArray(initial) ? initial : undefined,
                required: field.required
            }));
            continue;
        }
        const defaultValue = initial === undefined ? undefined : String(initial);
        const answer = field.widget === 'textarea'
            ? settle(await prompts.multiline({ message, defaultValue }))
            : settle(await prompts.text({
                message,
                defaultValue,
                placeholder: field.widget === 'date' ? 'YYYY-MM-DD' : field.widget === 'file' ? t('input.filePlaceholder') : undefined,
                validate: field.widget === 'number' || field.widget === 'integer'
                    ? asNumber(field)
                    : value => (field.required && !value?.trim() && defaultValue === undefined ? t('input.requiredAnswer') : undefined)
            }));
        if (!answer.trim() && !field.required) continue;
        values[field.name] = field.widget === 'number' || field.widget === 'integer' ? Number(answer) : answer;
    }
    return values;
};
