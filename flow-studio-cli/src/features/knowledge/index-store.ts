import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** The file of one Knowledge index: `.flow-studio/knowledge/<index>.sqlite` of the workspace. */
export function knowledgeIndexPath(workspaceRoot: string, index: string): string {
    return path.join(workspaceRoot, '.flow-studio', 'knowledge', `${index}.sqlite`);
}

/** What an index keeps about itself, so that `ask` alone can refresh it. */
export interface FlowKnowledgeMeta {
    /** Absolute path of the indexed folder. */
    folder: string;
    patterns: string[];
    embeddings?: { providerId: string; modelId: string };
}

/** One indexed file: its path relative to the folder (forward slashes), size, modification time and digest. */
export interface FlowKnowledgeFileRow { path: string; size: number; mtime: number; sha256: string }

export interface FlowKnowledgePassageRow { id: number; file: string; page?: number; position: number; text: string }

/** A passage to store, with its vector when the index has embeddings. */
export interface FlowKnowledgeNewPassage { page?: number; position: number; text: string; vector?: Float32Array }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, sha256 TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS passages (id INTEGER PRIMARY KEY, file TEXT NOT NULL, page INTEGER, position INTEGER NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS passages_file ON passages (file);
CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5 (text, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS vectors (passage INTEGER PRIMARY KEY, vector BLOB NOT NULL);
`;

function toBlob(vector: Float32Array): Uint8Array {
    return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

function fromBlob(blob: Uint8Array): Float32Array {
    const copy = new Uint8Array(blob.byteLength);
    copy.set(blob);
    return new Float32Array(copy.buffer);
}

/**
 * One Knowledge index in its own `node:sqlite` file: `meta`, `files`, `passages`, the FTS5 table `passages_fts`
 * (rowid = passage id) and `vectors` (one Float32 blob per passage). Only the knowledge service writes it.
 */
export class FlowKnowledgeStore {
    private constructor(private readonly database: DatabaseSync) {}

    /** Opens the index file, creating it and its tables when `create` is true; undefined when it is missing. */
    static open(file: string, create: boolean): FlowKnowledgeStore | undefined {
        if (!create && !existsSync(file)) return undefined;
        mkdirSync(path.dirname(file), { recursive: true });
        // Loaded on first use: runtimes without node:sqlite still start the CLI.
        const { DatabaseSync: Database } = require('node:sqlite') as typeof import('node:sqlite');
        const database = new Database(file);
        database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
        database.exec(SCHEMA);
        return new FlowKnowledgeStore(database);
    }

    close(): void {
        this.database.close();
    }

    meta(): FlowKnowledgeMeta | undefined {
        const row = this.database.prepare('SELECT value FROM meta WHERE key = ?').get('index') as { value: string } | undefined;
        return row ? JSON.parse(row.value) as FlowKnowledgeMeta : undefined;
    }

    setMeta(meta: FlowKnowledgeMeta): void {
        this.database.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('index', JSON.stringify(meta));
    }

    files(): Map<string, FlowKnowledgeFileRow> {
        const rows = this.database.prepare('SELECT path, size, mtime, sha256 FROM files').all() as unknown as FlowKnowledgeFileRow[];
        return new Map(rows.map(row => [row.path, { ...row }]));
    }

    /** Replaces a file's row and all its passages, vectors and words in one transaction. */
    replaceFile(file: FlowKnowledgeFileRow, passages: FlowKnowledgeNewPassage[]): void {
        this.transaction(() => {
            this.deletePassages(file.path);
            this.database.prepare('INSERT INTO files (path, size, mtime, sha256) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, sha256 = excluded.sha256')
                .run(file.path, file.size, file.mtime, file.sha256);
            const insert = this.database.prepare('INSERT INTO passages (file, page, position, text) VALUES (?, ?, ?, ?)');
            const words = this.database.prepare('INSERT INTO passages_fts (rowid, text) VALUES (?, ?)');
            const vector = this.database.prepare('INSERT INTO vectors (passage, vector) VALUES (?, ?)');
            for (const passage of passages) {
                const id = Number(insert.run(file.path, passage.page ?? null, passage.position, passage.text).lastInsertRowid);
                words.run(id, passage.text);
                if (passage.vector) vector.run(id, toBlob(passage.vector));
            }
        });
    }

    /** Records a new size and time for a file whose digest did not change. */
    touchFile(file: FlowKnowledgeFileRow): void {
        this.database.prepare('UPDATE files SET size = ?, mtime = ? WHERE path = ?').run(file.size, file.mtime, file.path);
    }

    removeFile(file: string): void {
        this.transaction(() => {
            this.deletePassages(file);
            this.database.prepare('DELETE FROM files WHERE path = ?').run(file);
        });
    }

    /** Empties the index (another folder or another embeddings model). */
    clear(): void {
        this.database.exec('BEGIN IMMEDIATE; DELETE FROM vectors; DELETE FROM passages_fts; DELETE FROM passages; DELETE FROM files; COMMIT;');
    }

    /** Passage ids by BM25 for an FTS5 query, best first. */
    wordRanks(query: string, limit: number): number[] {
        const rows = this.database.prepare('SELECT rowid AS id FROM passages_fts WHERE passages_fts MATCH ? ORDER BY bm25(passages_fts), rowid LIMIT ?')
            .all(query, limit) as Array<{ id: number }>;
        return rows.map(row => Number(row.id));
    }

    *vectors(): Generator<{ passage: number; vector: Float32Array }> {
        for (const row of this.database.prepare('SELECT passage, vector FROM vectors').iterate() as Iterable<{ passage: number; vector: Uint8Array }>) {
            yield { passage: Number(row.passage), vector: fromBlob(row.vector) };
        }
    }

    passages(ids: number[]): Map<number, FlowKnowledgePassageRow> {
        const statement = this.database.prepare('SELECT id, file, page, position, text FROM passages WHERE id = ?');
        const result = new Map<number, FlowKnowledgePassageRow>();
        for (const id of ids) {
            const row = statement.get(id) as { id: number; file: string; page: number | null; position: number; text: string } | undefined;
            if (row) result.set(id, { id: Number(row.id), file: row.file, ...(row.page !== null ? { page: Number(row.page) } : {}), position: Number(row.position), text: row.text });
        }
        return result;
    }

    counts(): { files: number; passages: number } {
        const files = this.database.prepare('SELECT COUNT(*) AS count FROM files').get() as { count: number };
        const passages = this.database.prepare('SELECT COUNT(*) AS count FROM passages').get() as { count: number };
        return { files: Number(files.count), passages: Number(passages.count) };
    }

    private deletePassages(file: string): void {
        const ids = this.database.prepare('SELECT id FROM passages WHERE file = ?').all(file) as Array<{ id: number }>;
        const words = this.database.prepare('DELETE FROM passages_fts WHERE rowid = ?');
        const vector = this.database.prepare('DELETE FROM vectors WHERE passage = ?');
        for (const { id } of ids) { words.run(id); vector.run(id); }
        this.database.prepare('DELETE FROM passages WHERE file = ?').run(file);
    }

    private transaction(work: () => void): void {
        this.database.exec('BEGIN IMMEDIATE');
        try {
            work();
            this.database.exec('COMMIT');
        } catch (error) {
            this.database.exec('ROLLBACK');
            throw error;
        }
    }
}
