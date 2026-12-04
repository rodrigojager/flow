/** The constant of reciprocal rank fusion: a passage ranked r in one list adds 1 / (k + r). */
export const RRF_K = 60;

/** One ranked list of passage ids, best first. */
export type FlowRankedIds = readonly number[];

/** The words of a question for an FTS5 query: letters and digits, lowercased, each once. */
export function questionWords(question: string): string[] {
    return [...new Set((question.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []))];
}

/** An FTS5 query matching any word of the question (each quoted, so no word is read as an operator). */
export function ftsQuery(question: string): string | undefined {
    const words = questionWords(question);
    return words.length ? words.map(word => `"${word}"`).join(' OR ') : undefined;
}

/** The cosine similarity of two vectors of the same length (0 when either is zero). */
export function cosine(a: Float32Array, b: Float32Array): number {
    const length = Math.min(a.length, b.length);
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let index = 0; index < length; index += 1) {
        dot += a[index] * b[index];
        normA += a[index] * a[index];
        normB += b[index] * b[index];
    }
    return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

/** Passage ids by cosine similarity to the question's vector, best first, the first `limit` only. */
export function cosineRanks(question: Float32Array, vectors: Iterable<{ passage: number; vector: Float32Array }>, limit: number): number[] {
    const scored: Array<{ passage: number; score: number }> = [];
    for (const entry of vectors) scored.push({ passage: entry.passage, score: cosine(question, entry.vector) });
    scored.sort((a, b) => b.score - a.score || a.passage - b.passage);
    return scored.slice(0, limit).map(entry => entry.passage);
}

/**
 * Reciprocal rank fusion of ranked lists (BM25 ranks and cosine ranks): each passage scores the sum of 1 / (k + rank)
 * over the lists it appears in, rank starting at 1. Ties keep the order of the first list, then the passage id.
 */
export function fuseRanks(lists: readonly FlowRankedIds[], limit: number, k = RRF_K): Array<{ passage: number; score: number }> {
    const scores = new Map<number, number>();
    for (const list of lists) list.forEach((passage, index) => scores.set(passage, (scores.get(passage) || 0) + 1 / (k + index + 1)));
    const firstSeen = new Map<number, number>();
    lists.flat().forEach((passage, index) => { if (!firstSeen.has(passage)) firstSeen.set(passage, index); });
    return [...scores.entries()]
        .map(([passage, score]) => ({ passage, score }))
        .sort((a, b) => b.score - a.score || (firstSeen.get(a.passage) ?? 0) - (firstSeen.get(b.passage) ?? 0))
        .slice(0, limit);
}
