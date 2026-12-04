import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { DATABASE_DEFAULT_ROW_LIMIT, t, type FlowStudioDatabaseConfig, type FlowStudioDatabaseConnection } from 'flow-studio-shared';
import { parseJsonOption } from '../../json-option';
import { print, printJson } from '../../print';
import type { FlowFeature, FlowFeatureContext } from '../types';
import { FlowDatabaseService } from './database-service';

const ENGINES: ReadonlyArray<FlowStudioDatabaseConfig['engine']> = ['sqlite', 'postgres', 'sqlserver', 'mysql'];

/** A JSON object given inline or as `@file` (relative to the current folder); a bad value names the option. */
async function jsonObjectOption(option: string, raw: string): Promise<Record<string, unknown>> {
    const value = await parseJsonOption(option, raw, 'database.jsonInvalid');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(t('database.jsonInvalid', { option, detail: 'not an object' }));
    return value as Record<string, unknown>;
}

/**
 * `flow database query --engine <engine> --connection <json|@file> --statement <sql> [--params <json>]
 * [--changes-data] [--row-limit <n>] [--json]`. A SQLite file is relative to the current folder and must be inside
 * the workspace.
 */
const databaseCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'database');
    const { values, positionals } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: {
            engine: { type: 'string' }, connection: { type: 'string' }, statement: { type: 'string' }, params: { type: 'string' },
            'changes-data': { type: 'boolean' }, 'row-limit': { type: 'string' }, json: { type: 'boolean' }, workspace: { type: 'string' }
        },
        strict: false,
        allowPositionals: true
    });
    const json = values.json === true || ctx.options.json === true;
    const fail = (error: string) => {
        if (json) printJson({ ok: false, error });
        else print(error);
        process.exitCode = 1;
    };
    const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
    const engine = text(values.engine);
    const connectionRaw = text(values.connection);
    const statement = text(values.statement);
    if (positionals[0] !== 'query' || !engine || !connectionRaw || !statement) return fail(t('database.usage'));
    if (!(ENGINES as readonly string[]).includes(engine)) return fail(t('database.engineInvalid', { engine }));
    const rowLimitRaw = text(values['row-limit']);
    const rowLimit = rowLimitRaw ? Number(rowLimitRaw) : DATABASE_DEFAULT_ROW_LIMIT;
    try {
        const connection = await jsonObjectOption('--connection', connectionRaw) as FlowStudioDatabaseConnection;
        if (engine === 'sqlite' && typeof connection.file === 'string') connection.file = path.resolve(connection.file);
        const paramsRaw = text(values.params);
        const params = paramsRaw ? await jsonObjectOption('--params', paramsRaw) : {};
        const result = await new FlowDatabaseService(ctx.secrets).query({
            engine: engine as FlowStudioDatabaseConfig['engine'], connection, statement, params, rowLimit,
            changesData: values['changes-data'] === true,
            roots: { workspaceRoot: ctx.workspaceRoot, graph: [ctx.workspaceRoot] }
        }, new AbortController().signal);
        if (json) printJson({ ok: true, result });
        else {
            if (result.columns.length) print(JSON.stringify(result.rows, null, 2));
            print(t('database.done', { rows: result.rowCount, changed: result.changed }));
            if (result.truncated) print(t('database.truncated', { limit: rowLimit }));
        }
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
    }
};

/** Database (D5): the database service for the Database block, and `flow database query`. */
export const databaseFeature: FlowFeature = {
    id: 'database',
    messages: {
        en: {
            usage: '  flow database query --engine <sqlite|postgres|sqlserver|mysql> --connection <json|@file> --statement <sql> [--params <json|@file>] [--changes-data] [--row-limit <n>] [--json] [--workspace <folder>]',
            engineInvalid: 'Unknown database engine "{engine}": use sqlite, postgres, sqlserver or mysql.',
            jsonInvalid: 'The value of {option} is not a valid JSON object: {detail}',
            rowLimitInvalid: 'The row limit must be a whole number from 1 to {max}.',
            oneStatement: 'Give exactly one SQL statement.',
            changesRefused: 'The statement changes data; allow it with "changesData" (--changes-data).',
            paramMissing: 'The statement uses the parameter ":{name}", which has no value.',
            secretMissing: 'The vault has no secret named "{name}" for the database password.',
            done: '{rows} row(s) read, {changed} row(s) changed.',
            truncated: 'Only the first {limit} rows are shown; limit the statement itself for large results.'
        },
        'pt-BR': {
            usage: '  flow database query --engine <sqlite|postgres|sqlserver|mysql> --connection <json|@arquivo> --statement <sql> [--params <json|@arquivo>] [--changes-data] [--row-limit <n>] [--json] [--workspace <pasta>]',
            engineInvalid: 'Banco de dados desconhecido "{engine}": use sqlite, postgres, sqlserver ou mysql.',
            jsonInvalid: 'O valor de {option} não é um objeto JSON válido: {detail}',
            rowLimitInvalid: 'O limite de linhas deve ser um número inteiro de 1 a {max}.',
            oneStatement: 'Informe exatamente um comando SQL.',
            changesRefused: 'O comando altera dados; permita com "changesData" (--changes-data).',
            paramMissing: 'O comando usa o parâmetro ":{name}", que não tem valor.',
            secretMissing: 'O cofre não tem um segredo chamado "{name}" para a senha do banco de dados.',
            done: '{rows} linha(s) lida(s), {changed} linha(s) alterada(s).',
            truncated: 'Só as primeiras {limit} linhas são mostradas; limite o próprio comando para resultados grandes.'
        }
    },
    services: ctx => ({ database: new FlowDatabaseService(ctx.secrets) }),
    commands: { database: databaseCommand }
};

export { FlowDatabaseService } from './database-service';
export { DATABASE_RUNNERS, type FlowDatabaseRun, type FlowDatabaseRunner } from './drivers';
export { bindNamed, type FlowBoundStatement } from './statements';
