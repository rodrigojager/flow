import type * as Docx from 'docx';
import type { FlowDocBlock, FlowDocSpan } from './markup';

/** docx, loaded on the first Word file written so that starting the CLI does not load it. */
function loadDocx(): typeof Docx {
    return require('docx') as typeof Docx;
}

/** Content width of an A4 page with 2 cm margins, in pixels at 96 dpi (what docx sizes images in). */
const CONTENT_WIDTH_PX = 642;
const MAX_IMAGE_HEIGHT_PX = 480;
const A4_TWIPS = { width: 11906, height: 16838, margin: 1134 } as const;

/**
 * Writes plain blocks as a Word document on A4: headings, paragraphs with bold, italic and links, lists, simple
 * tables, code, rules and PNG or JPEG images, not a styled report.
 */
export async function writeDocx(blocks: FlowDocBlock[], title?: string): Promise<Buffer> {
    const docx = loadDocx();
    const headingLevels = [docx.HeadingLevel.HEADING_1, docx.HeadingLevel.HEADING_2, docx.HeadingLevel.HEADING_3,
        docx.HeadingLevel.HEADING_4, docx.HeadingLevel.HEADING_5, docx.HeadingLevel.HEADING_6];

    const runs = (spans: FlowDocSpan[]): Docx.ParagraphChild[] => spans.flatMap((span): Docx.ParagraphChild[] => {
        const parts = span.text.split('\n');
        const textRuns = parts.map((text, index) => new docx.TextRun({
            text, bold: span.bold, italics: span.italic, break: index > 0 ? 1 : undefined,
            ...(span.link ? { style: 'Hyperlink' } : {})
        }));
        return span.link ? [new docx.ExternalHyperlink({ link: span.link, children: textRuns })] : textRuns;
    });

    const cell = (text: string, bold: boolean, width: number) => new docx.TableCell({
        width: { size: width, type: docx.WidthType.PERCENTAGE },
        children: [new docx.Paragraph({ children: [new docx.TextRun({ text, bold })] })]
    });

    const children: Array<Docx.Paragraph | Docx.Table> = [];
    for (const block of blocks) {
        switch (block.kind) {
            case 'heading':
                children.push(new docx.Paragraph({ heading: headingLevels[Math.min(Math.max(block.level, 1), 6) - 1], children: runs(block.spans) }));
                break;
            case 'paragraph':
                children.push(new docx.Paragraph({ children: runs(block.spans) }));
                break;
            case 'list':
                block.items.forEach((item, index) => children.push(new docx.Paragraph({
                    indent: { left: 360, hanging: 360 },
                    children: [new docx.TextRun({ text: block.ordered ? `${index + 1}.\t` : '•\t' }), ...runs(item)]
                })));
                break;
            case 'table': {
                const columns = Math.max(block.header.length, ...block.rows.map(row => row.length), 1);
                const width = Math.floor(100 / columns);
                const pad = (row: string[]) => Array.from({ length: columns }, (_unused, index) => row[index] ?? '');
                const rows = [
                    ...(block.header.length ? [new docx.TableRow({ tableHeader: true, children: pad(block.header).map(text => cell(text, true, width)) })] : []),
                    ...block.rows.map(row => new docx.TableRow({ children: pad(row).map(text => cell(text, false, width)) }))
                ];
                children.push(new docx.Table({ width: { size: 100, type: docx.WidthType.PERCENTAGE }, rows }));
                children.push(new docx.Paragraph({ children: [] }));
                break;
            }
            case 'code':
                for (const line of block.text.split('\n')) children.push(new docx.Paragraph({ children: [new docx.TextRun({ text: line })] }));
                break;
            case 'rule':
                children.push(new docx.Paragraph({ border: { bottom: { style: docx.BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } }, children: [] }));
                break;
            case 'image': {
                if (!block.image) {
                    if (block.alt) children.push(new docx.Paragraph({ children: [new docx.TextRun({ text: `[${block.alt}]`, italics: true })] }));
                    break;
                }
                const scale = Math.min(1, CONTENT_WIDTH_PX / block.image.width, MAX_IMAGE_HEIGHT_PX / block.image.height);
                children.push(new docx.Paragraph({
                    children: [new docx.ImageRun({
                        type: block.image.type, data: block.image.bytes,
                        transformation: { width: Math.round(block.image.width * scale), height: Math.round(block.image.height * scale) },
                        ...(block.alt ? { altText: { name: block.alt, description: block.alt, title: block.alt } } : {})
                    })]
                }));
                break;
            }
        }
    }
    const document = new docx.Document({
        creator: 'Flow',
        ...(title ? { title } : {}),
        sections: [{
            properties: { page: { size: { width: A4_TWIPS.width, height: A4_TWIPS.height }, margin: { top: A4_TWIPS.margin, bottom: A4_TWIPS.margin, left: A4_TWIPS.margin, right: A4_TWIPS.margin } } },
            children
        }]
    });
    return Buffer.from(await docx.Packer.toBuffer(document));
}
