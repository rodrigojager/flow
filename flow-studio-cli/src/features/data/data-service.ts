import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
    FLOW_STUDIO_COLLECTION_NAME,
    matchesRuleSet,
    storeItemKey,
    t,
    type FlowStudioDataService,
    type FlowStudioRuleSet
} from '@cybervinci/flow-shared';

const CURSORS_TABLE = '"__cursors"';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The workspace database: one file for every collection and cursor. */
export function dataStorePath(workspaceRoot: string): string {
    return path.join(workspaceRoot, '.flow-studio', 'data', 'flow.sqlite');
}

export interface FlowStudioDataServiceOptions {
    /** Clock for insertion times and retention; tests move it forward. */
    now?: () => Date;
}

interface StoredRow { key: string; item: string }

/**
 * `FlowStudioDataService` on the built-in `node:sqlite`. Each collection is a table
 * `(key TEXT PRIMARY KEY, item TEXT, inserted_at TEXT)`; cursors live in `__cursors`.
 * Collection names are validated and quoted, values always go through bound parameters.
 */
export class FlowStudioSqliteDataService implements FlowStudioDataService {
    private database?: DatabaseSync;
    private readonly ready = new Set<string>();
    private readonly now: () => Date;

    constructor(readonly file: string, options: FlowStudioDataServiceOptions = {}) {
        this.now = options.now || (() => new Date());
    }

    async insert(collection: string, items: unknown[], key: string): Promise<number> {
        const table = this.table(collection);
        const rows = this.keyedRows(items, key, true);
        const statement = this.db().prepare(`INSERT INTO ${table} (key, item, inserted_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET item = excluded.item`);
        const insertedAt = this.now().toISOString();
        this.transaction(() => { for (const row of rows) statement.run(row.key, row.item, insertedAt); });
        return rows.length;
    }

    async find(collection: string, where?: FlowStudioRuleSet): Promise<unknown[]> {
        return this.read(collection).map(row => row.value).filter(item => !where || matchesRuleSet(item, where));
    }

    async filterNew(collection: string, items: unknown[], key: string): Promise<unknown[]> {
        const table = this.table(collection);
        const exists = this.db().prepare(`SELECT 1 AS found FROM ${table} WHERE key = ?`);
        const seen = new Set<string>();
        return items.filter(item => {
            const itemKey = storeItemKey(item, key);
            if (itemKey === undefined || seen.has(itemKey)) return false;
            seen.add(itemKey);
            return exists.get(itemKey) === undefined;
        });
    }

    async update(collection: string, items: unknown[], key: string): Promise<number> {
        const table = this.table(collection);
        const rows = this.keyedRows(items, key, true);
        const statement = this.db().prepare(`UPDATE ${table} SET item = ? WHERE key = ?`);
        let changed = 0;
        this.transaction(() => { for (const row of rows) changed += Number(statement.run(row.item, row.key).changes); });
        return changed;
    }

    async remove(collection: string, where?: FlowStudioRuleSet): Promise<number> {
        const table = this.table(collection);
        if (!where) return Number(this.db().prepare(`DELETE FROM ${table}`).run().changes);
        const keys = this.read(collection).filter(row => matchesRuleSet(row.value, where)).map(row => row.key);
        const statement = this.db().prepare(`DELETE FROM ${table} WHERE key = ?`);
        let removed = 0;
        this.transaction(() => { for (const key of keys) removed += Number(statement.run(key).changes); });
        return removed;
    }

    async prune(collection: string, retentionDays: number): Promise<number> {
        const table = this.table(collection);
        const cutoff = new Date(this.now().getTime() - retentionDays * DAY_MS).toISOString();
        return Number(this.db().prepare(`DELETE FROM ${table} WHERE inserted_at < ?`).run(cutoff).changes);
    }

    async getCursor(name: string): Promise<unknown> {
        const row = this.db().prepare(`SELECT value FROM ${CURSORS_TABLE} WHERE name = ?`).get(name) as { value: string } | undefined;
        return row ? JSON.parse(row.value) : undefined;
    }

    async setCursor(name: string, value: unknown): Promise<void> {
        this.db().prepare(`INSERT INTO ${CURSORS_TABLE} (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
            .run(name, JSON.stringify(value ?? null), this.now().toISOString());
    }

    close(): void {
        this.database?.close();
        this.database = undefined;
        this.ready.clear();
    }

    private db(): DatabaseSync {
        if (this.database) return this.database;
        mkdirSync(path.dirname(this.file), { recursive: true });
        // Loaded on first use: runtimes without node:sqlite (Bun, older Node) still start the CLI.
        const { DatabaseSync: Database } = require('node:sqlite') as typeof import('node:sqlite');
        const database = new Database(this.file);
        database.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
        database.exec(`CREATE TABLE IF NOT EXISTS ${CURSORS_TABLE} (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`);
        this.database = database;
        return database;
    }

    /** The quoted table of a collection, created on first use. */
    private table(collection: string): string {
        if (typeof collection !== 'string' || !FLOW_STUDIO_COLLECTION_NAME.test(collection)) {
            throw new Error(t('data.collectionInvalid', { collection: String(collection) }));
        }
        const table = `"collection:${collection}"`;
        if (!this.ready.has(collection)) {
            const database = this.db();
            database.exec(`CREATE TABLE IF NOT EXISTS ${table} (key TEXT PRIMARY KEY, item TEXT NOT NULL, inserted_at TEXT NOT NULL)`);
            database.exec(`CREATE INDEX IF NOT EXISTS "collection:${collection}:inserted_at" ON ${table} (inserted_at)`);
            this.ready.add(collection);
        }
        return table;
    }

    private read(collection: string): Array<{ key: string; value: unknown }> {
        const rows = this.db().prepare(`SELECT key, item FROM ${this.table(collection)} ORDER BY inserted_at, rowid`).all() as unknown as StoredRow[];
        return rows.map(row => ({ key: row.key, value: JSON.parse(row.item) as unknown }));
    }

    /** Items with their key; the last item wins when two share a key. */
    private keyedRows(items: unknown[], key: string, required: boolean): StoredRow[] {
        const rows = new Map<string, StoredRow>();
        for (const item of items) {
            const itemKey = storeItemKey(item, key);
            if (itemKey === undefined) {
                if (required) throw new Error(t('data.itemKeyMissing', { key }));
                continue;
            }
            rows.set(itemKey, { key: itemKey, item: JSON.stringify(item) });
        }
        return [...rows.values()];
    }

    private transaction(run: () => void): void {
        const database = this.db();
        database.exec('BEGIN IMMEDIATE');
        try {
            run();
            database.exec('COMMIT');
        } catch (error) {
            database.exec('ROLLBACK');
            throw error;
        }
    }
}
