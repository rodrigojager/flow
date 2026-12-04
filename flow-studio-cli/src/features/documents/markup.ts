import type * as Cheerio from 'cheerio';
import type * as Marked from 'marked';

/** A run of text with one style. */
export interface FlowDocSpan { text: string; bold?: boolean; italic?: boolean; code?: boolean; link?: string }

/** An image the writers embed: PNG or JPEG bytes with their pixel size. */
export interface FlowDocImageData { bytes: Uint8Array; type: 'png' | 'jpg'; width: number; height: number }

/** One block of a plain document, what the PDF and Word writers lay out. */
export type FlowDocBlock =
    | { kind: 'heading'; level: number; spans: FlowDocSpan[] }
    | { kind: 'paragraph'; spans: FlowDocSpan[] }
    | { kind: 'list'; ordered: boolean; items: FlowDocSpan[][] }
    | { kind: 'table'; header: string[]; rows: string[][] }
    /** `src` as written in the source; `image` is filled by the service when the file is a PNG or JPEG inside the roots. */
    | { kind: 'image'; src: string; alt: string; image?: FlowDocImageData }
    | { kind: 'code'; text: string }
    | { kind: 'rule' };

/** marked, loaded on the first Markdown document so that starting the CLI does not load it. */
function loadMarked(): typeof Marked {
    return require('marked') as typeof Marked;
}

/** cheerio, loaded on the first HTML document so that starting the CLI does not load it. */
function loadCheerio(): typeof Cheerio {
    return require('cheerio') as typeof Cheerio;
}

type InlineStyle = Omit<FlowDocSpan, 'text'>;

/** The plain text of a list of spans. */
export function spansText(spans: FlowDocSpan[]): string {
    return spans.map(span => span.text).join('');
}

function decodeEntities(text: string): string {
    return text.replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_whole, name: string) => (
        { amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'', '#x27': '\'', nbsp: ' ' } as Record<string, string>
    )[name]);
}

/** Adjacent spans with the same style become one; empty spans go. */
function mergeSpans(spans: FlowDocSpan[]): FlowDocSpan[] {
    const merged: FlowDocSpan[] = [];
    for (const span of spans) {
        if (!span.text) continue;
        const last = merged[merged.length - 1];
        if (last && last.bold === span.bold && last.italic === span.italic && last.code === span.code && last.link === span.link) last.text += span.text;
        else merged.push({ ...span });
    }
    return merged;
}

function styled(text: string, style: InlineStyle): FlowDocSpan {
    const span: FlowDocSpan = { text };
    if (style.bold) span.bold = true;
    if (style.italic) span.italic = true;
    if (style.code) span.code = true;
    if (style.link) span.link = style.link;
    return span;
}

// ---------- Markdown ----------

/** Inline Markdown tokens as spans; inline images are taken out into `images`. */
function markdownSpans(tokens: Marked.Token[] | undefined, style: InlineStyle, images: Array<{ src: string; alt: string }>): FlowDocSpan[] {
    const spans: FlowDocSpan[] = [];
    for (const token of tokens || []) {
        const item = token as Marked.Token & { tokens?: Marked.Token[]; text?: string; href?: string };
        switch (token.type) {
            case 'strong': spans.push(...markdownSpans(item.tokens, { ...style, bold: true }, images)); break;
            case 'em': spans.push(...markdownSpans(item.tokens, { ...style, italic: true }, images)); break;
            case 'del': spans.push(...markdownSpans(item.tokens, style, images)); break;
            case 'link': spans.push(...markdownSpans(item.tokens, { ...style, link: item.href }, images)); break;
            case 'codespan': spans.push(styled(decodeEntities(item.text || ''), { ...style, code: true })); break;
            case 'br': spans.push(styled('\n', style)); break;
            case 'image': images.push({ src: item.href || '', alt: item.text || '' }); break;
            case 'html': break;
            case 'text':
                if (item.tokens?.length) spans.push(...markdownSpans(item.tokens, style, images));
                else spans.push(styled(decodeEntities(item.text || ''), style));
                break;
            default:
                spans.push(styled(decodeEntities(item.text || ''), style));
        }
    }
    return spans;
}

function markdownBlocks(tokens: Marked.Token[], blocks: FlowDocBlock[]): void {
    for (const token of tokens) {
        const images: Array<{ src: string; alt: string }> = [];
        switch (token.type) {
            case 'heading': {
                const heading = token as Marked.Tokens.Heading;
                blocks.push({ kind: 'heading', level: heading.depth, spans: mergeSpans(markdownSpans(heading.tokens, {}, images)) });
                break;
            }
            case 'paragraph': {
                const spans = mergeSpans(markdownSpans((token as Marked.Tokens.Paragraph).tokens, {}, images));
                if (spansText(spans).trim()) blocks.push({ kind: 'paragraph', spans });
                break;
            }
            case 'list': {
                const list = token as Marked.Tokens.List;
                const items = list.items.map(item => mergeSpans(item.tokens.flatMap(child => {
                    const nested = child as Marked.Token & { tokens?: Marked.Token[]; text?: string };
                    if (child.type === 'list') return [];
                    return nested.tokens ? markdownSpans(nested.tokens, {}, images) : [styled(decodeEntities(nested.text || ''), {})];
                })));
                blocks.push({ kind: 'list', ordered: list.ordered, items });
                // Nested lists follow as their own lists.
                for (const item of list.items) markdownBlocks(item.tokens.filter(child => child.type === 'list'), blocks);
                break;
            }
            case 'table': {
                const table = token as Marked.Tokens.Table;
                const cell = (value: Marked.Tokens.TableCell) => spansText(markdownSpans(value.tokens, {}, images));
                blocks.push({ kind: 'table', header: table.header.map(cell), rows: table.rows.map(row => row.map(cell)) });
                break;
            }
            case 'code': blocks.push({ kind: 'code', text: (token as Marked.Tokens.Code).text }); break;
            case 'hr': blocks.push({ kind: 'rule' }); break;
            case 'blockquote': markdownBlocks((token as Marked.Tokens.Blockquote).tokens, blocks); break;
            case 'html': {
                const html = (token as Marked.Tokens.HTML).text;
                if (html.trim()) blocks.push(...htmlToBlocks(html));
                break;
            }
            case 'text': {
                const text = token as Marked.Tokens.Text;
                const spans = mergeSpans(text.tokens ? markdownSpans(text.tokens, {}, images) : [styled(text.text, {})]);
                if (spansText(spans).trim()) blocks.push({ kind: 'paragraph', spans });
                break;
            }
            default: break;
        }
        for (const image of images) blocks.push({ kind: 'image', src: image.src, alt: image.alt });
    }
}

/** A Markdown document as plain blocks, with marked's lexer. */
export function markdownToBlocks(markdown: string): FlowDocBlock[] {
    const blocks: FlowDocBlock[] = [];
    markdownBlocks(loadMarked().lexer(markdown.replace(/^﻿/, '')), blocks);
    return blocks;
}

// ---------- HTML ----------

type CheerioRoot = ReturnType<typeof Cheerio.load>;
type AnyNode = Parameters<CheerioRoot>[0] & { type?: string; name?: string; data?: string; children?: AnyNode[]; attribs?: Record<string, string> };

const HTML_SKIPPED = new Set(['script', 'style', 'template', 'noscript', 'head', 'title', 'meta', 'link']);
const HTML_CONTAINERS = new Set(['html', 'body', 'div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'blockquote', 'figure', 'figcaption', 'form', 'center']);

function collapse(text: string): string {
    return text.replace(/[ \t\r\n\f]+/g, ' ');
}

function htmlSpans(node: AnyNode, style: InlineStyle, images: Array<{ src: string; alt: string }>): FlowDocSpan[] {
    if (node.type === 'text') return [styled(collapse(node.data || ''), style)];
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') return [];
    const name = (node.name || '').toLowerCase();
    if (HTML_SKIPPED.has(name)) return [];
    if (name === 'br') return [styled('\n', style)];
    if (name === 'img') {
        images.push({ src: node.attribs?.src || '', alt: node.attribs?.alt || '' });
        return [];
    }
    const next: InlineStyle = { ...style };
    if (name === 'b' || name === 'strong') next.bold = true;
    if (name === 'i' || name === 'em') next.italic = true;
    if (name === 'code' || name === 'kbd' || name === 'samp') next.code = true;
    if (name === 'a' && node.attribs?.href) next.link = node.attribs.href;
    return (node.children || []).flatMap(child => htmlSpans(child, next, images));
}

function trimSpans(spans: FlowDocSpan[]): FlowDocSpan[] {
    const merged = mergeSpans(spans);
    if (merged.length) {
        merged[0].text = merged[0].text.replace(/^\s+/, '');
        merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/\s+$/, '');
    }
    return mergeSpans(merged);
}

function cellText($: CheerioRoot, cell: AnyNode): string {
    return collapse($(cell).text()).trim();
}

function htmlTable($: CheerioRoot, table: AnyNode): FlowDocBlock {
    const rows = $(table).find('tr').toArray().filter(row => $(row).closest('table')[0] === table)
        .map(row => $(row).children('th, td').toArray().map(cell => cellText($, cell as AnyNode)));
    const firstRow = $(table).find('tr').first();
    const hasHeader = firstRow.children('th').length > 0 && firstRow.children('td').length === 0;
    return hasHeader ? { kind: 'table', header: rows[0] || [], rows: rows.slice(1) } : { kind: 'table', header: [], rows };
}

function htmlBlocks($: CheerioRoot, nodes: AnyNode[], blocks: FlowDocBlock[]): void {
    let inline: AnyNode[] = [];
    const flush = () => {
        if (!inline.length) return;
        const images: Array<{ src: string; alt: string }> = [];
        const spans = trimSpans(inline.flatMap(node => htmlSpans(node, {}, images)));
        if (spansText(spans).trim()) blocks.push({ kind: 'paragraph', spans });
        for (const image of images) blocks.push({ kind: 'image', ...image });
        inline = [];
    };
    for (const node of nodes) {
        const name = node.type === 'tag' ? (node.name || '').toLowerCase() : '';
        if (node.type !== 'tag' && node.type !== 'text') continue;
        if (HTML_SKIPPED.has(name) || (node.type !== 'text' && node.type !== 'tag')) continue;
        if (/^h[1-6]$/.test(name)) {
            flush();
            const images: Array<{ src: string; alt: string }> = [];
            blocks.push({ kind: 'heading', level: Number(name[1]), spans: trimSpans(htmlSpans(node, {}, images)) });
            for (const image of images) blocks.push({ kind: 'image', ...image });
        } else if (name === 'p') {
            flush();
            inline = [node];
            flush();
        } else if (name === 'ul' || name === 'ol') {
            flush();
            const items = $(node).children('li').toArray().map(item => {
                const images: Array<{ src: string; alt: string }> = [];
                const children = ((item as AnyNode).children || []).filter(child => !['ul', 'ol'].includes((child.name || '').toLowerCase()));
                return trimSpans(children.flatMap(child => htmlSpans(child, {}, images)));
            });
            blocks.push({ kind: 'list', ordered: name === 'ol', items });
            for (const item of $(node).children('li').toArray()) {
                htmlBlocks($, ((item as AnyNode).children || []).filter(child => ['ul', 'ol'].includes((child.name || '').toLowerCase())), blocks);
            }
        } else if (name === 'table') {
            flush();
            blocks.push(htmlTable($, node));
        } else if (name === 'pre') {
            flush();
            blocks.push({ kind: 'code', text: $(node).text().replace(/\n$/, '') });
        } else if (name === 'hr') {
            flush();
            blocks.push({ kind: 'rule' });
        } else if (name === 'img') {
            flush();
            blocks.push({ kind: 'image', src: node.attribs?.src || '', alt: node.attribs?.alt || '' });
        } else if (HTML_CONTAINERS.has(name)) {
            flush();
            htmlBlocks($, node.children || [], blocks);
        } else {
            inline.push(node);
        }
    }
    flush();
}

/** An HTML document as plain blocks, with cheerio; scripts, styles and the head are left out. */
export function htmlToBlocks(html: string): FlowDocBlock[] {
    const $ = loadCheerio().load(html.replace(/^﻿/, ''));
    const blocks: FlowDocBlock[] = [];
    const body = $('body')[0] as AnyNode | undefined;
    htmlBlocks($, body ? body.children || [] : ($.root()[0] as AnyNode).children || [], blocks);
    return blocks;
}

// ---------- images ----------

/** The kind and pixel size of PNG or JPEG bytes, or undefined for anything else. */
export function imageInfo(bytes: Uint8Array): Omit<FlowDocImageData, 'bytes'> | undefined {
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.length >= 24 && view.readUInt32BE(0) === 0x89504e47 && view.toString('latin1', 12, 16) === 'IHDR') {
        return { type: 'png', width: view.readUInt32BE(16), height: view.readUInt32BE(20) };
    }
    if (view.length >= 4 && view[0] === 0xff && view[1] === 0xd8) {
        let offset = 2;
        while (offset + 9 < view.length) {
            if (view[offset] !== 0xff) { offset += 1; continue; }
            const marker = view[offset + 1];
            const length = view.readUInt16BE(offset + 2);
            const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
            if (isFrame) return { type: 'jpg', height: view.readUInt16BE(offset + 5), width: view.readUInt16BE(offset + 7) };
            offset += 2 + length;
        }
    }
    return undefined;
}
