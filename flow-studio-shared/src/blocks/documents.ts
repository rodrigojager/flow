import * as path from 'node:path';
import { fileRootsOf } from '../file-roots';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioDocumentContent, FlowStudioDocumentsConfig, FlowStudioWrittenDocument } from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { shortDigest } from './http';
import { writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'documents.summary': 'Reads or converts a document file',
        'documents.toRequired': 'The Documents node "{nodeId}" converts a file but has no "to" format.',
        'documents.formatUnknown': 'The file "{path}" is not a document Flow reads (pdf, docx, xlsx, csv, md, txt or html).',
        'documents.pairUnsupported': 'A {from} file cannot be converted to {to}: Markdown and HTML convert to pdf or docx, xlsx to csv, csv to xlsx.',
        'documents.noTextLayer': 'Page {page} has no text layer (a scanned image?); Flow does no OCR, so its text is empty.'
    },
    'pt-BR': {
        'documents.summary': 'Lê ou converte um arquivo de documento',
        'documents.toRequired': 'O nó Documentos "{nodeId}" converte um arquivo mas não tem o formato "to".',
        'documents.formatUnknown': 'O arquivo "{path}" não é um documento que o Flow lê (pdf, docx, xlsx, csv, md, txt ou html).',
        'documents.pairUnsupported': 'Um arquivo {from} não pode ser convertido para {to}: Markdown e HTML convertem para pdf ou docx, xlsx para csv, csv para xlsx.',
        'documents.noTextLayer': 'A página {page} não tem camada de texto (uma imagem digitalizada?); o Flow não faz OCR, então seu texto fica vazio.'
    }
});

export const DOCUMENTS_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['operation', 'path', 'outputPath'],
    properties: {
        operation: { enum: ['read', 'convert'] },
        path: { type: 'string', minLength: 1 },
        to: { enum: ['pdf', 'docx', 'csv', 'xlsx'] },
        target: { type: 'string', minLength: 1 },
        sheet: { type: 'string', minLength: 1 },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** The formats the Documents block reads, by file extension. */
const READ_FORMATS: Readonly<Record<string, FlowStudioDocumentContent['format']>> = {
    pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', csv: 'csv', md: 'md', markdown: 'md', txt: 'txt', text: 'txt', html: 'html', htm: 'html'
};

/** What each readable format converts to. */
const CONVERSIONS: Readonly<Partial<Record<FlowStudioDocumentContent['format'], ReadonlyArray<NonNullable<FlowStudioDocumentsConfig['to']>>>>> = {
    md: ['pdf', 'docx'], html: ['pdf', 'docx'], xlsx: ['csv'], csv: ['xlsx']
};

/** The document format of a file name by its extension, or undefined when Flow does not read it. */
export function documentFormatOf(file: string): FlowStudioDocumentContent['format'] | undefined {
    const match = /\.([a-z0-9]+)$/i.exec(file.trim());
    return match ? READ_FORMATS[match[1].toLowerCase()] : undefined;
}

/** Whether a file of `from` converts to `to`: md and html to pdf or docx, xlsx to csv, csv to xlsx. */
export function documentConversionSupported(from: FlowStudioDocumentContent['format'], to: NonNullable<FlowStudioDocumentsConfig['to']>): boolean {
    return CONVERSIONS[from]?.includes(to) ?? false;
}

/** The file a conversion writes when it names no `target`: `path` with the new extension. */
export function defaultConversionTarget(file: string, to: NonNullable<FlowStudioDocumentsConfig['to']>): string {
    return file.replace(/\.[^./\\]*$/, '') + `.${to}`;
}

/**
 * Why a path and a conversion cannot work, as a translated message, or undefined. `to` absent checks reading only.
 * A path still holding a placeholder is not checked here: the block checks it again once resolved.
 */
export function documentPathProblem(file: string, to?: FlowStudioDocumentsConfig['to']): string | undefined {
    if (file.includes('{{')) return undefined;
    const format = documentFormatOf(file);
    if (!format) return t('blocks.documents.formatUnknown', { path: file });
    if (to && !documentConversionSupported(format, to)) return t('blocks.documents.pairUnsupported', { from: format, to });
    return undefined;
}

/** What a simulated Documents node writes: a short text read, or a written file of the target format. */
function simulatedDocument(config: FlowStudioDocumentsConfig): FlowStudioDocumentContent | FlowStudioWrittenDocument {
    if (config.operation === 'convert') {
        const format = config.to || 'pdf';
        return { format, path: config.target || defaultConversionTarget(config.path, format), bytes: 0 };
    }
    return { format: 'txt', path: config.path, text: 'Simulated document text.', warnings: [] };
}

/**
 * Documents block (D1): reads a PDF, Word, Excel, CSV, Markdown, text or HTML file into text, pages, tables or rows,
 * or converts Markdown and HTML to PDF or Word, Excel to CSV and CSV to Excel, inside the file roots (no OCR: a page
 * without a text layer is empty text and a warning). Reading needs nothing beyond the file roots; a conversion is a
 * `write` effect and its file becomes a run artifact. Simulation writes a sample of its output.
 */
export const documentsBlock: FlowStudioBlockHandler = {
    type: 'documents',
    configKey: 'documents',
    configSchema: DOCUMENTS_CONFIG_SCHEMA,
    effect: 'write',
    // Only `read` reads alone; an operation not chosen yet (a tool listing) counts as a write.
    effectOf: node => node.documents?.operation === 'read' ? 'read' : 'write',
    tool: {
        name: 'documents',
        description: 'Reads a document file inside the allowed folders, or converts one. operation "read" returns { format, path, text, pages?, tables?, sheets?, columns?, rows?, warnings } for pdf (text per page, no OCR), docx (text and tables), xlsx (sheets, first row as columns; "sheet" reads one), csv, md, txt or html. operation "convert" writes Markdown or HTML as pdf or docx, xlsx as csv ("sheet" picks it, default the first) or csv as xlsx, to "target" (default: path with the new extension), and returns { format, path, bytes }.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['operation', 'path'],
            properties: {
                operation: { type: 'string', enum: ['read', 'convert'] },
                path: { type: 'string', minLength: 1 },
                to: { type: 'string', enum: ['pdf', 'docx', 'csv', 'xlsx'] },
                target: { type: 'string', minLength: 1 },
                sheet: { type: 'string', minLength: 1 }
            }
        },
        toConfig(input, fixed) {
            // Paths are read from the input through placeholders, so a model's text is never resolved as a template.
            const paths: Record<string, unknown> = {};
            if (input.path !== undefined) paths.path = `{{${FLOW_TOOL_INPUT_PATH}.path}}`;
            if (input.target !== undefined) paths.target = `{{${FLOW_TOOL_INPUT_PATH}.target}}`;
            return { ...pickDefined(input, ['operation', 'to', 'sheet']), ...paths, ...fixed, outputPath: FLOW_TOOL_RESULT_PATH };
        }
    },
    authoring: {
        summary: 'Documents: operation "read" turns a pdf, docx, xlsx, csv, md, txt or html file inside the file roots into { format, path, text, pages?, tables?, sheets?, columns?, rows?, warnings }; operation "convert" writes md or html as pdf or docx, xlsx as csv, csv as xlsx ("to", optional "target", default the path with the new extension) and gives { format, path, bytes }; "sheet" picks one xlsx sheet; no OCR; writes the result to outputPath.',
        example: { operation: 'read', path: 'inbox/{{input.event.file}}', outputPath: 'document' }
    },
    validate(node, issue) {
        validateBlockConfig(documentsBlock, node, issue);
        const config = node.documents;
        if (!config || typeof config.path !== 'string') return;
        if (config.operation === 'convert' && !config.to) {
            issue('error', 'documents.to', t('blocks.documents.toRequired', { nodeId: node.id }), 'documents.to');
            return;
        }
        const problem = documentPathProblem(config.path, config.operation === 'convert' ? config.to : undefined);
        if (problem) issue('error', 'documents.path', problem, 'documents.path');
    },
    async execute(node, context, runtime) {
        const config = node.documents as FlowStudioDocumentsConfig;
        if (runtime.simulation) return { context: writeStatePath(context, config.outputPath, simulatedDocument(config)) };
        const service = runtime.services.documents;
        if (!service) throw new Error(runtime.t('blocks.serviceMissing', { type: 'documents', service: 'documents' }));
        const file = runtime.resolveTemplate(config.path, context);
        const target = config.target ? runtime.resolveTemplate(config.target, context) : undefined;
        const roots = fileRootsOf(runtime.graph, node, runtime.workspaceRoot);
        if (config.operation === 'read') {
            const problem = documentPathProblem(file);
            if (problem) throw new Error(problem);
            const content = await service.read({ path: file, ...(config.sheet ? { sheet: config.sheet } : {}), roots }, runtime.signal);
            return { context: writeStatePath(context, config.outputPath, content) };
        }
        const to = config.to as NonNullable<FlowStudioDocumentsConfig['to']>;
        const problem = documentPathProblem(file, to);
        if (problem) throw new Error(problem);
        const request = { path: file, to, ...(target ? { target } : {}), ...(config.sheet ? { sheet: config.sheet } : {}) };
        const digest = shortDigest(request);
        const written = await runtime.withEffect(
            'write',
            `documents:${runtime.runId}:${node.id}:${digest}`,
            () => service.convert({ ...request, roots }, runtime.signal)
        );
        runtime.addArtifact({
            kind: 'file', name: written.path.split('/').pop() || `${node.id}.${written.format}`,
            payload: { path: written.path, format: written.format, bytes: written.bytes },
            uri: path.resolve(roots.workspaceRoot || roots.graph?.[0] || '.', written.path)
        });
        return { context: writeStatePath(context, config.outputPath, written) };
    }
};
