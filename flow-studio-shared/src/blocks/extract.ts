import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import { dialogSurfaceProblems } from '../dialog/index';
import { isRecord } from '../guards';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type {
    FlowStudioBlockHandler,
    FlowStudioDialogConfig,
    FlowStudioDialogRequest,
    FlowStudioDialogWait,
    FlowStudioExtractConfig,
    FlowStudioExtractResult,
    FlowStudioInteractionEnvelope,
    FlowStudioNode
} from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { readStatePath, writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'extract.summary': 'Extracts fields from a text with a model',
        'extract.schemaObject': 'The Extract node "{nodeId}" needs a schema of type "object" with at least one property.',
        'extract.fieldType': 'The Extract node "{nodeId}" field "{field}" must be a string, number, integer or boolean, or an enum of texts.',
        'extract.fieldFormat': 'The Extract node "{nodeId}" field "{field}" has the format "{format}"; only "date" and "date-time" are supported.',
        'extract.requiredUnknown': 'The Extract node "{nodeId}" requires "{field}", which is not one of its properties.',
        'extract.textMissing': 'The Extract node "{nodeId}" found no text at "{from}" (a text, or a document read by Documents).',
        'extract.modelMissing': 'The Extract block needs a model, which this run does not provide.',
        'extract.invalid': 'The fields extracted by "{nodeId}" do not match its schema: {errors}',
        'extract.reviewTitle': 'Check the fields extracted by "{label}"',
        'extract.reviewMessage': 'The model was not sure of {count} field(s). Correct them if needed and save.',
        'extract.reviewSave': 'Save',
        'extract.fieldRequired': '"{field}" is required.',
        'extract.fieldNumber': '"{field}" must be a number.',
        'extract.fieldInteger': '"{field}" must be a whole number.',
        'extract.reviewInvalid': 'The review dialog of "{nodeId}" is invalid: {problems}'
    },
    'pt-BR': {
        'extract.summary': 'Extrai campos de um texto com um modelo',
        'extract.schemaObject': 'O nó Extract "{nodeId}" precisa de um schema do tipo "object" com pelo menos uma propriedade.',
        'extract.fieldType': 'O campo "{field}" do nó Extract "{nodeId}" deve ser string, number, integer ou boolean, ou um enum de textos.',
        'extract.fieldFormat': 'O campo "{field}" do nó Extract "{nodeId}" tem o formato "{format}"; só "date" e "date-time" são aceitos.',
        'extract.requiredUnknown': 'O nó Extract "{nodeId}" exige "{field}", que não é uma de suas propriedades.',
        'extract.textMissing': 'O nó Extract "{nodeId}" não encontrou texto em "{from}" (um texto, ou um documento lido pelo Documentos).',
        'extract.modelMissing': 'O bloco Extract precisa de um modelo, que esta execução não fornece.',
        'extract.invalid': 'Os campos extraídos por "{nodeId}" não seguem o schema: {errors}',
        'extract.reviewTitle': 'Confira os campos extraídos por "{label}"',
        'extract.reviewMessage': 'O modelo não teve certeza de {count} campo(s). Corrija-os se preciso e salve.',
        'extract.reviewSave': 'Salvar',
        'extract.fieldRequired': '"{field}" é obrigatório.',
        'extract.fieldNumber': '"{field}" deve ser um número.',
        'extract.fieldInteger': '"{field}" deve ser um número inteiro.',
        'extract.reviewInvalid': 'O diálogo de revisão de "{nodeId}" é inválido: {problems}'
    }
});

export const EXTRACT_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['schema', 'from', 'outputPath'],
    properties: {
        schema: { type: 'object' },
        from: { type: 'string', minLength: 1 },
        threshold: { type: 'number', minimum: 0, maximum: 1 },
        provider: {
            type: 'object', additionalProperties: false, required: ['providerId'],
            properties: {
                runnerId: { type: 'string' }, providerId: { type: 'string', minLength: 1 }, modelId: { type: 'string' },
                profileId: { type: 'string' }, reasoningEffort: { enum: ['none', 'low', 'medium', 'high', 'xhigh'] },
                serviceTier: { enum: ['default', 'fast', 'flex'] }, timeoutMs: { type: 'integer', minimum: 1 }
            }
        },
        instructions: { type: 'string' },
        review: { type: 'boolean' },
        channels: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['app', 'studio', 'telegram', 'cli'] } },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** The threshold under which a field goes to the review dialog, when the config names none. */
export const EXTRACT_DEFAULT_THRESHOLD = 0.8;

/** The output key the model answers the extraction under (`askModel`). */
const EXTRACTION_OUTPUT = 'extraction';

/** The kind of a schema property, which decides its sample, its review input and how a reviewed value is read back. */
type FieldKind = 'string' | 'date' | 'date-time' | 'number' | 'integer' | 'boolean' | 'enum';

interface ExtractField { name: string; kind: FieldKind; property: Record<string, unknown>; required: boolean }

/** What the block keeps in its dialog wait, to finish once the review is answered. */
interface ExtractSaved { fields: Record<string, unknown>; confidence: Record<string, number>; reviewed: string[] }

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;

function isIsoDate(value: string): boolean {
    const match = ISO_DATE.exec(value);
    if (!match) return false;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addFormat('date', { type: 'string', validate: isIsoDate });
ajv.addFormat('date-time', { type: 'string', validate: value => ISO_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)) });
const compiled = new Map<string, ValidateFunction>();

/** The compiled validator of a schema (a field's property or the whole object), shared by equal schemas. */
function validatorOf(schema: Record<string, unknown>): ValidateFunction {
    const key = JSON.stringify(schema);
    let validate = compiled.get(key);
    if (!validate) {
        validate = ajv.compile(schema);
        compiled.set(key, validate);
    }
    return validate;
}

/** The kind of a property, or undefined when the block cannot extract it. */
function fieldKindOf(property: unknown): FieldKind | undefined {
    if (!isRecord(property)) return undefined;
    if (property.enum !== undefined) {
        return Array.isArray(property.enum) && property.enum.length > 0 && property.enum.every(item => typeof item === 'string') ? 'enum' : undefined;
    }
    if (property.type === 'string') return property.format === 'date' ? 'date' : property.format === 'date-time' ? 'date-time' : 'string';
    if (property.type === 'number' || property.type === 'integer' || property.type === 'boolean') return property.type;
    return undefined;
}

/** The fields of a valid schema, in the order of its properties. */
function fieldsOf(schema: Record<string, unknown>): ExtractField[] {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
    return Object.entries(properties).map(([name, property]) => ({
        name, kind: fieldKindOf(property) || 'string', property: isRecord(property) ? property : {}, required: required.has(name)
    }));
}

/** What a simulated field holds: its `default`, its first `enum` value, or a sample of its type. */
function sampleValue(field: ExtractField): unknown {
    if (field.property.default !== undefined) return field.property.default;
    switch (field.kind) {
        case 'enum': return (field.property.enum as string[])[0];
        case 'date': return '2026-01-01';
        case 'date-time': return '2026-01-01T00:00:00Z';
        case 'number': case 'integer': return 1;
        case 'boolean': return false;
        default: return `sample ${field.name}`;
    }
}

/** What a simulated Extract node writes: every field with a sample value and full confidence. */
function simulatedExtraction(config: FlowStudioExtractConfig): FlowStudioExtractResult {
    const fields: Record<string, unknown> = {};
    const confidence: Record<string, number> = {};
    for (const field of fieldsOf(config.schema)) {
        fields[field.name] = sampleValue(field);
        confidence[field.name] = 1;
    }
    return { fields, confidence, reviewed: [], corrected: [] };
}

/** The text at `from`: a string, or the `text` of a document content. */
function sourceText(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (isRecord(value) && typeof value.text === 'string') return value.text;
    return undefined;
}

/** The model's instructions: the fields as JSON Schema, the answer's shape and the text. English, for the model. */
function extractionPrompt(config: FlowStudioExtractConfig, text: string): string {
    return [
        'Extract the fields described by this JSON Schema from the text below.',
        JSON.stringify(config.schema, null, 2),
        ...(config.instructions?.trim() ? [`Instructions: ${config.instructions.trim()}`] : []),
        `Answer the output "${EXTRACTION_OUTPUT}" as {"fields": {"<field>": {"value": <value>, "confidence": <number from 0 to 1>}}} with one entry per property.`,
        'Each value has the type of its property (dates as YYYY-MM-DD, date-times as ISO 8601, enums as one of their values); use null when the text does not say it.',
        'The confidence is how sure you are that the value is the one the text means: 1 when it is stated plainly, lower when you had to guess or the text is unclear.',
        'Text:',
        '"""',
        text,
        '"""'
    ].join('\n');
}

/** A confidence from the model: a number clamped to 0..1; anything else is 0. */
function confidenceOf(value: unknown): number {
    const number = typeof value === 'string' ? Number(value) : value;
    return typeof number === 'number' && Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0;
}

/**
 * The model's answer as fields and confidences. A value that fails its property (or a required field without one)
 * gets confidence 0 and stays as given, so the review shows it.
 */
function readExtraction(reply: unknown, fields: ExtractField[]): { fields: Record<string, unknown>; confidence: Record<string, number> } {
    let answer = reply;
    if (typeof answer === 'string') {
        try { answer = JSON.parse(answer); } catch { answer = undefined; }
    }
    const given = isRecord(answer) && isRecord(answer.fields) ? answer.fields : {};
    const values: Record<string, unknown> = {};
    const confidence: Record<string, number> = {};
    for (const field of fields) {
        const entry = given[field.name];
        const value = isRecord(entry) ? entry.value : undefined;
        confidence[field.name] = isRecord(entry) ? confidenceOf(entry.confidence) : 0;
        if (value === undefined || value === null) {
            if (field.required) confidence[field.name] = 0;
            continue;
        }
        values[field.name] = value;
        if (!validatorOf(field.property)(value)) confidence[field.name] = 0;
    }
    return { fields: values, confidence };
}

/** The schema errors of a whole result, as one line, or undefined when it is valid. */
function schemaErrors(schema: Record<string, unknown>, fields: Record<string, unknown>): string | undefined {
    const validate = validatorOf(schema);
    if (validate(fields)) return undefined;
    return (validate.errors || []).map(error => `${error.instancePath || '/'} ${error.message || 'invalid'}`).join('; ');
}

/** The data-model value of a reviewed field, as its input holds it. */
function inputValue(field: ExtractField, value: unknown): unknown {
    switch (field.kind) {
        case 'enum': return typeof value === 'string' ? [value] : [];
        case 'boolean': return value === true;
        case 'number': case 'integer': return typeof value === 'number' || typeof value === 'string' ? String(value) : '';
        default: return typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
    }
}

/** A reviewed value read back from the answer: enums unwrapped, numbers parsed, dates cut to the day; empty is absent. */
function answeredValue(field: ExtractField, value: unknown): unknown {
    if (field.kind === 'enum') return Array.isArray(value) ? value[0] : value === '' ? undefined : value;
    if (field.kind === 'boolean') return value;
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return undefined;
    if (field.kind === 'number' || field.kind === 'integer') {
        const number = typeof value === 'string' ? Number(value.trim()) : value;
        return typeof number === 'number' && Number.isFinite(number) ? number : value;
    }
    if (field.kind === 'date' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return value.slice(0, 10);
    return typeof value === 'string' ? value.trim() : value;
}

/** The review input of one field, bound to `/<field>`, with its checks. */
function reviewInput(field: ExtractField, id: string): Record<string, unknown> {
    const label = typeof field.property.title === 'string' && field.property.title.trim() ? field.property.title : field.name;
    const value = { '@path': `/${field.name}` };
    const check = (call: string, message: string, extra: Record<string, unknown> = {}) => ({ condition: { '@call': call, args: { value, ...extra } }, message });
    const checks = field.required && field.kind !== 'boolean' ? [check('required', t('blocks.extract.fieldRequired', { field: label }))] : [];
    switch (field.kind) {
        case 'enum':
            return {
                id, component: 'ChoicePicker', label, variant: 'mutuallyExclusive', acceptTypedValue: false, value,
                options: (field.property.enum as string[]).map(option => ({ label: option, value: option })),
                ...(checks.length ? { '@checks': checks } : {})
            };
        case 'boolean':
            return { id, component: 'CheckBox', label, value };
        case 'date':
        case 'date-time':
            return { id, component: 'DateTimeInput', label, value, ...(field.kind === 'date' ? { enableTime: false } : {}), ...(checks.length ? { '@checks': checks } : {}) };
        case 'number':
        case 'integer':
            checks.push(check('numeric', t('blocks.extract.fieldNumber', { field: label })));
            if (field.kind === 'integer') checks.push(check('regex', t('blocks.extract.fieldInteger', { field: label }), { pattern: '^\\s*-?\\d+\\s*$' }));
            return { id, component: 'TextField', label, variant: 'number', value, '@checks': checks };
        default:
            return { id, component: 'TextField', label, value, ...(checks.length ? { '@checks': checks } : {}) };
    }
}

/**
 * The review dialog: one prefilled input per field under the threshold, every field declared in the data model with
 * its extracted value, and one primary action.
 */
function reviewDialog(node: FlowStudioNode, config: FlowStudioExtractConfig, fields: ExtractField[], values: Record<string, unknown>, reviewed: string[]): FlowStudioDialogConfig {
    const shown = fields.filter(field => reviewed.includes(field.name));
    const ids = shown.map((_field, index) => `field-${index + 1}`);
    const dataModel: Record<string, unknown> = {};
    for (const field of fields) {
        if (reviewed.includes(field.name)) dataModel[field.name] = inputValue(field, values[field.name]);
        else if (values[field.name] !== undefined) dataModel[field.name] = values[field.name];
    }
    return {
        title: t('blocks.extract.reviewTitle', { label: node.label }),
        message: t('blocks.extract.reviewMessage', { count: shown.length }),
        surface: {
            components: [{ id: 'root', component: 'Column', children: ids }, ...shown.map((field, index) => reviewInput(field, ids[index]))],
            dataModel
        },
        actions: [{ id: 'save', label: t('blocks.extract.reviewSave'), style: 'primary' }],
        channels: config.channels || ['studio', 'app'],
        outputPath: config.outputPath
    };
}

/**
 * Extract block (D2): asks the node's provider (`runtime.askModel`, so the agent's runners, fallbacks and usage) for
 * the fields of a JSON Schema found in a text or a read document, with a confidence per field. A value that fails its
 * property gets confidence 0. Fields under the threshold open a review dialog (unless `review` is false) and the run
 * waits; the answer resumes the block, whose result is validated against the schema. Without a review an invalid
 * result fails the step. Simulation writes a sample of its output.
 */
export const extractBlock: FlowStudioBlockHandler = {
    type: 'extract',
    configKey: 'extract',
    configSchema: EXTRACT_CONFIG_SCHEMA,
    effect: 'none',
    tool: {
        name: 'extract',
        description: 'Extracts structured fields from a text with a model. "schema" is a JSON Schema of an object whose properties are strings (format "date" or "date-time" allowed), numbers, integers, booleans or enums of texts. Returns { fields, confidence, reviewed, corrected }: the value of each field and how sure the model is of it, from 0 to 1. Fails when a value does not match the schema.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['text'],
            properties: {
                text: { type: 'string', minLength: 1 },
                schema: { type: 'object' }
            }
        },
        toConfig(input, fixed) {
            return { ...pickDefined(input, ['schema']), ...fixed, from: `${FLOW_TOOL_INPUT_PATH}.text`, review: false, outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Extract: asks a model for the fields of "schema" (JSON Schema of an object; properties are strings, with format "date" or "date-time" allowed, numbers, integers, booleans or enums of texts) found in "from" (a state path holding a text or a read document); fields with confidence under "threshold" (default 0.8), or whose value fails the schema, are reviewed by a person in a dialog unless review is false; "provider" as an agent step; writes { fields, confidence, reviewed, corrected } to outputPath.',
        example: {
            schema: { type: 'object', properties: { number: { type: 'string' }, total: { type: 'number' } }, required: ['number', 'total'] },
            from: 'document', threshold: 0.8, outputPath: 'invoice'
        }
    },
    validate(node, issue) {
        validateBlockConfig(extractBlock, node, issue);
        const config = node.extract;
        if (!isRecord(config) || !isRecord(config.schema)) return;
        const schema = config.schema;
        const properties = isRecord(schema.properties) ? schema.properties : undefined;
        if (schema.type !== 'object' || !properties || !Object.keys(properties).length) {
            issue('error', 'extract.schema', t('blocks.extract.schemaObject', { nodeId: node.id }), 'extract.schema');
            return;
        }
        for (const [name, property] of Object.entries(properties)) {
            if (isRecord(property) && property.type === 'string' && property.format !== undefined && property.format !== 'date' && property.format !== 'date-time') {
                issue('error', 'extract.schema', t('blocks.extract.fieldFormat', { nodeId: node.id, field: name, format: String(property.format) }), `extract.schema.properties.${name}.format`);
            } else if (!fieldKindOf(property)) {
                issue('error', 'extract.schema', t('blocks.extract.fieldType', { nodeId: node.id, field: name }), `extract.schema.properties.${name}`);
            }
        }
        for (const name of Array.isArray(schema.required) ? schema.required : []) {
            if (!(String(name) in properties)) issue('error', 'extract.schema', t('blocks.extract.requiredUnknown', { nodeId: node.id, field: String(name) }), 'extract.schema.required');
        }
    },
    async execute(node, context, runtime) {
        const config = node.extract as FlowStudioExtractConfig;
        if (runtime.simulation) return { context: writeStatePath(context, config.outputPath, simulatedExtraction(config)) };
        const text = sourceText(readStatePath(context, config.from));
        if (text === undefined || !text.trim()) throw new Error(runtime.t('blocks.extract.textMissing', { nodeId: node.id, from: config.from }));
        if (!runtime.askModel) throw new Error(runtime.t('blocks.extract.modelMissing'));
        const fields = fieldsOf(config.schema);
        const reply = await runtime.askModel({ ...(config.provider ? { binding: config.provider } : {}), prompt: extractionPrompt(config, text), outputs: [EXTRACTION_OUTPUT] });
        const extracted = readExtraction(reply.output[EXTRACTION_OUTPUT], fields);
        const threshold = config.threshold ?? EXTRACT_DEFAULT_THRESHOLD;
        const reviewed = fields.filter(field => extracted.confidence[field.name] < threshold).map(field => field.name);
        if (config.review !== false && reviewed.length) {
            const dialog = reviewDialog(node, config, fields, extracted.fields, reviewed);
            const problems = dialogSurfaceProblems(dialog);
            if (problems.length) throw new Error(runtime.t('blocks.extract.reviewInvalid', { nodeId: node.id, problems: problems.map(problem => `${problem.path}: ${problem.message}`).join('; ') }));
            if (!runtime.services.dialog) throw new Error(runtime.t('blocks.serviceMissing', { type: 'extract', service: 'dialog' }));
            const request: FlowStudioDialogRequest = {
                runId: runtime.runId, nodeId: node.id, graphId: runtime.graph.id, dialog,
                resolved: { title: dialog.title, ...(dialog.message !== undefined ? { message: dialog.message } : {}), show: [] }
            };
            try {
                await runtime.services.dialog.opened(request);
            } catch (error) {
                runtime.emit('node.output', runtime.t('blocks.dialog.openFailed', { label: node.label, detail: error instanceof Error ? error.message : String(error) }), { channels: dialog.channels });
            }
            const saved: ExtractSaved = { fields: extracted.fields, confidence: extracted.confidence, reviewed };
            const wait: FlowStudioDialogWait = {
                dialog, show: [], openedAt: new Date().toISOString(),
                source: { kind: 'block', type: 'extract' }, saved: saved as unknown as Record<string, unknown>
            };
            runtime.emit('dialog.opened', runtime.t('dialog.event.opened', { title: dialog.title }), { dialog, show: [], openedAt: wait.openedAt, channels: dialog.channels, source: wait.source });
            const interaction: FlowStudioInteractionEnvelope = { type: 'dialog', graphId: runtime.graph.id, nodeId: node.id, label: dialog.title };
            return runtime.pause(interaction, wait as unknown as Record<string, unknown>);
        }
        const errors = schemaErrors(config.schema, extracted.fields);
        if (errors) throw new Error(runtime.t('blocks.extract.invalid', { nodeId: node.id, errors }));
        const result: FlowStudioExtractResult = { fields: extracted.fields, confidence: extracted.confidence, reviewed: [], corrected: [] };
        return { context: writeStatePath(context, config.outputPath, result) };
    },
    async resume(node, context, answer, saved, runtime) {
        const config = node.extract as FlowStudioExtractConfig;
        const fields = fieldsOf(config.schema);
        const values: Record<string, unknown> = isRecord(saved.fields) ? { ...saved.fields } : {};
        const confidence: Record<string, number> = isRecord(saved.confidence) ? { ...saved.confidence } as Record<string, number> : {};
        const reviewed = Array.isArray(saved.reviewed) ? saved.reviewed.map(String) : [];
        const corrected: string[] = [];
        for (const field of fields.filter(item => reviewed.includes(item.name))) {
            if (!(field.name in answer.data)) continue;
            const value = answeredValue(field, answer.data[field.name]);
            if (JSON.stringify(value) !== JSON.stringify(values[field.name])) corrected.push(field.name);
            if (value === undefined) delete values[field.name];
            else values[field.name] = value;
        }
        const errors = schemaErrors(config.schema, values);
        if (errors) throw new Error(runtime.t('blocks.extract.invalid', { nodeId: node.id, errors }));
        const result: FlowStudioExtractResult = { fields: values, confidence, reviewed, corrected };
        return { context: writeStatePath(context, config.outputPath, result) };
    }
};
