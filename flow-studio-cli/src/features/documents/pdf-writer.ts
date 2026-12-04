import type * as Fontkit from '@pdf-lib/fontkit';
import type * as PdfLib from 'pdf-lib';
import { FLOW_CHART_ASSETS, readChartAsset } from '../chart/chart-service';
import { spansText, type FlowDocBlock, type FlowDocSpan } from './markup';

/** pdf-lib and fontkit, loaded on the first PDF written so that starting the CLI does not load them. */
function loadPdfLib(): { pdf: typeof PdfLib; fontkit: typeof Fontkit } {
    return { pdf: require('pdf-lib') as typeof PdfLib, fontkit: require('@pdf-lib/fontkit') as typeof Fontkit };
}

const PAGE: { width: number; height: number; margin: number } = { width: 595.28, height: 841.89, margin: 56 };
const BODY_SIZE = 11;
const HEADING_SIZES = [20, 16, 14, 12.5, 12, 11.5];
const LINE_FACTOR = 1.4;
const TABLE_SIZE = 9.5;
const CELL_PADDING = 4;

interface Word { text: string; span: FlowDocSpan; width: number; space: boolean }
type Line = Word[];

/** Lays out plain blocks on A4 pages: wraps lines by measured width, breaks pages, draws tables as grids. */
class PdfLayout {
    private page!: PdfLib.PDFPage;
    private y = 0;
    private readonly contentWidth = PAGE.width - PAGE.margin * 2;

    constructor(
        private readonly lib: typeof PdfLib,
        private readonly document: PdfLib.PDFDocument,
        private readonly font: PdfLib.PDFFont
    ) {
        this.newPage();
    }

    private newPage(): void {
        this.page = this.document.addPage([PAGE.width, PAGE.height]);
        this.y = PAGE.height - PAGE.margin;
    }

    /** Starts a new page unless `height` still fits on this one. */
    private ensure(height: number): void {
        if (this.y - height < PAGE.margin && this.y < PAGE.height - PAGE.margin) this.newPage();
    }

    private gap(points: number): void {
        this.y -= points;
    }

    /** Splits spans into measured words; explicit line breaks are kept as `\n` words. */
    private words(spans: FlowDocSpan[], size: number): Word[] {
        const words: Word[] = [];
        for (const span of spans) {
            for (const piece of span.text.split(/(\n|\s+)/)) {
                if (!piece) continue;
                if (piece === '\n') words.push({ text: '\n', span, width: 0, space: false });
                else if (/^\s+$/.test(piece)) words.push({ text: ' ', span, width: this.font.widthOfTextAtSize(' ', size), space: true });
                else words.push({ text: piece, span, width: this.font.widthOfTextAtSize(piece, size), space: false });
            }
        }
        return words;
    }

    /** Breaks words into lines no wider than `width`; a word wider than a line is cut by characters. */
    private lines(spans: FlowDocSpan[], size: number, width: number): Line[] {
        const lines: Line[] = [];
        let line: Line = [];
        let used = 0;
        const push = () => {
            while (line.length && line[line.length - 1].space) line.pop();
            lines.push(line);
            line = [];
            used = 0;
        };
        for (const word of this.words(spans, size)) {
            if (word.text === '\n') { push(); continue; }
            if (word.space && !line.length) continue;
            if (used + word.width <= width || (!line.length && word.width <= width)) {
                line.push(word);
                used += word.width;
                continue;
            }
            if (word.space) { push(); continue; }
            if (word.width > width) {
                let rest = word.text;
                while (rest) {
                    let count = rest.length;
                    while (count > 1 && this.font.widthOfTextAtSize(rest.slice(0, count), size) > width - used) count -= 1;
                    if (line.length && this.font.widthOfTextAtSize(rest.slice(0, count), size) > width - used) { push(); continue; }
                    const text = rest.slice(0, count);
                    const widthOf = this.font.widthOfTextAtSize(text, size);
                    line.push({ text, span: word.span, width: widthOf, space: false });
                    used += widthOf;
                    rest = rest.slice(count);
                    if (rest) push();
                }
                continue;
            }
            push();
            line.push(word);
            used = word.width;
        }
        if (line.length) push();
        return lines;
    }

    private drawLine(line: Line, x: number, baseline: number, size: number, gray = false): void {
        let cursor = x;
        for (const word of line) {
            if (!word.space) {
                const color = word.span.link ? this.lib.rgb(0.07, 0.33, 0.8) : word.span.code || gray ? this.lib.rgb(0.25, 0.25, 0.25) : this.lib.rgb(0, 0, 0);
                // One regular font only (the packaged asset): bold and italic read as plain text; headings differ by size.
                this.page.drawText(word.text, { x: cursor, y: baseline, size, font: this.font, color });
                if (word.span.link) this.page.drawLine({ start: { x: cursor, y: baseline - 1.5 }, end: { x: cursor + word.width, y: baseline - 1.5 }, thickness: 0.5, color });
            }
            cursor += word.width;
        }
    }

    /** Wrapped text at `x`, breaking pages between lines. */
    private text(spans: FlowDocSpan[], size: number, x = PAGE.margin, width = this.contentWidth, gray = false): void {
        const height = size * LINE_FACTOR;
        for (const line of this.lines(spans, size, width)) {
            this.ensure(height);
            this.y -= height;
            this.drawLine(line, x, this.y + (height - size) / 2 + size * 0.2, size, gray);
        }
    }

    heading(level: number, spans: FlowDocSpan[]): void {
        const size = HEADING_SIZES[Math.min(Math.max(level, 1), 6) - 1];
        this.ensure(size * LINE_FACTOR * 2.5);
        this.gap(size * 0.6);
        this.text(spans.map(span => ({ ...span, bold: true })), size);
        this.gap(size * 0.3);
    }

    paragraph(spans: FlowDocSpan[]): void {
        this.text(spans, BODY_SIZE);
        this.gap(BODY_SIZE * 0.6);
    }

    list(ordered: boolean, items: FlowDocSpan[][]): void {
        const indent = 18;
        items.forEach((item, index) => {
            const marker = ordered ? `${index + 1}.` : '•';
            const height = BODY_SIZE * LINE_FACTOR;
            this.ensure(height);
            const top = this.y;
            this.page.drawText(marker, { x: PAGE.margin + 4, y: top - height + (height - BODY_SIZE) / 2 + BODY_SIZE * 0.2, size: BODY_SIZE, font: this.font });
            this.text(item, BODY_SIZE, PAGE.margin + indent, this.contentWidth - indent);
            if (this.y === top) this.y -= height;
        });
        this.gap(BODY_SIZE * 0.6);
    }

    code(text: string): void {
        for (const raw of text.split('\n')) this.text([{ text: raw || ' ', code: true }], BODY_SIZE - 1, PAGE.margin + 10, this.contentWidth - 10, true);
        this.gap(BODY_SIZE * 0.6);
    }

    rule(): void {
        this.ensure(BODY_SIZE);
        this.gap(BODY_SIZE * 0.5);
        this.page.drawLine({ start: { x: PAGE.margin, y: this.y }, end: { x: PAGE.width - PAGE.margin, y: this.y }, thickness: 0.75, color: this.lib.rgb(0.6, 0.6, 0.6) });
        this.gap(BODY_SIZE * 0.5);
    }

    /** A grid with equal columns; the header row is bold, repeated on each page the table continues on. */
    table(header: string[], rows: string[][]): void {
        const columns = Math.max(header.length, ...rows.map(row => row.length), 1);
        const columnWidth = this.contentWidth / columns;
        const lineHeight = TABLE_SIZE * LINE_FACTOR;
        const layoutRow = (cells: string[], bold: boolean) => {
            const wrapped = Array.from({ length: columns }, (_unused, index) => this.lines([{ text: cells[index] ?? '', bold }], TABLE_SIZE, columnWidth - CELL_PADDING * 2));
            const maxLines = Math.floor((PAGE.height - PAGE.margin * 2 - CELL_PADDING * 2) / lineHeight);
            const clipped = wrapped.map(lines => lines.slice(0, maxLines));
            return { lines: clipped, height: Math.max(1, ...clipped.map(lines => lines.length)) * lineHeight + CELL_PADDING * 2 };
        };
        const drawRow = (row: ReturnType<typeof layoutRow>) => {
            const top = this.y;
            row.lines.forEach((lines, index) => {
                const x = PAGE.margin + index * columnWidth;
                this.page.drawRectangle({ x, y: top - row.height, width: columnWidth, height: row.height, borderColor: this.lib.rgb(0.55, 0.55, 0.55), borderWidth: 0.5 });
                lines.forEach((line, lineIndex) => {
                    const baseline = top - CELL_PADDING - (lineIndex + 1) * lineHeight + (lineHeight - TABLE_SIZE) / 2 + TABLE_SIZE * 0.2;
                    this.drawLine(line, x + CELL_PADDING, baseline, TABLE_SIZE);
                });
            });
            this.y = top - row.height;
        };
        const head = header.length ? layoutRow(header, true) : undefined;
        if (head) {
            this.ensure(head.height * 2);
            drawRow(head);
        }
        for (const cells of rows) {
            const row = layoutRow(cells, false);
            if (this.y - row.height < PAGE.margin) {
                this.newPage();
                if (head) drawRow(head);
            }
            drawRow(row);
        }
        this.gap(BODY_SIZE * 0.8);
    }

    async image(block: Extract<FlowDocBlock, { kind: 'image' }>): Promise<void> {
        if (!block.image) {
            if (block.alt) this.paragraph([{ text: `[${block.alt}]`, italic: true }]);
            return;
        }
        const embedded = block.image.type === 'png' ? await this.document.embedPng(block.image.bytes) : await this.document.embedJpg(block.image.bytes);
        const maxHeight = (PAGE.height - PAGE.margin * 2) / 2;
        const scale = Math.min(1, this.contentWidth / embedded.width, maxHeight / embedded.height);
        const width = embedded.width * scale;
        const height = embedded.height * scale;
        this.ensure(height);
        this.y -= height;
        this.page.drawImage(embedded, { x: PAGE.margin, y: this.y, width, height });
        this.gap(BODY_SIZE * 0.8);
    }
}

/**
 * Writes plain blocks as an A4 PDF in DejaVu Sans (the font the Chart block ships, so it works in the packaged
 * runtime): readable text, simple tables and PNG or JPEG images, not a styled report.
 */
export async function writePdf(blocks: FlowDocBlock[], title?: string): Promise<Buffer> {
    const { pdf, fontkit } = loadPdfLib();
    const document = await pdf.PDFDocument.create();
    document.registerFontkit(fontkit as unknown as Parameters<PdfLib.PDFDocument['registerFontkit']>[0]);
    if (title) document.setTitle(title);
    document.setProducer('Flow');
    document.setCreator('Flow');
    const font = await document.embedFont(await readChartAsset(FLOW_CHART_ASSETS.font), { subset: true });
    const layout = new PdfLayout(pdf, document, font);
    for (const block of blocks) {
        switch (block.kind) {
            case 'heading': layout.heading(block.level, block.spans); break;
            case 'paragraph': layout.paragraph(block.spans); break;
            case 'list': layout.list(block.ordered, block.items); break;
            case 'table': layout.table(block.header, block.rows); break;
            case 'code': layout.code(block.text); break;
            case 'rule': layout.rule(); break;
            case 'image': await layout.image(block); break;
        }
    }
    return Buffer.from(await document.save());
}

/** The first heading's text, used as a document title. */
export function documentTitle(blocks: FlowDocBlock[]): string | undefined {
    const heading = blocks.find(block => block.kind === 'heading');
    return heading && heading.kind === 'heading' ? spansText(heading.spans).trim() || undefined : undefined;
}
