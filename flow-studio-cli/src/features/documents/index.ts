import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { documentSheets, fillDocumentTemplate, t, type FlowSheetSource, type FlowStudioFileRoots } from 'flow-studio-shared';
import { parseJsonOption } from '../../json-option';
import { print, printJson } from '../../print';
import type { FlowFeature, FlowFeatureContext } from '../types';
import { FlowDocumentsService } from './documents-service';

const CONVERT_TARGETS = ['pdf', 'docx', 'csv', 'xlsx'] as const;
const GENERATE_FORMATS = ['pdf', 'docx', 'xlsx', 'pptx'] as const;

const jsonOption = (option: string, raw: string): Promise<unknown> => parseJsonOption(option, raw, 'documents.jsonInvalid');

/**
 * `flow documents generate`: a Markdown template file filled from `--data` (pdf, docx, pptx), or sheets as JSON
 * (`[{ name, rows | from, columns? }]`, `from` a path into `--data`) for xlsx.
 */
async function generateDocument(
    service: FlowDocumentsService,
    options: { format: string; template?: string; sheets?: string; target: string; data?: string },
    roots: FlowStudioFileRoots,
    signal: AbortSignal
) {
    const data = options.data ? await jsonOption('--data', options.data) : {};
    const format = options.format as typeof GENERATE_FORMATS[number];
    const target = path.resolve(options.target);
    if (format === 'xlsx') {
        if (!options.sheets) throw new Error(t('documents.sheetsRequired'));
        const sources = await jsonOption('--sheets', options.sheets);
        if (!Array.isArray(sources)) throw new Error(t('documents.jsonInvalid', { option: '--sheets', detail: 'not a list' }));
        return service.generate({ format, sheets: documentSheets(sources as FlowSheetSource[], data), target, roots }, signal);
    }
    if (!options.template) throw new Error(t('documents.markdownRequired', { format }));
    const template = (await service.read({ path: path.resolve(options.template), roots }, signal)).text;
    return service.generate({ format, markdown: fillDocumentTemplate(template, data), target, roots }, signal);
}

/** The CLI reads and writes inside the workspace; a path is relative to the current folder. */
function workspaceRoots(ctx: FlowFeatureContext): FlowStudioFileRoots {
    return { workspaceRoot: ctx.workspaceRoot, graph: [ctx.workspaceRoot] };
}

/**
 * `flow documents read <path> [--sheet <name>] [--json]` and
 * `flow documents convert <path> --to <pdf|docx|csv|xlsx> [--target <path>] [--json]`.
 * `flow documents generate --format <pdf|docx|xlsx|pptx> (--template <file.md> | --sheets <json|@file>) --target <path> [--data <json|@file>] [--json]` (D3).
 */
const documentsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'documents');
    const { values, positionals } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: {
            sheet: { type: 'string' }, to: { type: 'string' }, target: { type: 'string' },
            format: { type: 'string' }, template: { type: 'string' }, sheets: { type: 'string' }, data: { type: 'string' },
            json: { type: 'boolean' }, workspace: { type: 'string' }
        },
        strict: false,
        allowPositionals: true
    });
    const json = values.json === true || ctx.options.json === true;
    const fail = (error: string) => {
        if (json) printJson({ ok: false, error });
        else print(error);
        process.exitCode = 1;
    };
    const [operation, file] = positionals;
    const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
    const sheet = text(values.sheet);
    const to = text(values.to);
    const target = text(values.target);
    if (operation === 'generate') {
        const format = text(values.format);
        const template = text(values.template);
        const sheets = text(values.sheets);
        if (!format || !target || !template === !sheets) return fail(t('documents.usage'));
        if (!(GENERATE_FORMATS as readonly string[]).includes(format)) return fail(t('documents.formatInvalid', { format }));
        try {
            const data = text(values.data);
            const written = await generateDocument(new FlowDocumentsService(), {
                format, target, ...(template ? { template } : {}), ...(sheets ? { sheets } : {}), ...(data ? { data } : {})
            }, workspaceRoots(ctx), new AbortController().signal);
            if (json) printJson({ ok: true, written });
            else print(t('documents.converted', { path: written.path, bytes: written.bytes }));
        } catch (error) {
            fail(error instanceof Error ? error.message : String(error));
        }
        return;
    }
    if (!file || (operation !== 'read' && operation !== 'convert') || (operation === 'convert' && !to)) return fail(t('documents.usage'));
    if (operation === 'convert' && !(CONVERT_TARGETS as readonly string[]).includes(to as string)) return fail(t('documents.toInvalid', { to }));
    const service = new FlowDocumentsService();
    const roots = workspaceRoots(ctx);
    const signal = new AbortController().signal;
    try {
        if (operation === 'read') {
            const content = await service.read({ path: path.resolve(file), ...(sheet ? { sheet } : {}), roots }, signal);
            if (json) printJson({ ok: true, document: content });
            else {
                print(content.text);
                for (const warning of content.warnings) print(t('documents.warning', { warning }));
            }
            return;
        }
        const written = await service.convert({
            path: path.resolve(file), to: to as typeof CONVERT_TARGETS[number],
            ...(target ? { target: path.resolve(target) } : {}), ...(sheet ? { sheet } : {}), roots
        }, signal);
        if (json) printJson({ ok: true, written });
        else print(t('documents.converted', { path: written.path, bytes: written.bytes }));
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
};

/** Documents (D1, D3): the documents service for the Documents and Generate document blocks, and `flow documents read`, `convert` and `generate`. */
export const documentsFeature: FlowFeature = {
    id: 'documents',
    messages: {
        en: {
            usage: '  flow documents read <path> [--sheet <name>] [--json] [--workspace <folder>]\n  flow documents convert <path> --to <pdf|docx|csv|xlsx> [--target <path>] [--sheet <name>] [--json] [--workspace <folder>]\n  flow documents generate --format <pdf|docx|xlsx|pptx> (--template <file.md> | --sheets <json|@file>) --target <path> [--data <json|@file>] [--json] [--workspace <folder>]',
            toInvalid: 'Unknown conversion format "{to}": use pdf, docx, csv or xlsx.',
            formatInvalid: 'Unknown document format "{format}": use pdf, docx, xlsx or pptx.',
            jsonInvalid: 'The value of {option} is not valid JSON: {detail}',
            sheetsRequired: 'An Excel document needs sheets: a list of { name, rows or from, columns? }.',
            markdownRequired: 'A {format} document needs a Markdown template.',
            converted: 'Wrote {path} ({bytes} bytes).',
            warning: 'Warning: {warning}',
            sheetMissing: 'The workbook has no sheet named "{sheet}".',
            sameFile: 'The conversion of "{path}" would overwrite its own source; give another target.'
        },
        'pt-BR': {
            usage: '  flow documents read <caminho> [--sheet <nome>] [--json] [--workspace <pasta>]\n  flow documents convert <caminho> --to <pdf|docx|csv|xlsx> [--target <caminho>] [--sheet <nome>] [--json] [--workspace <pasta>]\n  flow documents generate --format <pdf|docx|xlsx|pptx> (--template <arquivo.md> | --sheets <json|@arquivo>) --target <caminho> [--data <json|@arquivo>] [--json] [--workspace <pasta>]',
            toInvalid: 'Formato de conversão desconhecido "{to}": use pdf, docx, csv ou xlsx.',
            formatInvalid: 'Formato de documento desconhecido "{format}": use pdf, docx, xlsx ou pptx.',
            jsonInvalid: 'O valor de {option} não é um JSON válido: {detail}',
            sheetsRequired: 'Um documento Excel precisa de abas: uma lista de { name, rows ou from, columns? }.',
            markdownRequired: 'Um documento {format} precisa de um modelo Markdown.',
            converted: 'Gravado {path} ({bytes} bytes).',
            warning: 'Aviso: {warning}',
            sheetMissing: 'A planilha não tem uma aba chamada "{sheet}".',
            sameFile: 'A conversão de "{path}" sobrescreveria o próprio arquivo de origem; informe outro destino.'
        }
    },
    services: () => ({ documents: new FlowDocumentsService() }),
    commands: { documents: documentsCommand }
};

export { FlowDocumentsService, plainImageDestinations } from './documents-service';
export { readDocument, type FlowReadDocument } from './readers';
export { htmlToBlocks, imageInfo, markdownToBlocks, spansText, type FlowDocBlock, type FlowDocImageData, type FlowDocSpan } from './markup';
export { documentTitle, writePdf } from './pdf-writer';
export { writePptx } from './pptx-writer';
export { writeDocx } from './docx-writer';
export { readCsv, readWorkbook, writeCsv, writeWorkbook, type FlowSheet, type FlowSheetTable } from './sheets';
