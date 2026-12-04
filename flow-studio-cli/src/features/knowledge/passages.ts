import type { FlowReadDocument } from '../documents/readers';

/** About this many words per passage, the last `PASSAGE_OVERLAP` of one repeated at the start of the next. */
export const PASSAGE_WORDS = 800;
export const PASSAGE_OVERLAP = 100;

/** One passage of a file: its PDF page (1-based) when it has pages, its order in the file and its text. */
export interface FlowKnowledgePassageText { page?: number; position: number; text: string }

/**
 * Splits a text into passages of `size` words, consecutive passages sharing `overlap` words. Each word keeps the
 * whitespace after it, so line breaks of tables and sheets (one row per line, cells by tabs) survive.
 */
export function splitWords(text: string, size = PASSAGE_WORDS, overlap = PASSAGE_OVERLAP): string[] {
    const tokens = text.match(/\S+\s*/g) || [];
    if (!tokens.length) return [];
    const step = Math.max(1, size - overlap);
    const passages: string[] = [];
    for (let start = 0; ; start += step) {
        passages.push(tokens.slice(start, start + size).join('').trim());
        if (start + size >= tokens.length) break;
    }
    return passages;
}

/** The passages of a document read by `readDocument`: per page for a PDF (a passage never crosses a page), else over its text. */
export function documentPassages(document: Pick<FlowReadDocument, 'text' | 'pages'>): FlowKnowledgePassageText[] {
    const passages: FlowKnowledgePassageText[] = [];
    if (document.pages?.length) {
        for (const page of document.pages) {
            for (const text of splitWords(page.text)) passages.push({ page: page.number, position: passages.length, text });
        }
        return passages;
    }
    for (const text of splitWords(document.text)) passages.push({ position: passages.length, text });
    return passages;
}
