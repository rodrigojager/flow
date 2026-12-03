import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020';
import { registerMessages, t } from './i18n';
import type { FlowStudioBlockIssueWriter, FlowStudioGraph, FlowStudioNode } from './types';

/** How a run asks for its input: no question, one long text, or a form. */
export type FlowStudioInputKind = 'one-click' | 'prompt' | 'form';

export interface FlowStudioInputFieldError {
    /** Dotted path of the field inside the input (`''` for the input itself). */
    field: string;
    code: string;
    message: string;
}

export interface FlowStudioInputValidation {
    valid: boolean;
    errors: FlowStudioInputFieldError[];
}

/** One property of an Entry schema, as the prompts and the Studio form read it. */
export interface FlowStudioInputField {
    name: string;
    schema: Record<string, unknown>;
    required: boolean;
    hasDefault: boolean;
    widget: 'text' | 'textarea' | 'file' | 'date' | 'date-time' | 'uri' | 'number' | 'integer' | 'boolean' | 'select' | 'multiselect';
}

/** JSON Schema of the Entry node's `input` field. */
export const FLOW_STUDIO_INPUT_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false,
    properties: { schema: { type: 'object' } }
};

const SUPPORTED_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array']);
const SUPPORTED_FORMATS = new Set(['date', 'date-time', 'uri']);
const SUPPORTED_WIDGETS = new Set(['textarea', 'file']);

registerMessages('inputSchema', {
    en: {
        required: 'This field is required.',
        type: 'Expected a value of type {type}.',
        enum: 'Choose one of: {values}.',
        format: 'Expected a {format} value.',
        minimum: 'Must be at least {limit}.',
        maximum: 'Must be at most {limit}.',
        maxLength: 'Must have at most {limit} characters.',
        minLength: 'Must have at least {limit} characters.',
        pattern: 'Does not match the expected pattern.',
        additional: 'Unknown field "{name}".',
        invalid: 'Invalid value: {detail}.',
        filePath: 'A file must be a path relative to the workspace, without "..".',
        schemaObject: 'The Entry schema must be an object schema with "properties".',
        schemaProperty: 'The Entry field "{name}" must be a schema object.',
        schemaType: 'The Entry field "{name}" uses the unsupported type "{type}".',
        schemaArray: 'The Entry field "{name}" is a list: its items must be an enum (multiselect).',
        schemaFormat: 'The Entry field "{name}" uses the unsupported format "{format}".',
        schemaWidget: 'The Entry field "{name}" uses the unsupported widget "{widget}".',
        schemaRequired: 'The Entry schema requires "{name}", which is not one of its properties.',
        schemaDefault: 'The default of the Entry field "{name}" does not match its schema.',
        schemaCompile: 'The Entry schema is not a valid JSON Schema: {detail}.'
    },
    'pt-BR': {
        required: 'Este campo é obrigatório.',
        type: 'Era esperado um valor do tipo {type}.',
        enum: 'Escolha um destes: {values}.',
        format: 'Era esperado um valor no formato {format}.',
        minimum: 'Deve ser no mínimo {limit}.',
        maximum: 'Deve ser no máximo {limit}.',
        maxLength: 'Deve ter no máximo {limit} caracteres.',
        minLength: 'Deve ter no mínimo {limit} caracteres.',
        pattern: 'Não corresponde ao padrão esperado.',
        additional: 'Campo desconhecido "{name}".',
        invalid: 'Valor inválido: {detail}.',
        filePath: 'Um arquivo deve ser um caminho relativo ao workspace, sem "..".',
        schemaObject: 'O schema da Entrada deve ser um schema de objeto com "properties".',
        schemaProperty: 'O campo de Entrada "{name}" deve ser um objeto de schema.',
        schemaType: 'O campo de Entrada "{name}" usa o tipo não suportado "{type}".',
        schemaArray: 'O campo de Entrada "{name}" é uma lista: seus itens devem ser um enum (seleção múltipla).',
        schemaFormat: 'O campo de Entrada "{name}" usa o formato não suportado "{format}".',
        schemaWidget: 'O campo de Entrada "{name}" usa o widget não suportado "{widget}".',
        schemaRequired: 'O schema da Entrada exige "{name}", que não é uma de suas propriedades.',
        schemaDefault: 'O valor padrão do campo de Entrada "{name}" não corresponde ao seu schema.',
        schemaCompile: 'O schema da Entrada não é um JSON Schema válido: {detail}.'
    }
});

// Unsupported formats are reported by validateEntrySchema, so Ajv stays quiet about them.
const ajv = new Ajv2020({ allErrors: true, strict: false, logger: false });
ajv.addFormat('date', { type: 'string', validate: value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) });
ajv.addFormat('date-time', { type: 'string', validate: value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value) && !Number.isNaN(Date.parse(value)) });
ajv.addFormat('uri', { type: 'string', validate: value => { try { return Boolean(new URL(value).protocol); } catch { return false; } } });
const compiled = new WeakMap<Record<string, unknown>, ValidateFunction>();

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The Entry node of a graph: the start node when it is an Entry, else the first Entry node. */
export function entryNode(graph: FlowStudioGraph): FlowStudioNode | undefined {
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const start = nodes.find(node => node?.id === graph.start);
    return start?.type === 'input' ? start : nodes.find(node => node?.type === 'input');
}

/** The Entry `input.schema` of a graph, when the author declared one. */
export function entrySchema(graph: FlowStudioGraph): Record<string, unknown> | undefined {
    const schema = entryNode(graph)?.input?.schema;
    return isRecord(schema) ? schema : undefined;
}

const widgetOf = (property: Record<string, unknown>): FlowStudioInputField['widget'] => {
    const widget = property['x-flow-widget'];
    if (widget === 'textarea' || widget === 'file') return widget;
    if (Array.isArray(property.enum)) return 'select';
    if (property.type === 'array') return 'multiselect';
    if (property.type === 'number' || property.type === 'integer' || property.type === 'boolean') return property.type;
    if (property.format === 'date' || property.format === 'date-time' || property.format === 'uri') return property.format;
    return 'text';
};

/** The declared fields of an Entry schema, in declaration order. */
export function entryFields(schema: Record<string, unknown> | undefined): FlowStudioInputField[] {
    if (!schema || !isRecord(schema.properties)) return [];
    const required = new Set(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []);
    return Object.entries(schema.properties)
        .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
        .map(([name, property]) => ({ name, schema: property, required: required.has(name), hasDefault: property.default !== undefined, widget: widgetOf(property) }));
}

/**
 * One click when there are no fields or all have defaults; prompt when the only field without a default is a long
 * text; form otherwise. A graph without an Entry schema runs with one click.
 */
export function flowStudioInputKind(graph: FlowStudioGraph): FlowStudioInputKind {
    const open = entryFields(entrySchema(graph)).filter(field => !field.hasDefault);
    if (!open.length) return 'one-click';
    if (open.length === 1 && open[0].widget === 'textarea') return 'prompt';
    return 'form';
}

/** Checks that an Entry schema uses only the supported subset; paths are relative to the schema. */
export function validateEntrySchema(schema: unknown, issue: FlowStudioBlockIssueWriter): void {
    if (!isRecord(schema) || (schema.type !== undefined && schema.type !== 'object') || (schema.properties !== undefined && !isRecord(schema.properties))) {
        issue('error', 'input.schema.object', t('inputSchema.schemaObject'), '');
        return;
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [name, property] of Object.entries(properties)) {
        const path = `properties/${name}`;
        if (!isRecord(property)) {
            issue('error', 'input.schema.property', t('inputSchema.schemaProperty', { name }), path);
            continue;
        }
        const type = property.type;
        if (!Array.isArray(property.enum) && (typeof type !== 'string' || !SUPPORTED_TYPES.has(type))) {
            issue('error', 'input.schema.type', t('inputSchema.schemaType', { name, type: String(type) }), `${path}/type`);
        }
        if (type === 'array' && !(isRecord(property.items) && Array.isArray(property.items.enum))) {
            issue('error', 'input.schema.array', t('inputSchema.schemaArray', { name }), `${path}/items`);
        }
        if (property.format !== undefined && !SUPPORTED_FORMATS.has(String(property.format))) {
            issue('error', 'input.schema.format', t('inputSchema.schemaFormat', { name, format: String(property.format) }), `${path}/format`);
        }
        const widget = property['x-flow-widget'];
        if (widget !== undefined && !SUPPORTED_WIDGETS.has(String(widget))) {
            issue('error', 'input.schema.widget', t('inputSchema.schemaWidget', { name, widget: String(widget) }), `${path}/x-flow-widget`);
        }
    }
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const [index, name] of required.entries()) {
        if (typeof name !== 'string' || !(name in properties)) issue('error', 'input.schema.required', t('inputSchema.schemaRequired', { name: String(name) }), `required/${index}`);
    }
    let validate: ValidateFunction;
    try {
        validate = compile(schema);
    } catch (error) {
        issue('error', 'input.schema.compile', t('inputSchema.schemaCompile', { detail: error instanceof Error ? error.message : String(error) }), '');
        return;
    }
    for (const field of entryFields(schema)) {
        if (!field.hasDefault) continue;
        const sample = { [field.name]: field.schema.default };
        if (!validate(sample) && (validate.errors || []).some(item => fieldOf(item) === field.name)) {
            issue('error', 'input.schema.default', t('inputSchema.schemaDefault', { name: field.name }), `properties/${field.name}/default`);
        }
    }
}

/** A copy of the input with each top-level default of the Entry schema filled in where the field is absent. */
export function applyEntryDefaults(graph: FlowStudioGraph, input: Record<string, unknown> | undefined): Record<string, unknown> {
    const resolved: Record<string, unknown> = { ...(input || {}) };
    for (const field of entryFields(entrySchema(graph))) {
        if (resolved[field.name] === undefined && field.hasDefault) resolved[field.name] = structuredClone(field.schema.default);
    }
    return resolved;
}

/**
 * Validates run input against the Entry schema with field-level errors. A graph without an Entry schema accepts any
 * input unchanged (the `--input` behaviour of graphs before GraphSpec additions).
 */
export function validateFlowStudioInput(graph: FlowStudioGraph, input: Record<string, unknown> | undefined): FlowStudioInputValidation {
    const schema = entrySchema(graph);
    if (!schema) return { valid: true, errors: [] };
    const schemaIssues: FlowStudioInputFieldError[] = [];
    validateEntrySchema(schema, (kind, code, message) => { if (kind === 'error') schemaIssues.push({ field: '', code, message }); });
    if (schemaIssues.length) return { valid: false, errors: schemaIssues };
    const value = input || {};
    const validate = compile(schema);
    const errors: FlowStudioInputFieldError[] = validate(value) ? [] : (validate.errors || []).map(toFieldError);
    for (const field of entryFields(schema)) {
        const file = value[field.name];
        if (field.widget === 'file' && typeof file === 'string' && !isWorkspaceRelative(file)) {
            errors.push({ field: field.name, code: 'file', message: t('inputSchema.filePath') });
        }
    }
    return { valid: errors.length === 0, errors: dedupe(errors) };
}

function compile(schema: Record<string, unknown>): ValidateFunction {
    let validate = compiled.get(schema);
    if (!validate) {
        validate = ajv.compile({ ...schema, type: 'object' });
        compiled.set(schema, validate);
    }
    return validate;
}

function isWorkspaceRelative(value: string): boolean {
    if (!value.trim() || /^([a-zA-Z]:|[\\/])/.test(value)) return false;
    return !value.split(/[\\/]/).includes('..');
}

function fieldOf(error: ErrorObject): string {
    const base = error.instancePath.replace(/^\//, '').split('/').filter(Boolean).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (error.keyword === 'required') base.push(String(error.params.missingProperty));
    if (error.keyword === 'additionalProperties') base.push(String(error.params.additionalProperty));
    return base.join('.');
}

function toFieldError(error: ErrorObject): FlowStudioInputFieldError {
    const field = fieldOf(error);
    const params = error.params as Record<string, unknown>;
    switch (error.keyword) {
        case 'required': return { field, code: 'required', message: t('inputSchema.required') };
        case 'type': return { field, code: 'type', message: t('inputSchema.type', { type: String(params.type) }) };
        case 'enum': return { field, code: 'enum', message: t('inputSchema.enum', { values: (params.allowedValues as unknown[] || []).map(String).join(', ') }) };
        case 'format': return { field, code: 'format', message: t('inputSchema.format', { format: String(params.format) }) };
        case 'minimum': case 'maximum': case 'maxLength': case 'minLength':
            return { field, code: error.keyword, message: t(`inputSchema.${error.keyword}`, { limit: String(params.limit) }) };
        case 'pattern': return { field, code: 'pattern', message: t('inputSchema.pattern') };
        case 'additionalProperties': return { field, code: 'additional', message: t('inputSchema.additional', { name: field }) };
        default: return { field, code: error.keyword, message: t('inputSchema.invalid', { detail: error.message || error.keyword }) };
    }
}

function dedupe(errors: FlowStudioInputFieldError[]): FlowStudioInputFieldError[] {
    const seen = new Set<string>();
    return errors.filter(error => {
        const key = `${error.field}\u0000${error.code}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
