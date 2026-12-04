/** The part of pdf.js's text content Flow reads. */
interface PdfTextItem { str?: string; hasEOL?: boolean; transform?: number[] }
interface PdfPage { getTextContent(): Promise<{ items: PdfTextItem[] }>; cleanup(): void }
interface PdfDocument { numPages: number; getPage(number: number): Promise<PdfPage> }
interface PdfLoadingTask { promise: Promise<PdfDocument>; destroy(): Promise<void> }

/** The part of pdf.js's legacy build Flow uses. */
interface PdfJs {
    getDocument(source: { data: Uint8Array; verbosity: number; isEvalSupported: boolean; useSystemFonts: boolean; stopAtErrors: boolean }): PdfLoadingTask;
    VerbosityLevel: { ERRORS: number };
}

let pdfjs: PdfJs | undefined;

/**
 * pdf.js's legacy build, loaded on the first PDF read so that starting the CLI does not load it. Its worker runs in
 * this thread: `globalThis.pdfjsWorker` holds the worker module before the library loads, which also works inside
 * the packaged bundle.
 */
function loadPdfJs(): PdfJs {
    if (!pdfjs) {
        const holder = globalThis as { pdfjsWorker?: unknown };
        holder.pdfjsWorker ??= require('pdfjs-dist/legacy/build/pdf.worker.mjs');
        pdfjs = quietly(() => require('pdfjs-dist/legacy/build/pdf.mjs') as PdfJs);
    }
    return pdfjs;
}

/** pdf.js prints its warnings with `console.log`; they go to standard error so that `--json` output stays one object. */
function quietly<T>(run: () => T): T {
    const log = console.log;
    console.log = (...args: unknown[]) => console.error(...args);
    try {
        return run();
    } finally {
        console.log = log;
    }
}

/** The text of one page: items in pdf.js order, a line break where an item ends a line or the baseline moves. */
function pageText(items: PdfTextItem[]): string {
    let text = '';
    let lastY: number | undefined;
    for (const item of items) {
        const y = item.transform?.[5];
        if (text && lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 1 && !text.endsWith('\n')) text += '\n';
        text += item.str || '';
        if (item.hasEOL) text += '\n';
        if (y !== undefined) lastY = y;
    }
    return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The text of each page of a PDF, in page order. A page without a text layer gives empty text. */
export async function readPdfPages(bytes: Uint8Array, signal?: AbortSignal): Promise<string[]> {
    const library = loadPdfJs();
    const log = console.log;
    console.log = (...args: unknown[]) => console.error(...args);
    const task = library.getDocument({ data: new Uint8Array(bytes), verbosity: library.VerbosityLevel.ERRORS, isEvalSupported: false, useSystemFonts: false, stopAtErrors: false });
    try {
        const document = await task.promise;
        const pages: string[] = [];
        for (let number = 1; number <= document.numPages; number += 1) {
            signal?.throwIfAborted();
            const page = await document.getPage(number);
            pages.push(pageText((await page.getTextContent()).items));
            page.cleanup();
        }
        return pages;
    } finally {
        console.log = log;
        await task.destroy();
    }
}
