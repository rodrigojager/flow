import * as path from 'node:path';
import { fileRootsOf } from '../file-roots';
import { isRecord } from '../guards';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioGenerateDocumentConfig, FlowStudioWrittenDocument } from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { shortDigest } from './http';
import { documentFormatOf } from './documents';
import { readStatePath, writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'generate_document.summary': 'Writes a PDF, Word, Excel or PowerPoint file',
        'generate_document.templateRequired': 'The Generate document node "{nodeId}" writes {format} but has no "template" or "templatePath".',
        'generate_document.sheetsRequired': 'The Generate document node "{nodeId}" writes xlsx but has no "sheets".',
        'generate_document.templateFormat': 'The template "{path}" is not a Markdown or text file (.md or .txt).',
        'generate_document.targetExtension': 'The target "{target}" does not end in .{format}, the format the node writes.',
        'generate_document.rowsInvalid': 'The sheet "{sheet}" takes its rows from "{from}", which is not a list in the state.'
    },
    'pt-BR': {
        'generate_document.summary': 'Gera um arquivo PDF, Word, Excel ou PowerPoint',
        'generate_document.templateRequired': 'O nó Gerar documento "{nodeId}" grava {format} mas não tem "template" nem "templatePath".',
        'generate_document.sheetsRequired': 'O nó Gerar documento "{nodeId}" grava xlsx mas não tem "sheets".',
        'generate_document.templateFormat': 'O modelo "{path}" não é um arquivo Markdown ou de texto (.md ou .txt).',
        'generate_document.targetExtension': 'O destino "{target}" não termina em .{format}, o formato que o nó grava.',
        'generate_document.rowsInvalid': 'A aba "{sheet}" lê suas linhas de "{from}", que não é uma lista no estado.'
    }
});

export const GENERATE_DOCUMENT_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['format', 'target', 'outputPath'],
    properties: {
        format: { enum: ['pdf', 'docx', 'xlsx', 'pptx'] },
        template: { type: 'string' },
        templatePath: { type: 'string', minLength: 1 },
        sheets: {
            type: 'array', minItems: 1,
            items: {
                type: 'object', additionalProperties: false, required: ['name', 'from'],
                properties: {
                    name: { type: 'string', minLength: 1 },
                    from: { type: 'string', minLength: 1 },
                    columns: {
                        type: 'array',
                        items: {
                            type: 'object', additionalProperties: false, required: ['key'],
                            properties: { key: { type: 'string', minLength: 1 }, label: { type: 'string' } }
                        }
                    }
                }
            }
        },
        target: { type: 'string', minLength: 1 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** One sheet as the documents service writes it: labelled columns and rows keyed by the column keys. */
export interface FlowGeneratedSheet { name: string; columns: Array<{ key: string; label: string }>; rows: Array<Record<string, unknown>> }

/** A sheet description: rows inline, or taken from a state path (dots; a number indexes a list). */
export interface FlowSheetSource { name: string; from?: string; rows?: unknown; columns?: Array<{ key: string; label?: string }> }

/** The value at a dotted state path, where a numeric part also indexes a list (`toolInput.sheets.0.rows`). */
function valueAt(state: unknown, pathValue: string): unknown {
    let cursor = state;
    for (const part of pathValue.split('.').map(item => item.trim()).filter(Boolean)) {
        if (Array.isArray(cursor) && /^\d+$/.test(part)) cursor = cursor[Number(part)];
        else cursor = readStatePath(cursor, part);
        if (cursor === undefined) return undefined;
    }
    return cursor;
}

/**
 * The sheets a Generate document node writes: the rows of each sheet (a non-object row becomes `{ value }`) with its
 * columns, which default to the keys of the first row, each labelled by its key. Throws when the rows are not a list.
 */
export function documentSheets(sheets: FlowSheetSource[], state: unknown): FlowGeneratedSheet[] {
    return sheets.map(sheet => {
        const value = sheet.rows !== undefined ? sheet.rows : sheet.from ? valueAt(state, sheet.from) : undefined;
        if (!Array.isArray(value)) throw new Error(t('blocks.generate_document.rowsInvalid', { sheet: sheet.name, from: sheet.from ?? 'rows' }));
        const rows = value.map(row => isRecord(row) ? row : { value: row });
        const columns = sheet.columns?.length
            ? sheet.columns.map(column => ({ key: column.key, label: column.label || column.key }))
            : Object.keys(rows[0] ?? {}).map(key => ({ key, label: key }));
        return { name: sheet.name, columns, rows };
    });
}

/**
 * Fills `{{state.path}}` placeholders of a document template from `state`, as the engine does for a run: a missing
 * value is empty, a string goes in as it is and any other value as JSON. The CLI uses it for `--data`.
 */
export function fillDocumentTemplate(template: string, state: unknown): string {
    return template.replace(/\{\{([^}]+)\}\}/g, (_match, token: string) => {
        const value = valueAt(state, token.trim());
        if (value === undefined || value === null) return '';
        if (typeof value === 'string') return value;
        try { return JSON.stringify(value); } catch { return String(value); }
    });
}

/**
 * Generate document block (D3): writes a PDF, Word or PowerPoint file from a Markdown template with placeholders
 * (PowerPoint: a title slide from the first `#` heading, one slide per `##` heading), or an Excel file from state
 * rows, inside the file roots. PNG and JPEG images, a Chart block's `png` among them, are embedded. Writing is a
 * `write` effect and the file becomes a run artifact. Simulation writes a sample of its output.
 */
export const generateDocumentBlock: FlowStudioBlockHandler = {
    type: 'generate_document',
    configKey: 'generateDocument',
    configSchema: GENERATE_DOCUMENT_CONFIG_SCHEMA,
    effect: 'write',
    tool: {
        name: 'generate_document',
        description: 'Writes a document file inside the allowed folders and returns { format, path, bytes }. For pdf, docx and pptx give "markdown": headings, paragraphs, lists, tables and images as ![alt](path) with a PNG or JPEG path inside the allowed folders; a pptx gets a title slide from the first "#" heading and one slide per "##" heading. For xlsx give "sheets": [{ name, rows: [objects], columns?: [{ key, label? }] }] (columns default to the keys of the first row). "target" is the file to write.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['format', 'target'],
            properties: {
                format: { type: 'string', enum: ['pdf', 'docx', 'xlsx', 'pptx'] },
                markdown: { type: 'string' },
                sheets: {
                    type: 'array', minItems: 1,
                    items: {
                        type: 'object', additionalProperties: false, required: ['name', 'rows'],
                        properties: {
                            name: { type: 'string', minLength: 1 },
                            rows: { type: 'array', items: { type: 'object' } },
                            columns: {
                                type: 'array',
                                items: {
                                    type: 'object', additionalProperties: false, required: ['key'],
                                    properties: { key: { type: 'string', minLength: 1 }, label: { type: 'string' } }
                                }
                            }
                        }
                    }
                },
                target: { type: 'string', minLength: 1 }
            }
        },
        toConfig(input, fixed) {
            // The model's text is read through placeholders, so it is never resolved as a template itself.
            const config: Record<string, unknown> = pickDefined(input, ['format']);
            if (input.markdown !== undefined) config.template = `{{${FLOW_TOOL_INPUT_PATH}.markdown}}`;
            if (Array.isArray(input.sheets)) {
                config.sheets = input.sheets.map((sheet, index) => {
                    const item = isRecord(sheet) ? sheet : {};
                    return { name: item.name, from: `${FLOW_TOOL_INPUT_PATH}.sheets.${index}.rows`, ...(item.columns !== undefined ? { columns: item.columns } : {}) };
                });
            }
            if (input.target !== undefined) config.target = `{{${FLOW_TOOL_INPUT_PATH}.target}}`;
            return { ...config, ...fixed, outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Generate document: writes "target" inside the file roots as pdf, docx or pptx from a Markdown "template" (or a .md "templatePath") with {{state.path}} placeholders and ![alt](path) PNG or JPEG images, paths relative to the workspace (a chart: ![chart]({{charts.main.png}})); a pptx gets a title slide from the first "#" heading and one slide per "##" heading; or as xlsx from "sheets" ({ name, from: state path of rows, columns?: [{ key, label? }] }, columns default to the first row\'s keys); writes { format, path, bytes } to outputPath.',
        example: { format: 'xlsx', sheets: [{ name: 'Invoices', from: 'invoices' }], target: 'reports/invoices.xlsx', outputPath: 'report' }
    },
    validate(node, issue) {
        validateBlockConfig(generateDocumentBlock, node, issue);
        const config = node.generateDocument;
        if (!config || typeof config.target !== 'string') return;
        if (config.format === 'xlsx') {
            if (!config.sheets?.length) issue('error', 'generate_document.sheets', t('blocks.generate_document.sheetsRequired', { nodeId: node.id }), 'generateDocument.sheets');
        } else if (config.template === undefined && !config.templatePath) {
            issue('error', 'generate_document.template', t('blocks.generate_document.templateRequired', { nodeId: node.id, format: config.format }), 'generateDocument.template');
        } else if (config.templatePath && !config.templatePath.includes('{{') && !['md', 'txt'].includes(documentFormatOf(config.templatePath) || '')) {
            issue('error', 'generate_document.templatePath', t('blocks.generate_document.templateFormat', { path: config.templatePath }), 'generateDocument.templatePath');
        }
        const problem = targetProblem(config.target, config.format);
        if (problem) issue('error', 'generate_document.target', problem, 'generateDocument.target');
    },
    async execute(node, context, runtime) {
        const config = node.generateDocument as FlowStudioGenerateDocumentConfig;
        if (runtime.simulation) {
            const written: FlowStudioWrittenDocument = { format: config.format, path: config.target, bytes: 0 };
            return { context: writeStatePath(context, config.outputPath, written) };
        }
        const service = runtime.services.documents;
        if (!service?.generate) throw new Error(runtime.t('blocks.serviceMissing', { type: 'generate_document', service: 'documents' }));
        const roots = fileRootsOf(runtime.graph, node, runtime.workspaceRoot);
        const target = runtime.resolveTemplate(config.target, context);
        const problem = targetProblem(target, config.format);
        if (problem) throw new Error(problem);
        let request: Parameters<NonNullable<typeof service.generate>>[0];
        if (config.format === 'xlsx') {
            if (!config.sheets?.length) throw new Error(runtime.t('blocks.generate_document.sheetsRequired', { nodeId: node.id }));
            request = { format: config.format, sheets: documentSheets(config.sheets, context), target, roots };
        } else {
            let template = config.template;
            if (template === undefined && config.templatePath) {
                const templatePath = runtime.resolveTemplate(config.templatePath, context);
                if (!['md', 'txt'].includes(documentFormatOf(templatePath) || '')) throw new Error(runtime.t('blocks.generate_document.templateFormat', { path: templatePath }));
                template = (await service.read({ path: templatePath, roots }, runtime.signal)).text;
            }
            if (template === undefined) throw new Error(runtime.t('blocks.generate_document.templateRequired', { nodeId: node.id, format: config.format }));
            request = { format: config.format, markdown: runtime.resolveTemplate(template, context), target, roots };
        }
        const { roots: _roots, ...input } = request;
        const digest = shortDigest(input);
        const generate = service.generate.bind(service);
        const written = await runtime.withEffect<FlowStudioWrittenDocument>('write', `generate_document:${runtime.runId}:${node.id}:${digest}`, () => generate(request, runtime.signal));
        runtime.addArtifact({
            kind: 'file', name: written.path.split('/').pop() || `${node.id}.${written.format}`,
            payload: { path: written.path, format: written.format, bytes: written.bytes },
            uri: path.resolve(roots.workspaceRoot || roots.graph?.[0] || '.', written.path)
        });
        return { context: writeStatePath(context, config.outputPath, written) };
    }
};

/** Why a target cannot hold the format, as a translated message, or undefined; a target with a placeholder waits. */
function targetProblem(target: string, format: FlowStudioGenerateDocumentConfig['format']): string | undefined {
    if (target.includes('{{')) return undefined;
    return target.toLowerCase().endsWith(`.${format}`) ? undefined : t('blocks.generate_document.targetExtension', { target, format });
}
