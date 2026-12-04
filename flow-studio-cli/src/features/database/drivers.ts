import { resolveInsideFileRoots, type FlowStudioDatabaseConfig, type FlowStudioDatabaseConnection, type FlowStudioDatabaseResult, type FlowStudioFileRoots } from 'flow-studio-shared';
import type { SQLInputValue } from 'node:sqlite';
import { bindNamed } from './statements';

/** One query as a driver runs it: the connection with its password already read from the vault. */
export interface FlowDatabaseRun {
    connection: FlowStudioDatabaseConnection;
    password?: string;
    statement: string;
    params: Record<string, unknown>;
    rowLimit: number;
    changesData: boolean;
    roots: FlowStudioFileRoots;
}

export type FlowDatabaseRunner = (run: FlowDatabaseRun, signal: AbortSignal) => Promise<FlowStudioDatabaseResult>;

const DEFAULT_PORTS = { postgres: 5432, sqlserver: 1433, mysql: 3306 } as const;
/** PostgreSQL commands whose row count is the number of rows changed. */
const POSTGRES_CHANGES = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'COPY']);

/** A cell as JSON keeps it in the state: dates as ISO text, bytes as base64, big integers as numbers when exact. */
function jsonValue(value: unknown): unknown {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
    return value;
}

/** The result of rows read: plain objects, cut at `rowLimit` with `truncated`. */
function resultOf(columns: string[], rows: Array<Record<string, unknown>>, rowLimit: number, changed: number): FlowStudioDatabaseResult {
    const kept = rows.slice(0, rowLimit).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, jsonValue(value)])));
    const names = columns.length ? columns : Object.keys(kept[0] || {});
    return { columns: names, rows: kept, rowCount: kept.length, changed, truncated: rows.length > rowLimit };
}

/** Closes a connection when the run is cancelled; the returned function removes the listener. */
function onAbort(signal: AbortSignal, close: () => unknown): () => void {
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
    const listener = () => { void Promise.resolve().then(close).catch(() => undefined); };
    signal.addEventListener('abort', listener, { once: true });
    return () => signal.removeEventListener('abort', listener);
}

/** SQLite: the file inside the file roots, opened read-only unless `changesData`. */
const sqliteRunner: FlowDatabaseRunner = async (run, signal) => {
    if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
    const file = await resolveInsideFileRoots(run.connection.file as string, run.roots, run.changesData ? 'write' : 'read');
    const bound = bindNamed(run.statement, 'sqlite', run.params);
    const named = Object.fromEntries(Object.entries(bound.named).map(([name, value]) => [name, sqliteValue(value)]));
    // Loaded on first use, like the Data block's store (ADR-0011).
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const database = new DatabaseSync(file, { readOnly: !run.changesData });
    try {
        const statement = database.prepare(bound.text);
        const columns = statement.columns().map(column => column.name);
        if (!columns.length) {
            const outcome = statement.run(named);
            return { columns: [], rows: [], rowCount: 0, changed: run.changesData ? Number(outcome.changes) : 0, truncated: false };
        }
        const rows = statement.all(named) as Array<Record<string, unknown>>;
        const changed = run.changesData ? Number((database.prepare('select changes() as changed').get() as { changed: number }).changed) : 0;
        return resultOf(columns, rows, run.rowLimit, changed);
    } finally {
        database.close();
    }
};

function sqliteValue(value: unknown): SQLInputValue {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value);
    return value as SQLInputValue;
}

/** PostgreSQL: reads inside a read-only transaction. */
const postgresRunner: FlowDatabaseRunner = async (run, signal) => {
    const bound = bindNamed(run.statement, 'postgres', run.params);
    const { Client } = require('pg') as typeof import('pg');
    const { host, port, database, user, ssl } = run.connection;
    const client = new Client({ host, port: port || DEFAULT_PORTS.postgres, database, user, password: run.password, ssl: ssl ? { rejectUnauthorized: false } : false });
    const release = onAbort(signal, () => client.end());
    try {
        await client.connect();
        if (!run.changesData) await client.query('BEGIN READ ONLY');
        const result = await client.query({ text: bound.text, values: bound.values });
        if (!run.changesData) await client.query('COMMIT');
        const columns = (result.fields || []).map(field => field.name);
        const rows = (result.rows || []) as Array<Record<string, unknown>>;
        const changed = run.changesData && POSTGRES_CHANGES.has(result.command) ? result.rowCount || 0 : 0;
        return resultOf(columns, rows, run.rowLimit, changed);
    } finally {
        release();
        await client.end().catch(() => undefined);
    }
};

/** MySQL: reads inside a read-only transaction. */
const mysqlRunner: FlowDatabaseRunner = async (run, signal) => {
    const bound = bindNamed(run.statement, 'mysql', run.params);
    const mysql = require('mysql2/promise') as typeof import('mysql2/promise');
    const { host, port, database, user, ssl } = run.connection;
    const connection = await mysql.createConnection({
        host, port: port || DEFAULT_PORTS.mysql, database, user, password: run.password,
        ...(ssl ? { ssl: { rejectUnauthorized: false } } : {}), multipleStatements: false, dateStrings: false
    });
    const release = onAbort(signal, () => connection.destroy());
    try {
        if (!run.changesData) await connection.query('START TRANSACTION READ ONLY');
        const [result, fields] = await connection.query(bound.text, bound.values);
        if (!run.changesData) await connection.query('COMMIT');
        if (!Array.isArray(result)) {
            const header = result as { affectedRows?: number };
            return { columns: [], rows: [], rowCount: 0, changed: run.changesData ? header.affectedRows || 0 : 0, truncated: false };
        }
        const columns = (fields || []).map(field => field.name);
        return resultOf(columns, result as Array<Record<string, unknown>>, run.rowLimit, 0);
    } finally {
        release();
        await connection.end().catch(() => connection.destroy());
    }
};

/** SQL Server: reads inside a transaction that is rolled back. */
const sqlServerRunner: FlowDatabaseRunner = async (run, signal) => {
    const bound = bindNamed(run.statement, 'sqlserver', run.params);
    const mssql = require('mssql') as typeof import('mssql');
    const { host, port, database, user, ssl } = run.connection;
    const pool = new mssql.ConnectionPool({
        server: host as string, port: port || DEFAULT_PORTS.sqlserver, database, user, password: run.password,
        options: { encrypt: ssl === true, trustServerCertificate: true }
    });
    const release = onAbort(signal, () => pool.close());
    try {
        await pool.connect();
        const transaction = run.changesData ? undefined : new mssql.Transaction(pool);
        if (transaction) await transaction.begin();
        try {
            const request = transaction ? new mssql.Request(transaction) : pool.request();
            for (const [name, value] of Object.entries(bound.named)) request.input(name, value);
            const result = await request.query(bound.text);
            const recordset = result.recordset as (Array<Record<string, unknown>> & { columns?: Record<string, unknown> }) | undefined;
            const changed = run.changesData ? (result.rowsAffected || []).reduce((sum, count) => sum + count, 0) : 0;
            if (!recordset) return { columns: [], rows: [], rowCount: 0, changed, truncated: false };
            return resultOf(Object.keys(recordset.columns || {}), recordset, run.rowLimit, changed);
        } finally {
            if (transaction) await transaction.rollback().catch(() => undefined);
        }
    } finally {
        release();
        await pool.close().catch(() => undefined);
    }
};

/** One runner per engine; each loads its driver on first use (ADR-0015). */
export const DATABASE_RUNNERS: Readonly<Record<FlowStudioDatabaseConfig['engine'], FlowDatabaseRunner>> = {
    sqlite: sqliteRunner,
    postgres: postgresRunner,
    mysql: mysqlRunner,
    sqlserver: sqlServerRunner
};
