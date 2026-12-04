import { classifyStatement, DATABASE_MAX_ROW_LIMIT, t, type FlowStudioDatabaseResult, type FlowStudioDatabaseService } from 'flow-studio-shared';
import type { FlowFeatureSecrets } from '../types';
import { DATABASE_RUNNERS, type FlowDatabaseRunner } from './drivers';

type FlowDatabaseRequest = Parameters<FlowStudioDatabaseService['query']>[0];

/**
 * `FlowStudioDatabaseService`: checks the statement again (one statement; a change only with `changesData`), reads
 * the password from the vault by name at the moment of use (ADR-0010) and runs the engine's runner, which keeps a
 * read in the engine's read-only mode or transaction.
 */
export class FlowDatabaseService implements FlowStudioDatabaseService {
    constructor(
        private readonly secrets: FlowFeatureSecrets,
        private readonly runners: Readonly<Record<FlowDatabaseRequest['engine'], FlowDatabaseRunner>> = DATABASE_RUNNERS
    ) {}

    async query(request: FlowDatabaseRequest, signal: AbortSignal): Promise<FlowStudioDatabaseResult> {
        const kind = classifyStatement(request.statement);
        if (kind === 'empty' || kind === 'multiple') throw new Error(t('database.oneStatement'));
        if (kind === 'change' && !request.changesData) throw new Error(t('database.changesRefused'));
        const runner = this.runners[request.engine];
        if (!runner) throw new Error(t('database.engineInvalid', { engine: request.engine }));
        if (!Number.isInteger(request.rowLimit) || request.rowLimit < 1 || request.rowLimit > DATABASE_MAX_ROW_LIMIT) {
            throw new Error(t('database.rowLimitInvalid', { max: DATABASE_MAX_ROW_LIMIT }));
        }
        const name = request.connection.passwordSecret;
        let password: string | undefined;
        if (request.engine !== 'sqlite' && name) {
            password = await this.secrets.get(name);
            if (password === undefined) throw new Error(t('database.secretMissing', { name }));
        }
        return runner({
            connection: request.connection, ...(password !== undefined ? { password } : {}), statement: request.statement,
            params: request.params, rowLimit: request.rowLimit, changesData: request.changesData, roots: request.roots
        }, signal);
    }
}
