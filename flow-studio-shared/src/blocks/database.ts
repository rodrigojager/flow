import { fileRootsOf } from '../file-roots';
import { registerMessages, t } from '../i18n';
import { FLOW_TOOL_INPUT_PATH, FLOW_TOOL_RESULT_PATH } from '../types';
import type { FlowStudioBlockHandler, FlowStudioDatabaseConfig, FlowStudioDatabaseResult, FlowStudioNode } from '../types';
import { validateBlockConfig } from './common';
import { shortDigest } from './http';
import { readStatePath, writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'database.summary': 'Runs one statement on a database',
        'database.statementEmpty': 'The Database node "{nodeId}" has no statement to run.',
        'database.statementMultiple': 'The Database node "{nodeId}" holds more than one statement; give exactly one.',
        'database.changesRefused': 'The Database node "{nodeId}" runs a statement that changes data; set "changesData" to allow it.',
        'database.fileRequired': 'The SQLite connection of the Database node "{nodeId}" needs "file" and nothing else.',
        'database.serverRequired': 'The {engine} connection of the Database node "{nodeId}" needs "host", "database" and "user", and no "file".',
        'database.secretInvalid': 'The Database node "{nodeId}" names the password secret "{name}", which is not a vault name (letters, digits, ".", "_" and "-").'
    },
    'pt-BR': {
        'database.summary': 'Executa um comando num banco de dados',
        'database.statementEmpty': 'O nó Banco de dados "{nodeId}" não tem comando para executar.',
        'database.statementMultiple': 'O nó Banco de dados "{nodeId}" contém mais de um comando; informe exatamente um.',
        'database.changesRefused': 'O nó Banco de dados "{nodeId}" executa um comando que altera dados; marque "changesData" para permitir.',
        'database.fileRequired': 'A conexão SQLite do nó Banco de dados "{nodeId}" precisa de "file" e de nada mais.',
        'database.serverRequired': 'A conexão {engine} do nó Banco de dados "{nodeId}" precisa de "host", "database" e "user", e não de "file".',
        'database.secretInvalid': 'O nó Banco de dados "{nodeId}" indica o segredo de senha "{name}", que não é um nome do cofre (letras, dígitos, ".", "_" e "-").'
    }
});

export const DATABASE_DEFAULT_ROW_LIMIT = 1000;
export const DATABASE_MAX_ROW_LIMIT = 100000;
/** The names the vault accepts; `passwordSecret` must be one. */
const VAULT_NAME = /^[A-Za-z0-9._-]{1,128}$/;
/** A named parameter as written after `:` in a statement. */
export const DATABASE_PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const DATABASE_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['engine', 'connection', 'statement', 'outputPath'],
    properties: {
        engine: { enum: ['sqlite', 'postgres', 'sqlserver', 'mysql'] },
        connection: {
            type: 'object', additionalProperties: false,
            properties: {
                file: { type: 'string', minLength: 1 },
                host: { type: 'string', minLength: 1 },
                port: { type: 'integer', minimum: 1, maximum: 65535 },
                database: { type: 'string', minLength: 1 },
                user: { type: 'string', minLength: 1 },
                passwordSecret: { type: 'string', minLength: 1 },
                ssl: { type: 'boolean' }
            }
        },
        statement: { type: 'string', minLength: 1 },
        params: { type: 'object', propertyNames: { pattern: '^[A-Za-z_][A-Za-z0-9_]*$' }, additionalProperties: { type: 'string', minLength: 1 } },
        rowLimit: { type: 'integer', minimum: 1, maximum: DATABASE_MAX_ROW_LIMIT },
        changesData: { type: 'boolean' },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** One piece of a SQL text: code, a quoted literal or identifier, or a comment. */
export interface FlowSqlSegment { kind: 'code' | 'quoted' | 'comment'; text: string }

/**
 * Splits a SQL text into code, quoted parts ('...', "...", `...`, [...], PostgreSQL $tag$...$tag$) and comments
 * (-- and nested /* *\/), so that keywords, `;` and `:name` are only looked for in code. An unclosed part runs to the end.
 * `backslashEscapes` (MySQL) lets `\` escape the next character inside '...' and "...".
 */
export function scanSql(statement: string, backslashEscapes = false): FlowSqlSegment[] {
    const segments: FlowSqlSegment[] = [];
    let code = '';
    let index = 0;
    const flush = () => {
        if (code) segments.push({ kind: 'code', text: code });
        code = '';
    };
    const take = (kind: FlowSqlSegment['kind'], end: number) => {
        flush();
        segments.push({ kind, text: statement.slice(index, end) });
        index = end;
    };
    while (index < statement.length) {
        const char = statement[index];
        const next = statement[index + 1];
        if (char === '-' && next === '-') {
            const end = statement.indexOf('\n', index);
            take('comment', end < 0 ? statement.length : end);
        } else if (char === '/' && next === '*') {
            let depth = 1;
            let cursor = index + 2;
            while (cursor < statement.length && depth > 0) {
                if (statement.startsWith('/*', cursor)) { depth++; cursor += 2; }
                else if (statement.startsWith('*/', cursor)) { depth--; cursor += 2; }
                else cursor++;
            }
            take('comment', cursor);
        } else if (char === '\'' || char === '"' || char === '`' || char === '[') {
            const close = char === '[' ? ']' : char;
            let cursor = index + 1;
            while (cursor < statement.length) {
                if (backslashEscapes && statement[cursor] === '\\' && (char === '\'' || char === '"')) { cursor += 2; continue; }
                if (statement[cursor] === close) {
                    if (statement[cursor + 1] === close && close !== ']') { cursor += 2; continue; }
                    break;
                }
                cursor++;
            }
            take('quoted', Math.min(cursor + 1, statement.length));
        } else if (char === '$' && /[A-Za-z0-9_]/.test(statement[index - 1] || '') === false) {
            const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(statement.slice(index));
            if (!tag) { code += char; index++; continue; }
            const end = statement.indexOf(tag[0], index + tag[0].length);
            take('quoted', end < 0 ? statement.length : end + tag[0].length);
        } else {
            code += char;
            index++;
        }
    }
    flush();
    return segments;
}

/** The first keyword of statements that only read. */
const READ_STARTS = new Set(['select', 'with', 'show', 'explain', 'describe', 'desc', 'values', 'table', 'pragma']);
/** Keywords that change data, schema, rights or session anywhere in a statement (a CTE, SELECT INTO, FOR UPDATE). */
const CHANGE_WORDS = new Set([
    'insert', 'update', 'delete', 'merge', 'upsert', 'into', 'create', 'drop', 'alter', 'truncate', 'rename',
    'grant', 'revoke', 'exec', 'execute', 'call', 'do', 'copy', 'lock', 'vacuum', 'analyze', 'attach', 'detach', 'reindex',
    'set', 'begin', 'commit', 'rollback', 'savepoint', 'release', 'load', 'handler', 'declare', 'use', 'kill', 'backup', 'restore'
]);

/**
 * What a statement does: `read` only when it starts with a reading keyword and holds no keyword that changes
 * anything (a SQLite pragma with `=` changes); `change` otherwise; `empty` without code; `multiple` with more than one
 * statement. The block and the database service both use it (ADR-0008: read-only is checked before running).
 * The text is read with and without backslash escapes and the stricter answer wins, so a literal that ends
 * differently in MySQL and elsewhere cannot hide a second statement.
 */
export function classifyStatement(statement: string): 'read' | 'change' | 'empty' | 'multiple' {
    const plain = classifyScanned(scanSql(statement));
    const escaped = classifyScanned(scanSql(statement, true));
    for (const kind of ['multiple', 'change', 'read'] as const) if (plain === kind || escaped === kind) return kind;
    return 'empty';
}

function classifyScanned(segments: FlowSqlSegment[]): 'read' | 'change' | 'empty' | 'multiple' {
    const code = segments.filter(segment => segment.kind === 'code').map(segment => segment.text).join(' ');
    const parts = code.split(';').map(part => part.trim()).filter(Boolean);
    if (!parts.length) return 'empty';
    if (parts.length > 1) return 'multiple';
    const words = (parts[0].toLowerCase().match(/[a-z_][a-z0-9_]*/g) || []);
    const first = words[0] || '';
    if (!READ_STARTS.has(first)) return 'change';
    if (first === 'pragma' && parts[0].includes('=')) return 'change';
    return words.some(word => CHANGE_WORDS.has(word)) ? 'change' : 'read';
}

/** Why a statement cannot run with this `changesData`, as a translated message, or undefined. */
export function databaseStatementProblem(nodeId: string, statement: string, changesData: boolean): string | undefined {
    const kind = classifyStatement(statement);
    if (kind === 'empty') return t('blocks.database.statementEmpty', { nodeId });
    if (kind === 'multiple') return t('blocks.database.statementMultiple', { nodeId });
    if (kind === 'change' && !changesData) return t('blocks.database.changesRefused', { nodeId });
    return undefined;
}

function connectionProblem(node: FlowStudioNode, config: FlowStudioDatabaseConfig): { field: string; message: string } | undefined {
    const connection = config.connection || {};
    const nodeId = node.id;
    if (config.engine === 'sqlite') {
        const extra = Object.keys(connection).some(key => key !== 'file');
        if (!connection.file || extra) return { field: 'database.connection', message: t('blocks.database.fileRequired', { nodeId }) };
        return undefined;
    }
    if (connection.file || !connection.host || !connection.database || !connection.user) {
        return { field: 'database.connection', message: t('blocks.database.serverRequired', { nodeId, engine: config.engine }) };
    }
    if (connection.passwordSecret !== undefined && !VAULT_NAME.test(connection.passwordSecret)) {
        return { field: 'database.connection.passwordSecret', message: t('blocks.database.secretInvalid', { nodeId, name: connection.passwordSecret }) };
    }
    return undefined;
}

/** What a simulated Database node writes: no rows, and nothing changed. */
function simulatedQuery(): FlowStudioDatabaseResult {
    return { columns: [], rows: [], rowCount: 0, changed: 0, truncated: false };
}

/**
 * Database block (D5): runs one statement with named parameters `:name` on SQLite, PostgreSQL, SQL Server or MySQL.
 * It only reads unless `changesData` (ADR-0008), which makes it a write effect needing `tool:write`; read-only is
 * enforced by classifying the statement here and by the engine's read-only mode while it runs (the service).
 * Simulation writes an empty result.
 */
export const databaseBlock: FlowStudioBlockHandler = {
    type: 'database',
    configKey: 'database',
    configSchema: DATABASE_CONFIG_SCHEMA,
    effect: 'read',
    effectOf(node) {
        return node.database?.changesData ? 'write' : 'read';
    },
    tool: {
        name: 'database',
        description: 'Runs one SQL statement on the database the author configured. Named parameters are written ":name" in the statement and their values given in "params"; never put values into the statement text. Returns { columns, rows, rowCount, changed, truncated }; a statement that changes data is refused unless the author allowed changes.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['statement'],
            properties: {
                statement: { type: 'string', minLength: 1, description: 'Exactly one SQL statement with named parameters ":name".' },
                params: { type: 'object', description: 'Parameter name (without ":") -> value.' }
            }
        },
        requiredConfig: ['engine', 'connection', 'changesData'],
        toConfig(input, fixed) {
            const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params)
                ? Object.fromEntries(Object.keys(input.params as Record<string, unknown>).filter(name => DATABASE_PARAM_NAME.test(name)).map(name => [name, `${FLOW_TOOL_INPUT_PATH}.params.${name}`]))
                : undefined;
            return {
                ...(typeof input.statement === 'string' ? { statement: input.statement } : {}),
                ...(params ? { params } : {}),
                ...fixed,
                outputPath: FLOW_TOOL_RESULT_PATH
            };
        }
    },
    authoring: {
        summary: 'Database: runs one "statement" with named parameters ":name" ("params" maps them to state paths) on engine sqlite (connection.file inside the file roots), postgres, sqlserver or mysql (connection host, port, database, user, passwordSecret as a vault name); read-only unless "changesData" is true; at most "rowLimit" rows (default 1000, up to 100000); writes { columns, rows, rowCount, changed, truncated } to outputPath.',
        example: { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'select * from orders where month = :month', params: { month: 'input.month' }, outputPath: 'orders' }
    },
    validate(node, issue) {
        validateBlockConfig(databaseBlock, node, issue);
        const config = node.database;
        if (!config || typeof config.statement !== 'string') return;
        const statementProblem = databaseStatementProblem(node.id, config.statement, config.changesData === true);
        if (statementProblem) issue('error', 'database.statement', statementProblem, 'database.statement');
        const problem = connectionProblem(node, config);
        if (problem) issue('error', problem.field, problem.message, problem.field);
    },
    async execute(node, context, runtime) {
        const config = node.database as FlowStudioDatabaseConfig;
        if (runtime.simulation) return { context: writeStatePath(context, config.outputPath, simulatedQuery()) };
        const changesData = config.changesData === true;
        const problem = databaseStatementProblem(node.id, config.statement, changesData);
        if (problem) throw new Error(problem);
        const service = runtime.services.database;
        if (!service) throw new Error(runtime.t('blocks.serviceMissing', { type: 'database', service: 'database' }));
        const params = Object.fromEntries(Object.entries(config.params || {}).map(([name, statePath]) => [name, readStatePath(context, statePath)]));
        await runtime.authorize(changesData ? 'tool:write' : 'tool:read');
        const request = {
            engine: config.engine, connection: config.connection, statement: config.statement, params,
            rowLimit: config.rowLimit ?? DATABASE_DEFAULT_ROW_LIMIT, changesData
        };
        const digest = shortDigest(request);
        const roots = fileRootsOf(runtime.graph, node, runtime.workspaceRoot);
        const result = await runtime.withEffect(
            changesData ? 'write' : 'read',
            `database:${runtime.runId}:${node.id}:${digest}`,
            () => service.query({ ...request, roots }, runtime.signal)
        );
        return { context: writeStatePath(context, config.outputPath, result) };
    }
};
