import { readFile } from 'node:fs/promises';
import type * as Cheerio from 'cheerio';
import { documentFormatOf, t, type FlowStudioDocumentContent } from 'flow-studio-shared';
import { pageText as htmlPageText } from '../http-rss/http-service';
import { readPdfPages } from './pdfjs';
import { readCsv, readWorkbookTables, tableRecords } from './sheets';

/** The part of mammoth Flow uses (it ships no types). */
interface Mammoth { convertToHtml(input: { buffer: Buffer }): Promise<{ value: string; messages: Array<{ type: string; message: string }> }> }

/** mammoth, loaded on the first Word file read so that starting the CLI does not load it. */
function loadMammoth(): Mammoth {
    return require('mammoth') as Mammoth;
}

/** cheerio, loaded on the first Word file read so that starting the CLI does not load it. */
function loadCheerio(): typeof Cheerio {
    return require('cheerio') as typeof Cheerio;
}

/** What `readDocument` returns before the service adds the workspace-relative path. */
export type FlowReadDocument = Omit<FlowStudioDocumentContent, 'path'>;

export interface FlowReadOptions { sheet?: string; signal?: AbortSignal }

function plainText(bytes: Buffer): string {
    return bytes.toString('utf8').replace(/^﻿/, '');
}

function cellText(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (value instanceof Date) return value.toISOString();
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Tables as text: one line per row, cells separated by tabs. */
function tableText(table: unknown[][]): string {
    return table.map(row => row.map(cellText).join('\t')).join('\n');
}

async function readPdf(bytes: Buffer, options: FlowReadOptions): Promise<FlowReadDocument> {
    const texts = await readPdfPages(bytes, options.signal);
    const pages = texts.map((text, index) => ({ number: index + 1, text }));
    const warnings = pages.filter(page => !page.text).map(page => t('blocks.documents.noTextLayer', { page: page.number }));
    return { format: 'pdf', text: texts.join('\n\n').trim(), pages, warnings };
}

/** Word: mammoth's HTML, then the text of its blocks and its tables with cheerio. */
async function readDocx(bytes: Buffer): Promise<FlowReadDocument> {
    const converted = await loadMammoth().convertToHtml({ buffer: bytes });
    const $ = loadCheerio().load(converted.value);
    const tables: string[][][] = $('table').toArray().filter(table => $(table).parents('table').length === 0).map(table => (
        $(table).find('tr').toArray().filter(row => $(row).closest('table')[0] === table)
            .map(row => $(row).children('td, th').toArray().map(cell => $(cell).text().replace(/\s+/g, ' ').trim()))
    ));
    const lines: string[] = [];
    let tableIndex = 0;
    // mammoth's HTML is a flat list of blocks; its top-level tables come in the order of `tables`.
    $('body').children().each((_index, element) => {
        const name = (element as { name?: string }).name;
        if (name === 'table') {
            const table = tables[tableIndex++];
            if (table) lines.push(tableText(table));
            return;
        }
        if (name === 'ul' || name === 'ol') {
            $(element).find('li').each((_item, item) => { lines.push(`- ${$(item).clone().children('ul, ol').remove().end().text().trim()}`); });
            return;
        }
        const text = $(element).text().trim();
        if (text) lines.push(text);
    });
    const warnings = converted.messages.filter(message => message.type === 'error').map(message => message.message);
    return { format: 'docx', text: lines.join('\n'), tables, warnings };
}

async function readXlsx(bytes: Buffer, options: FlowReadOptions): Promise<FlowReadDocument> {
    const tables = await readWorkbookTables(bytes, options.sheet);
    if (options.sheet !== undefined && !tables.length) throw new Error(t('documents.sheetMissing', { sheet: options.sheet }));
    const sheets = tables.map(({ name, table }) => ({ name, ...tableRecords(table) }));
    const text = tables.map(({ name, table }) => `# ${name}\n${tableText(table)}`).join('\n\n');
    return { format: 'xlsx', text, sheets, warnings: [] };
}

function readCsvDocument(bytes: Buffer): FlowReadDocument {
    const text = plainText(bytes);
    const { columns, rows } = tableRecords(readCsv(text));
    return { format: 'csv', text, columns, rows, warnings: [] };
}

/**
 * Reads a document by its extension: PDF text per page with pdf.js (a page without text is empty text and a
 * warning; no OCR), Word text and tables, Excel sheets (first row as columns), CSV rows, Markdown and text as they
 * are, HTML as its visible text.
 */
export async function readDocument(absolutePath: string, options: FlowReadOptions = {}): Promise<FlowReadDocument> {
    const format = documentFormatOf(absolutePath);
    if (!format) throw new Error(t('blocks.documents.formatUnknown', { path: absolutePath }));
    const bytes = await readFile(absolutePath);
    options.signal?.throwIfAborted();
    switch (format) {
        case 'pdf': return readPdf(bytes, options);
        case 'docx': return readDocx(bytes);
        case 'xlsx': return readXlsx(bytes, options);
        case 'csv': return readCsvDocument(bytes);
        case 'html': return { format, text: htmlPageText(plainText(bytes)), warnings: [] };
        default: return { format, text: plainText(bytes), warnings: [] };
    }
}
