import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
    defaultConversionTarget,
    documentConversionSupported,
    documentFormatOf,
    resolveInsideFileRoots,
    t,
    workspaceRelative,
    type FlowStudioDocumentContent,
    type FlowStudioDocumentsService,
    type FlowStudioFileRoots,
    type FlowStudioWrittenDocument
} from 'flow-studio-shared';
import { writeDocx } from './docx-writer';
import { htmlToBlocks, imageInfo, markdownToBlocks, type FlowDocBlock } from './markup';
import { documentTitle, writePdf } from './pdf-writer';
import { writePptx } from './pptx-writer';
import { readDocument } from './readers';
import { readCsv, readWorkbookTables, csvCellValue, writeCsv, writeWorkbook, sheetName } from './sheets';

type ConvertTarget = 'pdf' | 'docx' | 'csv' | 'xlsx';
type GenerateRequest = Parameters<NonNullable<FlowStudioDocumentsService['generate']>>[0];

/**
 * Makes each Markdown image destination safe for the lexer: backslashes (a Windows path, where `\.` would read as an
 * escape) become forward slashes, and the destination goes in angle brackets so that spaces survive.
 */
export function plainImageDestinations(markdown: string): string {
    return markdown.replace(/(!\[[^\]\n]*\]\()([^)\n]*)\)/g, (_whole, head: string, inner: string) => {
        const titled = /^(.*?)(\s+"[^"]*")\s*$/.exec(inner);
        const destination = (titled ? titled[1] : inner).trim().replace(/^<(.*)>$/, '$1').replace(/\\/g, '/');
        return `${head}<${destination}>${titled ? titled[2] : ''})`;
    });
}

/**
 * The documents service (D1): reads documents into text, pages, tables and rows, and converts Markdown and HTML to
 * PDF and Word, Excel to CSV and CSV to Excel, and generates PDF, Word, PowerPoint and Excel files (D3). Every path goes through the file roots; results carry
 * workspace-relative paths.
 */
export class FlowDocumentsService implements FlowStudioDocumentsService {
    async read(request: { path: string; sheet?: string; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioDocumentContent> {
        const absolute = await resolveInsideFileRoots(request.path, request.roots, 'read');
        const content = await readDocument(absolute, { ...(request.sheet !== undefined ? { sheet: request.sheet } : {}), signal });
        return { ...content, path: workspaceRelative(absolute, request.roots) };
    }

    async convert(request: { path: string; to: ConvertTarget; target?: string; sheet?: string; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioWrittenDocument> {
        const from = documentFormatOf(request.path);
        if (!from) throw new Error(t('blocks.documents.formatUnknown', { path: request.path }));
        if (!documentConversionSupported(from, request.to)) throw new Error(t('blocks.documents.pairUnsupported', { from, to: request.to }));
        const source = await resolveInsideFileRoots(request.path, request.roots, 'read');
        const target = await resolveInsideFileRoots(request.target || defaultConversionTarget(request.path, request.to), request.roots, 'write');
        if (path.resolve(source).toLowerCase() === path.resolve(target).toLowerCase()) throw new Error(t('documents.sameFile', { path: request.path }));
        const bytes = await readFile(source);
        signal.throwIfAborted();
        let output: Buffer;
        if (from === 'md' || from === 'html') {
            const text = bytes.toString('utf8');
            const blocks = from === 'md' ? markdownToBlocks(text) : htmlToBlocks(text);
            await this.loadImages(blocks, path.dirname(source), request.roots);
            const title = documentTitle(blocks);
            output = request.to === 'pdf' ? await writePdf(blocks, title) : await writeDocx(blocks, title);
        } else if (from === 'xlsx') {
            const sheets = await readWorkbookTables(bytes);
            const sheet = request.sheet !== undefined ? sheets.find(item => item.name === request.sheet) : sheets[0];
            if (!sheet) throw new Error(t('documents.sheetMissing', { sheet: request.sheet ?? '' }));
            output = Buffer.from(writeCsv(sheet.table), 'utf8');
        } else {
            const [header = [], ...rows] = readCsv(bytes.toString('utf8'));
            const name = sheetName(path.basename(source).replace(/\.[^.]*$/, ''));
            output = await writeWorkbook([{ name, header, rows: rows.map(row => row.map(csvCellValue)) }]);
        }
        signal.throwIfAborted();
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, output);
        return { format: request.to, path: workspaceRelative(target, request.roots), bytes: output.length };
    }

    /**
     * Writes a generated document (D3): PDF, Word or PowerPoint from Markdown whose PNG and JPEG images (paths
     * relative to the workspace) are embedded, or Excel from sheets of rows. The target must be inside the roots.
     */
    async generate(request: GenerateRequest, signal: AbortSignal): Promise<FlowStudioWrittenDocument> {
        const target = await resolveInsideFileRoots(request.target, request.roots, 'write');
        let output: Buffer;
        if (request.format === 'xlsx') {
            if (!request.sheets?.length) throw new Error(t('documents.sheetsRequired'));
            output = await writeWorkbook(request.sheets.map(sheet => ({
                name: sheet.name,
                header: sheet.columns.map(column => column.label),
                rows: sheet.rows.map(row => sheet.columns.map(column => row[column.key]))
            })));
        } else {
            if (request.markdown === undefined) throw new Error(t('documents.markdownRequired', { format: request.format }));
            const blocks = markdownToBlocks(plainImageDestinations(request.markdown));
            await this.loadImages(blocks, path.resolve(request.roots.workspaceRoot || request.roots.graph?.[0] || process.cwd()), request.roots);
            signal.throwIfAborted();
            const title = documentTitle(blocks);
            output = request.format === 'pdf' ? await writePdf(blocks, title)
                : request.format === 'docx' ? await writeDocx(blocks, title)
                    : await writePptx(blocks, title);
        }
        signal.throwIfAborted();
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, output);
        return { format: request.format, path: workspaceRelative(target, request.roots), bytes: output.length };
    }

    /**
     * Fills each image block whose `src` is a PNG or JPEG file inside the roots (relative to the source document);
     * a remote, missing or other image keeps its alt text only.
     */
    private async loadImages(blocks: FlowDocBlock[], folder: string, roots: FlowStudioFileRoots): Promise<void> {
        for (const block of blocks) {
            if (block.kind !== 'image' || !block.src || /^[a-z][a-z0-9+.-]*:/i.test(block.src) && !/^[a-z]:[\\/]/i.test(block.src)) continue;
            try {
                const absolute = await resolveInsideFileRoots(path.resolve(folder, decodeURI(block.src)), roots, 'read');
                const bytes = new Uint8Array(await readFile(absolute));
                const info = imageInfo(bytes);
                if (info) block.image = { bytes, ...info };
            } catch {
                // An image outside the roots or missing is left out; its alt text stands in for it.
            }
        }
    }
}
