import type * as ExcelJS from 'exceljs';

/** One sheet as Flow reads it: the first row gives the columns, each other row is a record keyed by them. */
export interface FlowSheet { name: string; columns: string[]; rows: Array<Record<string, unknown>> }

/** One sheet to write: its header and its rows as cells in column order. */
export interface FlowSheetTable { name: string; header: string[]; rows: unknown[][] }

/** exceljs, loaded on the first workbook so that starting the CLI does not load it. */
function loadExcel(): typeof ExcelJS {
    return require('exceljs') as typeof ExcelJS;
}

/** Excel limits a sheet name to 31 characters without `[]:*?/\`. */
export function sheetName(name: string, fallback = 'Sheet1'): string {
    const clean = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31);
    return clean || fallback;
}

/**
 * Parses CSV text as RFC 4180: fields separated by commas, rows by CRLF or LF, a field in double quotes may hold
 * commas, line breaks and doubled quotes. A trailing line break adds no row.
 */
export function readCsv(text: string): string[][] {
    const source = text.replace(/^﻿/, '');
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (quoted) {
            if (char === '"') {
                if (source[index + 1] === '"') { field += '"'; index += 2; continue; }
                quoted = false;
            } else field += char;
            index += 1;
            continue;
        }
        if (char === '"' && field === '') quoted = true;
        else if (char === ',') { row.push(field); field = ''; }
        else if (char === '\n' || char === '\r') {
            row.push(field); rows.push(row); row = []; field = '';
            if (char === '\r' && source[index + 1] === '\n') index += 1;
        } else field += char;
        index += 1;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
}

/** Writes rows as RFC 4180 CSV with CRLF line breaks; a field with a comma, a quote or a line break is quoted. */
export function writeCsv(rows: unknown[][]): string {
    const field = (value: unknown): string => {
        const text = csvValue(value);
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return rows.map(row => row.map(field).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
}

function csvValue(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
}

/** Column names from a header row: blank names become `column<N>`, repeated names get `_2`, `_3`. */
export function columnNames(header: unknown[]): string[] {
    const seen = new Map<string, number>();
    return header.map((value, index) => {
        const base = csvValue(value).trim() || `column${index + 1}`;
        const count = (seen.get(base) || 0) + 1;
        seen.set(base, count);
        return count === 1 ? base : `${base}_${count}`;
    });
}

/** Records from a table whose first row is the header. */
export function tableRecords(table: unknown[][]): { columns: string[]; rows: Array<Record<string, unknown>> } {
    const [header = [], ...body] = table;
    const width = Math.max(header.length, ...body.map(row => row.length));
    const columns = columnNames(Array.from({ length: width }, (_unused, index) => header[index]));
    const rows = body.map(row => Object.fromEntries(columns.map((column, index) => [column, row[index] ?? ''])));
    return { columns, rows };
}

/** A CSV field as an Excel value: a plain decimal number becomes a number, anything else stays text. */
export function csvCellValue(text: string): string | number {
    return /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text) ? Number(text) : text;
}

/** One cell's value as plain data: formulas give their result, rich text and links their text, dates stay dates. */
function cellValue(cell: ExcelJS.Cell): unknown {
    const value = cell.value as unknown;
    if (value === null || value === undefined) return '';
    if (value instanceof Date || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    if ('result' in record) return record.result ?? '';
    if ('richText' in record || 'text' in record || 'hyperlink' in record) return cell.text;
    if ('error' in record) return String(record.error);
    return cell.text;
}

function sheetTable(sheet: ExcelJS.Worksheet): unknown[][] {
    const table: unknown[][] = [];
    const width = sheet.actualColumnCount || sheet.columnCount;
    sheet.eachRow({ includeEmpty: true }, (row, number) => {
        const cells: unknown[] = [];
        for (let column = 1; column <= width; column += 1) cells.push(cellValue(row.getCell(column)));
        table[number - 1] = cells;
    });
    for (let index = 0; index < table.length; index += 1) if (!table[index]) table[index] = [];
    while (table.length && table[table.length - 1].every(value => value === '')) table.pop();
    return table;
}

/** The sheets of a workbook as tables (first row the header); `only` keeps one sheet, by name. */
export async function readWorkbookTables(bytes: Buffer, only?: string): Promise<Array<{ name: string; table: unknown[][] }>> {
    const workbook = new (loadExcel().Workbook)();
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    return workbook.worksheets.filter(sheet => only === undefined || sheet.name === only).map(sheet => ({ name: sheet.name, table: sheetTable(sheet) }));
}

/** The sheets of a workbook as records; `only` keeps one sheet, by name. */
export async function readWorkbook(bytes: Buffer, only?: string): Promise<FlowSheet[]> {
    return (await readWorkbookTables(bytes, only)).map(({ name, table }) => ({ name, ...tableRecords(table) }));
}

/** Writes sheets to an xlsx workbook: a bold header row, then the rows. */
export async function writeWorkbook(sheets: FlowSheetTable[]): Promise<Buffer> {
    const workbook = new (loadExcel().Workbook)();
    const used = new Set<string>();
    for (const [index, sheet] of sheets.entries()) {
        let name = sheetName(sheet.name, `Sheet${index + 1}`);
        while (used.has(name.toLowerCase())) name = sheetName(`${name.slice(0, 28)} ${index + 1}`);
        used.add(name.toLowerCase());
        const worksheet = workbook.addWorksheet(name);
        if (sheet.header.length) {
            worksheet.addRow(sheet.header);
            worksheet.getRow(1).font = { bold: true };
        }
        for (const row of sheet.rows) worksheet.addRow(row.map(value => value === undefined || value === null ? '' : value instanceof Date || typeof value !== 'object' ? value : JSON.stringify(value)));
    }
    return Buffer.from(await workbook.xlsx.writeBuffer());
}
