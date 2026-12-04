import { classifyStatement, scanSql, t, type FlowStudioDatabaseConfig } from 'flow-studio-shared';

/** A statement in the engine's own parameter syntax, with its values in the shape the driver takes. */
export interface FlowBoundStatement {
    text: string;
    /** PostgreSQL and MySQL: values by position. */
    values: unknown[];
    /** SQL Server and SQLite: values by name. */
    named: Record<string, unknown>;
}

const NAMED = /(^|[^:A-Za-z0-9_]):([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * Translates named parameters `:name` outside quotes and comments into the engine's syntax: `$n` for PostgreSQL
 * (one number per name), `@name` for SQL Server, `?` for MySQL (one value per occurrence), unchanged for SQLite.
 * `::type` casts are left alone. A missing parameter or more than one statement is an error.
 */
export function bindNamed(statement: string, engine: FlowStudioDatabaseConfig['engine'], params: Record<string, unknown>): FlowBoundStatement {
    if (classifyStatement(statement) === 'multiple') throw new Error(t('database.oneStatement'));
    const values: unknown[] = [];
    const named: Record<string, unknown> = {};
    const numbers = new Map<string, number>();
    const text = scanSql(statement, engine === 'mysql').map(segment => segment.kind !== 'code' ? segment.text : segment.text.replace(NAMED, (_match, before: string, name: string) => {
        if (!Object.prototype.hasOwnProperty.call(params, name)) throw new Error(t('database.paramMissing', { name }));
        const value = params[name] === undefined ? null : params[name];
        switch (engine) {
            case 'postgres': {
                if (!numbers.has(name)) {
                    values.push(value);
                    numbers.set(name, values.length);
                }
                return `${before}$${numbers.get(name)}`;
            }
            case 'mysql':
                values.push(value);
                return `${before}?`;
            case 'sqlserver':
                named[name] = value;
                return `${before}@${name}`;
            default:
                named[name] = value;
                return `${before}:${name}`;
        }
    })).join('');
    return { text, values, named };
}
