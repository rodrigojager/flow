'use strict';

// Database servers in throwaway containers for the Database feature's tests: PostgreSQL, MySQL and SQL Server,
// each published on a random loopback port, labeled for the project and removed when stopped.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

const PASSWORD = 'Flow-test-9x!';
const IMAGES = {
    postgres: { image: 'postgres:17-alpine', port: 5432, env: { POSTGRES_PASSWORD: PASSWORD, POSTGRES_DB: 'flow' }, user: 'postgres', database: 'flow' },
    mysql: { image: 'mysql:8.4', port: 3306, env: { MYSQL_ROOT_PASSWORD: PASSWORD, MYSQL_DATABASE: 'flow' }, user: 'root', database: 'flow', ssl: true },
    sqlserver: { image: 'mcr.microsoft.com/mssql/server:2022-latest', port: 1433, env: { ACCEPT_EULA: 'Y', MSSQL_SA_PASSWORD: PASSWORD, MSSQL_MEMORY_LIMIT_MB: '2048' }, user: 'sa', database: 'master' }
};

let available;

/** The default probe: `select 1` through the feature's own runner of the engine. */
function selectOne(engine) {
    const { DATABASE_RUNNERS } = require('../../lib/features/database/drivers');
    return (connection, password) => DATABASE_RUNNERS[engine]({
        connection, password, statement: 'select 1 as one', params: {}, rowLimit: 1, changesData: false, roots: {}
    }, new AbortController().signal);
}

/** Whether `docker version` answers (cached). */
async function dockerAvailable() {
    if (available === undefined) {
        available = await run('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 20000, windowsHide: true })
            .then(() => true, () => false);
    }
    return available;
}

/**
 * Starts a server of `engine` and waits until `probe(connection, password)` succeeds (up to `timeoutMs`).
 * Returns the connection (without the password), the password and `stop()`.
 */
async function startDatabase(engine, probe = selectOne(engine), timeoutMs = 240000) {
    const spec = IMAGES[engine];
    const args = ['run', '-d', '--rm', '--label', 'jproject.project=flow', '-p', `127.0.0.1::${spec.port}`];
    for (const [key, value] of Object.entries(spec.env)) args.push('-e', `${key}=${value}`);
    const { stdout } = await run('docker', [...args, spec.image], { timeout: 600000, windowsHide: true });
    const id = stdout.trim();
    const stop = () => run('docker', ['rm', '-f', id], { timeout: 60000, windowsHide: true }).then(() => undefined, () => undefined);
    try {
        const { stdout: mapped } = await run('docker', ['port', id, `${spec.port}/tcp`], { timeout: 20000, windowsHide: true });
        const port = Number(/:(\d+)\s*$/m.exec(mapped.trim().split(/\r?\n/)[0])[1]);
        const connection = { host: '127.0.0.1', port, database: spec.database, user: spec.user, ...(spec.ssl ? { ssl: true } : {}) };
        const deadline = Date.now() + timeoutMs;
        let lastError;
        while (Date.now() < deadline) {
            try {
                await probe(connection, PASSWORD);
                return { connection, password: PASSWORD, stop };
            } catch (error) {
                lastError = error;
                await new Promise(resolve => setTimeout(resolve, 2000));
            }
        }
        throw new Error(`The ${engine} container did not accept connections: ${lastError && lastError.message}`);
    } catch (error) {
        await stop();
        throw error;
    }
}

module.exports = { dockerAvailable, startDatabase };
