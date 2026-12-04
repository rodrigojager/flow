import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
    documentFormatOf,
    KNOWLEDGE_INDEX_NAME,
    KNOWLEDGE_MAX_LIMIT,
    resolveInsideFileRoots,
    t,
    workspaceRelative,
    type FlowStudioFileRoots,
    type FlowStudioKnowledgeAnswer,
    type FlowStudioKnowledgeIndexResult,
    type FlowStudioKnowledgeService
} from 'flow-studio-shared';
import { readDocument } from '../documents/readers';
import { resolveProviderTarget } from '../../providers/transport';
import { FlowStandaloneProviderService } from '../../standalone-provider';
import { createEmbedder, embeddingsSupported, type FlowEmbedder } from './embeddings';
import { FlowKnowledgeStore, knowledgeIndexPath, type FlowKnowledgeFileRow, type FlowKnowledgeMeta } from './index-store';
import { documentPassages } from './passages';
import { cosineRanks, fuseRanks, ftsQuery } from './ranking';

/** Candidates taken from each ranked list before fusion. */
const CANDIDATES = 200;

type EmbeddingsModel = { providerId: string; modelId: string };
type Refreshed = { added: number; changed: number; removed: number };

export interface FlowKnowledgeServiceOptions {
    /** Where indexes live when the request's roots name no workspace. */
    workspaceRoot?: string;
    /** Credentials and endpoints of embeddings providers; created on first use. */
    providers?: FlowStandaloneProviderService;
}

/** A glob as a regular expression: `**` any folders, `*` and `?` inside one name, `{a,b}` alternatives. */
export function globPattern(glob: string): RegExp {
    let source = '';
    let braces = 0;
    for (let index = 0; index < glob.length; index += 1) {
        const char = glob[index];
        if (char === '*' && glob[index + 1] === '*') {
            const slash = glob[index + 2] === '/';
            source += slash ? '(?:.*/)?' : '.*';
            index += slash ? 2 : 1;
        } else if (char === '*') source += '[^/]*';
        else if (char === '?') source += '[^/]';
        else if (char === '{') { braces += 1; source += '(?:'; }
        else if (char === '}' && braces) { braces -= 1; source += ')'; }
        else if (char === ',' && braces) source += '|';
        else source += char.replace(/[.+^$(){}|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${source}$`, 'i');
}

/** Whether a folder-relative path (forward slashes) matches the patterns; a pattern without "/" matches the file name. */
export function matchesPatterns(relative: string, patterns: RegExp[], raw: string[]): boolean {
    if (!patterns.length) return true;
    const name = relative.split('/').pop() || relative;
    return patterns.some((pattern, index) => pattern.test(raw[index].includes('/') ? relative : name));
}

/** The readable documents of a folder matching the patterns, relative paths with forward slashes; hidden folders are skipped. */
async function listDocuments(folder: string, patterns: string[]): Promise<string[]> {
    const compiled = patterns.map(globPattern);
    const found: string[] = [];
    const walk = async (directory: string, prefix: string) => {
        const entries = await readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative);
            else if (entry.isFile() && documentFormatOf(entry.name) && matchesPatterns(relative, compiled, patterns)) found.push(relative);
        }
    };
    await walk(folder, '');
    return found.sort();
}

function sameModel(a?: EmbeddingsModel, b?: EmbeddingsModel): boolean {
    return a?.providerId === b?.providerId && a?.modelId === b?.modelId;
}

/**
 * `FlowStudioKnowledgeService`: one SQLite file per index under `.flow-studio/knowledge/`. `index` stores the
 * folder, the patterns and the embeddings model in the index and brings it up to date; `ask` refreshes changed, new
 * and removed files first (by size and time, then by digest), then ranks passages by BM25 and, when the index has
 * embeddings, by cosine similarity, fused by reciprocal rank. Every path goes through the file roots; results carry
 * workspace-relative paths.
 */
export class FlowKnowledgeService implements FlowStudioKnowledgeService {
    private providerService?: FlowStandaloneProviderService;

    constructor(private readonly options: FlowKnowledgeServiceOptions = {}) {
        this.providerService = options.providers;
    }

    async index(
        request: { index: string; folder: string; patterns: string[]; embeddings?: EmbeddingsModel; roots: FlowStudioFileRoots },
        signal: AbortSignal
    ): Promise<FlowStudioKnowledgeIndexResult> {
        const file = this.indexFile(request.index, request.roots);
        const folder = await this.folderOf(request.folder, request.roots);
        const warnings: string[] = [];
        let embedder: FlowEmbedder | undefined;
        let embeddings: EmbeddingsModel | undefined;
        if (request.embeddings) {
            embedder = await this.embedder(request.embeddings, request.index, warnings);
            if (embedder) embeddings = request.embeddings;
        }
        const store = FlowKnowledgeStore.open(file, true) as FlowKnowledgeStore;
        try {
            const previous = store.meta();
            if (previous && (path.resolve(previous.folder) !== folder || !sameModel(previous.embeddings, embeddings))) store.clear();
            const meta: FlowKnowledgeMeta = { folder, patterns: [...request.patterns], ...(embeddings ? { embeddings } : {}) };
            store.setMeta(meta);
            const refreshed = await this.refresh(store, meta, embedder, warnings, signal);
            const counts = store.counts();
            return {
                index: request.index, folder: workspaceRelative(folder, request.roots) || '.', ...counts, ...refreshed,
                embeddings: Boolean(embeddings), ...(warnings.length ? { warnings } : {})
            };
        } finally {
            store.close();
        }
    }

    async ask(request: { index: string; question: string; limit: number; roots: FlowStudioFileRoots }, signal: AbortSignal): Promise<FlowStudioKnowledgeAnswer> {
        const file = this.indexFile(request.index, request.roots);
        const store = FlowKnowledgeStore.open(file, false);
        if (!store) throw new Error(t('knowledge.indexMissing', { index: request.index }));
        try {
            const stored = store.meta();
            if (!stored) throw new Error(t('knowledge.indexMissing', { index: request.index }));
            const folder = await this.folderOf(stored.folder, request.roots);
            const meta = { ...stored, folder };
            const embedder = meta.embeddings ? await this.embedder(meta.embeddings, request.index, []) : undefined;
            const refreshed = await this.refresh(store, meta, embedder, [], signal);
            const limit = Math.min(Math.max(1, Math.floor(request.limit) || 1), KNOWLEDGE_MAX_LIMIT);
            const query = ftsQuery(request.question);
            const lists = [query ? store.wordRanks(query, CANDIDATES) : []];
            if (embedder) {
                const [vector] = await embedder([request.question], signal);
                lists.push(cosineRanks(vector, store.vectors(), CANDIDATES));
            }
            const ranked = fuseRanks(lists, limit);
            const rows = store.passages(ranked.map(entry => entry.passage));
            const passages = ranked.flatMap(entry => {
                const row = rows.get(entry.passage);
                if (!row) return [];
                return [{
                    file: workspaceRelative(path.join(folder, ...row.file.split('/')), request.roots),
                    ...(row.page !== undefined ? { page: row.page } : {}),
                    position: row.position, text: row.text, score: entry.score
                }];
            });
            return { index: request.index, question: request.question, mode: embedder ? 'words+meaning' : 'words', passages, refreshed };
        } finally {
            store.close();
        }
    }

    private indexFile(index: string, roots: FlowStudioFileRoots): string {
        if (!KNOWLEDGE_INDEX_NAME.test(index)) throw new Error(t('knowledge.indexInvalid', { index }));
        const workspaceRoot = roots.workspaceRoot || this.options.workspaceRoot || roots.graph?.[0];
        if (!workspaceRoot) throw new Error(t('knowledge.noWorkspace'));
        return knowledgeIndexPath(path.resolve(workspaceRoot), index);
    }

    private async folderOf(folder: string, roots: FlowStudioFileRoots): Promise<string> {
        const absolute = await resolveInsideFileRoots(folder, roots, 'read');
        if (!(await stat(absolute)).isDirectory()) throw new Error(t('knowledge.notFolder', { folder }));
        return absolute;
    }

    /** The embedder of a model, or undefined with a warning when its protocol has no embeddings Flow can call. */
    private async embedder(model: EmbeddingsModel, index: string, warnings: string[]): Promise<FlowEmbedder | undefined> {
        this.providerService ??= new FlowStandaloneProviderService();
        const target = await resolveProviderTarget(this.providerService, model.providerId, model.modelId);
        if (!embeddingsSupported(target)) {
            warnings.push(t('knowledge.embeddingsUnsupported', { provider: model.providerId, index }));
            return undefined;
        }
        return createEmbedder(target, model.providerId, model.modelId);
    }

    /** Brings the index in line with its folder: new and changed files are read again, removed ones dropped. */
    private async refresh(store: FlowKnowledgeStore, meta: FlowKnowledgeMeta, embedder: FlowEmbedder | undefined, warnings: string[], signal: AbortSignal): Promise<Refreshed> {
        const known = store.files();
        const present = await listDocuments(meta.folder, meta.patterns);
        const refreshed: Refreshed = { added: 0, changed: 0, removed: 0 };
        for (const relative of present) {
            signal.throwIfAborted();
            const absolute = path.join(meta.folder, ...relative.split('/'));
            const info = await stat(absolute);
            const previous = known.get(relative);
            known.delete(relative);
            const row: FlowKnowledgeFileRow = { path: relative, size: info.size, mtime: info.mtimeMs, sha256: previous?.sha256 || '' };
            if (previous && previous.size === row.size && previous.mtime === row.mtime) continue;
            row.sha256 = createHash('sha256').update(await readFile(absolute)).digest('hex');
            if (previous && previous.sha256 === row.sha256) {
                store.touchFile(row);
                continue;
            }
            store.replaceFile(row, await this.filePassages(absolute, relative, embedder, warnings, signal));
            refreshed[previous ? 'changed' : 'added'] += 1;
        }
        for (const relative of known.keys()) {
            store.removeFile(relative);
            refreshed.removed += 1;
        }
        return refreshed;
    }

    /** A file's passages with their vectors; a file that cannot be read keeps no passage and adds a warning. */
    private async filePassages(absolute: string, relative: string, embedder: FlowEmbedder | undefined, warnings: string[], signal: AbortSignal) {
        let passages;
        try {
            passages = documentPassages(await readDocument(absolute, { signal }));
        } catch (error) {
            signal.throwIfAborted();
            warnings.push(t('knowledge.fileUnreadable', { file: relative, detail: error instanceof Error ? error.message : String(error) }));
            return [];
        }
        if (!embedder || !passages.length) return passages;
        const vectors = await embedder(passages.map(passage => passage.text), signal);
        return passages.map((passage, index) => ({ ...passage, vector: vectors[index] }));
    }
}
