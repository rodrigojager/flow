import type PptxGenJS from 'pptxgenjs';
import { spansText, type FlowDocBlock, type FlowDocImageData, type FlowDocSpan } from './markup';

/** pptxgenjs, loaded on the first PowerPoint file written so that starting the CLI does not load it. */
function loadPptx(): typeof PptxGenJS {
    return require('pptxgenjs') as typeof PptxGenJS;
}

/** A 16:9 slide in inches, its margin, the title band and the body area under it. */
const SLIDE = { width: 10, height: 5.625, margin: 0.5, titleTop: 0.3, titleHeight: 0.8, bodyTop: 1.25, bodyBottom: 5.3 } as const;
const BODY_FONT_PT = 16;
const TABLE_FONT_PT = 12;
const LINE_INCHES = 0.3;
const TABLE_ROW_INCHES = 0.3;
const GAP_INCHES = 0.15;
const COLUMN_GAP_INCHES = 0.3;

/** One slide: a title and the blocks under it. */
interface SlideContent { title: string; blocks: FlowDocBlock[]; cover: boolean }

/**
 * Splits plain blocks into slides: the first level-1 heading and what comes before the first level-2 heading make
 * the title slide; each level-2 heading (or a later level-1 heading) starts a slide with the blocks up to the next.
 */
function slidesOf(blocks: FlowDocBlock[]): SlideContent[] {
    const slides: SlideContent[] = [];
    let current: SlideContent = { title: '', blocks: [], cover: true };
    let coverTitled = false;
    for (const block of blocks) {
        if (block.kind === 'heading' && block.level === 1 && current.cover && !coverTitled) {
            current.title = spansText(block.spans).trim();
            coverTitled = true;
        } else if (block.kind === 'heading' && block.level <= 2) {
            if (current.title || current.blocks.length) slides.push(current);
            current = { title: spansText(block.spans).trim(), blocks: [], cover: false };
        } else current.blocks.push(block);
    }
    if (current.title || current.blocks.length) slides.push(current);
    return slides;
}

/** Text runs of spans, with bold, italic and links. */
function runs(spans: FlowDocSpan[], extra: PptxGenJS.TextPropsOptions = {}): PptxGenJS.TextProps[] {
    return spans.map(span => ({
        text: span.text,
        options: {
            ...extra,
            ...(span.bold ? { bold: true } : {}),
            ...(span.italic ? { italic: true } : {}),
            ...(span.code ? { fontFace: 'Courier New' } : {}),
            ...(span.link ? { hyperlink: { url: span.link } } : {})
        }
    }));
}

/** Ends a paragraph: its last run breaks the line. */
function paragraph(items: PptxGenJS.TextProps[]): PptxGenJS.TextProps[] {
    if (!items.length) return [{ text: '', options: { breakLine: true } }];
    const last = items[items.length - 1];
    return [...items.slice(0, -1), { ...last, options: { ...last.options, breakLine: true } }];
}

/** The text blocks of a slide (paragraphs, lists, sub-headings, code, missing images) as paragraphs, and their line count. */
function textOf(blocks: FlowDocBlock[], charsPerLine: number): { items: PptxGenJS.TextProps[]; lines: number } {
    const items: PptxGenJS.TextProps[] = [];
    let lines = 0;
    const count = (text: string) => { lines += text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0); };
    for (const block of blocks) {
        switch (block.kind) {
            case 'heading':
                items.push(...paragraph(runs(block.spans, { bold: true })));
                count(spansText(block.spans));
                break;
            case 'paragraph':
                items.push(...paragraph(runs(block.spans)));
                count(spansText(block.spans));
                break;
            case 'list':
                for (const item of block.items) {
                    items.push(...paragraph(runs(item, { bullet: block.ordered ? { type: 'number' } : true })));
                    count(spansText(item) + '  ');
                }
                break;
            case 'code':
                items.push(...paragraph([{ text: block.text, options: { fontFace: 'Courier New' } }]));
                count(block.text);
                break;
            case 'image':
                if (!block.image && block.alt) {
                    items.push(...paragraph([{ text: `[${block.alt}]`, options: { italic: true } }]));
                    count(block.alt);
                }
                break;
            default: break;
        }
    }
    return { items, lines };
}

/** The base64 data pptxgenjs takes for an image. */
function imageData(image: FlowDocImageData): string {
    return `image/${image.type === 'jpg' ? 'jpeg' : 'png'};base64,${Buffer.from(image.bytes).toString('base64')}`;
}

/** Lays out one slide's body in a column: text, then tables, each at its natural height, images share the rest. */
function layoutColumn(slide: PptxGenJS.Slide, blocks: FlowDocBlock[], x: number, width: number, withImages: boolean, withText: boolean): void {
    let y: number = SLIDE.bodyTop;
    const bottom: number = SLIDE.bodyBottom;
    if (withText) {
        const { items, lines } = textOf(blocks, Math.max(20, Math.floor(width * 10.5)));
        if (lines) {
            const height = Math.min(bottom - y, Math.max(LINE_INCHES, lines * LINE_INCHES + 0.1));
            slide.addText(items, { x, y, w: width, h: height, fontSize: BODY_FONT_PT, valign: 'top', fit: 'shrink', margin: 0 });
            y += height + GAP_INCHES;
        }
        for (const block of blocks) {
            if (block.kind !== 'table' || y >= bottom) continue;
            const columns = Math.max(block.header.length, ...block.rows.map(row => row.length), 1);
            const pad = (row: string[]) => Array.from({ length: columns }, (_unused, index) => row[index] ?? '');
            const rows: PptxGenJS.TableRow[] = [
                ...(block.header.length ? [pad(block.header).map(text => ({ text, options: { bold: true, fill: { color: 'EEEEEE' } } }))] : []),
                ...block.rows.map(row => pad(row).map(text => ({ text })))
            ];
            const height = Math.min(bottom - y, rows.length * TABLE_ROW_INCHES);
            slide.addTable(rows, { x, y, w: width, fontSize: TABLE_FONT_PT, border: { type: 'solid', pt: 0.5, color: '999999' }, rowH: TABLE_ROW_INCHES, autoPage: false });
            y += height + GAP_INCHES;
        }
    }
    if (!withImages) return;
    const images = blocks.filter((block): block is Extract<FlowDocBlock, { kind: 'image' }> & { image: FlowDocImageData } => block.kind === 'image' && !!block.image);
    if (!images.length) return;
    const share = Math.max(0.5, (bottom - y - GAP_INCHES * (images.length - 1)) / images.length);
    for (const block of images) {
        const scale = Math.min(width / block.image.width, share / block.image.height);
        const w = block.image.width * scale;
        const h = block.image.height * scale;
        slide.addImage({ data: imageData(block.image), x: x + (width - w) / 2, y, w, h, ...(block.alt ? { altText: block.alt } : {}) });
        y += h + GAP_INCHES;
    }
}

/**
 * Writes plain blocks as a 16:9 PowerPoint deck: a title slide from the first `#` heading (with the text before the
 * first `##` as its subtitle), then one slide per `##` heading with its paragraphs, lists, tables and PNG or JPEG
 * images. A slide with text and images puts the text on the left and the images on the right.
 */
export async function writePptx(blocks: FlowDocBlock[], title?: string): Promise<Buffer> {
    const Pptx = loadPptx();
    const deck = new Pptx();
    deck.layout = 'LAYOUT_16x9';
    deck.author = 'Flow';
    if (title) deck.title = title;
    const slides = slidesOf(blocks);
    if (!slides.length) slides.push({ title: title || '', blocks: [], cover: true });
    const contentWidth = SLIDE.width - 2 * SLIDE.margin;
    for (const content of slides) {
        const slide = deck.addSlide();
        const hasImages = content.blocks.some(block => block.kind === 'image' && block.image);
        if (content.cover && !hasImages && !content.blocks.some(block => block.kind === 'table')) {
            // A plain title slide: the title centred, the text before the first `##` as its subtitle.
            slide.addText(content.title, { x: SLIDE.margin, y: 1.6, w: contentWidth, h: 1.2, fontSize: 36, bold: true, align: 'center', valign: 'middle' });
            const { items } = textOf(content.blocks, 90);
            if (items.length) slide.addText(items, { x: SLIDE.margin, y: 3.0, w: contentWidth, h: 1.6, fontSize: 18, align: 'center', valign: 'top', fit: 'shrink' });
            continue;
        }
        slide.addText(content.title, { x: SLIDE.margin, y: SLIDE.titleTop, w: contentWidth, h: SLIDE.titleHeight, fontSize: 28, bold: true, valign: 'middle', margin: 0 });
        const hasText = content.blocks.some(block => block.kind !== 'image' && block.kind !== 'rule' || block.kind === 'image' && !block.image && !!block.alt);
        if (hasImages && hasText) {
            const half = (contentWidth - COLUMN_GAP_INCHES) / 2;
            layoutColumn(slide, content.blocks, SLIDE.margin, half, false, true);
            layoutColumn(slide, content.blocks, SLIDE.margin + half + COLUMN_GAP_INCHES, half, true, false);
        } else layoutColumn(slide, content.blocks, SLIDE.margin, contentWidth, hasImages, hasText);
    }
    return Buffer.from(await deck.write({ outputType: 'nodebuffer' }) as Uint8Array);
}
