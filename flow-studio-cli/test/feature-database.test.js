'use strict';

// The `database` feature (D5): named parameters per engine, the Database block in real runs against SQLite (bound
// parameters into the state, a change refused without `changesData`, needing `tool:write` and recorded as a write
// effect with it, the row limit, the engine's own read-only mode), an agent retry refused for a mutating database
// tool, the password read from the vault at use, `flow database query`, and PostgreSQL, SQL Server and MySQL in
// containers when Docker is available.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FLOW_GRAPH_FORMAT, runFlowStudioGraph, setLocale, t: message, validateFlowStudioGraph } = require('../../flow-studio-shared/lib');
const { createBlockServices } = require('../lib/features/index');
const { DATABASE_RUNNERS, FlowDatabaseService, bindNamed } = require('../lib/features/database/index');
const { dockerAvailable, startDatabase } = require('./helpers/docker-databases');

setLocale('en');

const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const signal = new AbortController().signal;

/** A vault holding the given secrets, recording every name read. */
function fakeVault(values = {}) {
    const reads = [];
    return { reads, async get(name) { reads.push(name); return values[name]; }, async set(name, value) { values[name] = value; } };
}

/** A workspace with `data/sales.sqlite`: a table `orders` of five rows. */
async function workspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-database-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, 'data'));
    const { DatabaseSync } = require('node:sqlite');
    const database = new DatabaseSync(path.join(root, 'data', 'sales.sqlite'));
    database.exec('create table orders (id integer primary key, month text, total real, paid integer)');
    const insert = database.prepare('insert into orders (month, total, paid) values (?, ?, 0)');
    for (const [month, total] of [['2026-11', 10], ['2026-11', 20], ['2026-12', 30], ['2026-12', 40], ['2026-12', 50]]) insert.run(month, total);
    database.close();
    return { root, roots: { workspaceRoot: root, graph: [root] } };
}

function graph(database, allow = ['tool:read']) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'database', name: 'Database', start: 'db',
        nodes: [
            { id: 'db', type: 'database', label: 'Database', database, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow }
    };
}

function services(root, vault = fakeVault()) {
    return createBlockServices({ workspaceRoot: root, options: {}, secrets: vault });
}

test('named parameters become $n for PostgreSQL, @name for SQL Server, ? for MySQL and stay for SQLite', () => {
    const statement = "select * from t where a = :a and b = :b and c = :a and d = 'x:y' and e::text = :b -- :z";
    const params = { a: 1, b: 'two' };
    assert.deepEqual(bindNamed(statement, 'postgres', params), {
        text: "select * from t where a = $1 and b = $2 and c = $1 and d = 'x:y' and e::text = $2 -- :z", values: [1, 'two'], named: {}
    });
    assert.deepEqual(bindNamed(statement, 'mysql', params).values, [1, 'two', 1, 'two']);
    assert.match(bindNamed(statement, 'mysql', params).text, /a = \? and b = \? and c = \? and d = 'x:y' and e::text = \? -- :z$/);
    assert.deepEqual(bindNamed(statement, 'sqlserver', params), {
        text: "select * from t where a = @a and b = @b and c = @a and d = 'x:y' and e::text = @b -- :z", values: [], named: params
    });
    assert.equal(bindNamed(statement, 'sqlite', params).text, statement);
    assert.throws(() => bindNamed('select :missing', 'sqlite', {}), { message: message('database.paramMissing', { name: 'missing' }) });
    assert.throws(() => bindNamed('select 1; select 2', 'postgres', {}), { message: message('database.oneStatement') });
});

test('SQLite: bound parameters return rows into the state; the row limit sets truncated', async t => {
    const { root } = await workspace(t);
    const config = { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'select id, total from orders where month = :month order by id', params: { month: 'month' }, outputPath: 'orders' };
    const result = await runFlowStudioGraph({ graph: graph(config), input: { month: '2026-12' }, services: services(root), workspaceRoot: root });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.orders, {
        columns: ['id', 'total'], rows: [{ id: 3, total: 30 }, { id: 4, total: 40 }, { id: 5, total: 50 }], rowCount: 3, changed: 0, truncated: false
    });
    assert.ok(result.effects.some(effect => effect.nodeId === 'db' && effect.kind === 'read' && effect.status === 'completed'));

    const limited = await runFlowStudioGraph({ graph: graph({ ...config, rowLimit: 2 }), input: { month: '2026-12' }, services: services(root), workspaceRoot: root });
    assert.equal(limited.status, 'completed', limited.error);
    assert.deepEqual([limited.finalContext.orders.rowCount, limited.finalContext.orders.truncated], [2, true]);

    const outside = await runFlowStudioGraph({ graph: graph({ ...config, connection: { file: '../elsewhere.sqlite' } }), input: { month: '2026-12' }, services: services(root), workspaceRoot: root });
    assert.equal(outside.status, 'failed', 'a file outside the file roots is refused');
});

test('SQLite: an UPDATE is refused without changesData, needs tool:write with it and is recorded as a write effect', async t => {
    const { root, roots } = await workspace(t);
    const update = { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'update orders set paid = 1 where month = :month', params: { month: 'month' }, outputPath: 'updated' };

    await assert.rejects(
        runFlowStudioGraph({ graph: graph(update, ['tool:read', 'tool:write']), input: { month: '2026-11' }, services: services(root), workspaceRoot: root }),
        { message: /changesData/ },
        'validation refuses the graph before it runs'
    );
    await assert.rejects(
        new FlowDatabaseService(fakeVault()).query({ engine: 'sqlite', connection: update.connection, statement: update.statement, params: { month: 'x' }, rowLimit: 10, changesData: false, roots }, signal),
        { message: message('database.changesRefused') }
    );

    const changing = { ...update, changesData: true };
    const denied = await runFlowStudioGraph({ graph: graph(changing, ['tool:read']), input: { month: '2026-11' }, services: services(root), workspaceRoot: root });
    assert.notEqual(denied.status, 'completed', 'without tool:write the change does not run');
    assert.ok(!denied.effects.some(effect => effect.kind === 'write' && effect.status === 'completed'));

    const allowed = await runFlowStudioGraph({ graph: graph(changing, ['tool:read', 'tool:write']), input: { month: '2026-11' }, services: services(root), workspaceRoot: root });
    assert.equal(allowed.status, 'completed', allowed.error);
    assert.deepEqual(allowed.finalContext.updated, { columns: [], rows: [], rowCount: 0, changed: 2, truncated: false });
    const effect = allowed.effects.find(item => item.nodeId === 'db');
    assert.deepEqual([effect.kind, effect.status], ['write', 'completed']);
    assert.match(effect.idempotencyKey, /^database:/);

    // The engine's read-only mode holds even if the classification were bypassed.
    await assert.rejects(DATABASE_RUNNERS.sqlite({ connection: update.connection, statement: 'update orders set paid = 2', params: {}, rowLimit: 10, changesData: false, roots }, signal), /readonly|read-only|read only/i);
});

test('an agent node listing a database tool that changes data cannot declare a retry', () => {
    const agentGraph = {
        format: FLOW_GRAPH_FORMAT, id: 'agent-db', name: 'Agent', start: 'agent', permissions: { allow: ['runner:invoke', 'tool:read', 'tool:write', 'tool:mutate'] },
        nodes: [
            {
                id: 'agent', type: 'agent', label: 'Agent', prompt: 'Mark the orders paid', runner: { providerId: 'fake' }, outputs: { answer: 'answer' }, next: 'end',
                agentTools: [{ use: 'database', config: { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, changesData: true } }],
                onError: { retry: { times: 2, delayMs: 0 } }
            },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
    const codes = validateFlowStudioGraph(agentGraph).errors.map(issue => issue.code);
    assert.ok(codes.includes('onError.retry.unsafe'), codes.join(', '));
    agentGraph.nodes[0].agentTools[0].config.changesData = false;
    assert.ok(!validateFlowStudioGraph(agentGraph).errors.some(issue => issue.code === 'onError.retry.unsafe'), 'a read-only database tool may retry');
});

test('the password is read from the vault by name at use; a missing secret is an error', async () => {
    const seen = [];
    const runner = async run => { seen.push(run); return { columns: [], rows: [], rowCount: 0, changed: 0, truncated: false }; };
    const vault = fakeVault({ SALES_DB: 's3cret' });
    const service = new FlowDatabaseService(vault, { sqlite: runner, postgres: runner, mysql: runner, sqlserver: runner });
    const connection = { host: 'db.local', database: 'sales', user: 'flow', passwordSecret: 'SALES_DB' };
    assert.deepEqual(vault.reads, [], 'nothing is read before a query');
    await service.query({ engine: 'postgres', connection, statement: 'select 1', params: {}, rowLimit: 10, changesData: false, roots: {} }, signal);
    assert.deepEqual(vault.reads, ['SALES_DB']);
    assert.equal(seen[0].password, 's3cret');
    assert.equal(seen[0].connection.passwordSecret, 'SALES_DB');
    await assert.rejects(
        service.query({ engine: 'mysql', connection: { ...connection, passwordSecret: 'NOPE' }, statement: 'select 1', params: {}, rowLimit: 10, changesData: false, roots: {} }, signal),
        { message: message('database.secretMissing', { name: 'NOPE' }) }
    );
});

async function cli(cwd, args) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    const [code] = await once(child, 'exit');
    return { code, stdout };
}

test('flow database query prints JSON and exits non-zero on a refused change', async t => {
    const { root } = await workspace(t);
    const ok = await cli(root, ['database', 'query', '--engine', 'sqlite', '--connection', '{"file":"data/sales.sqlite"}', '--statement', 'select count(*) as n from orders where month = :m', '--params', '{"m":"2026-12"}', '--json']);
    assert.equal(ok.code, 0, ok.stdout);
    assert.deepEqual(JSON.parse(ok.stdout), { ok: true, result: { columns: ['n'], rows: [{ n: 3 }], rowCount: 1, changed: 0, truncated: false } });
    const refused = await cli(root, ['database', 'query', '--engine', 'sqlite', '--connection', '{"file":"data/sales.sqlite"}', '--statement', 'delete from orders', '--json']);
    assert.equal(refused.code, 1);
    assert.deepEqual(JSON.parse(refused.stdout), { ok: false, error: message('database.changesRefused') });
    const changed = await cli(root, ['database', 'query', '--engine', 'sqlite', '--connection', '{"file":"data/sales.sqlite"}', '--statement', 'delete from orders where month = :m', '--params', '{"m":"2026-11"}', '--changes-data', '--json']);
    assert.equal(changed.code, 0, changed.stdout);
    assert.equal(JSON.parse(changed.stdout).result.changed, 2);
});

/** The statements of each server engine: a table, two rows and a query by parameter. */
const SERVER_CASES = {
    postgres: { create: 'create table if not exists items (id int primary key, name text, price numeric)', clear: 'delete from items' },
    mysql: { create: 'create table if not exists items (id int primary key, name varchar(50), price decimal(10,2))', clear: 'delete from items' },
    sqlserver: { create: "if object_id('items') is null create table items (id int primary key, name nvarchar(50), price decimal(10,2))", clear: 'delete from items' }
};

for (const engine of Object.keys(SERVER_CASES)) {
    test(`${engine} in a container: bound parameters, a refused change, a change with changesData, the read-only transaction, the row limit and the vault password`, async t => {
        if (!(await dockerAvailable())) {
            t.skip('Docker is not available');
            return;
        }
        const server = await startDatabase(engine);
        t.after(server.stop);
        const vault = fakeVault({ DB_PASSWORD: server.password });
        const service = new FlowDatabaseService(vault);
        const connection = { ...server.connection, passwordSecret: 'DB_PASSWORD' };
        const query = (statement, params = {}, changesData = false, rowLimit = 100) => service.query({ engine, connection, statement, params, rowLimit, changesData, roots: {} }, signal);
        const { create, clear } = SERVER_CASES[engine];
        await query(create, {}, true);
        await query(clear, {}, true);
        const inserted = await query('insert into items (id, name, price) values (:id, :name, :price)', { id: 1, name: 'pen', price: 2 }, true);
        assert.equal(inserted.changed, 1);
        await query('insert into items (id, name, price) values (:id, :name, :price)', { id: 2, name: 'book', price: 12 }, true);

        const rows = await query('select id, name from items where name = :name or id = :id order by id', { name: 'book', id: 1 });
        assert.deepEqual(rows.columns, ['id', 'name']);
        assert.deepEqual(rows.rows, [{ id: 1, name: 'pen' }, { id: 2, name: 'book' }]);
        assert.equal(rows.truncated, false);
        assert.deepEqual(vault.reads.slice(-1), ['DB_PASSWORD']);

        await assert.rejects(query('update items set price = 0'), { message: message('database.changesRefused') });
        const updated = await query('update items set price = :price where id = :id', { price: 3, id: 1 }, true);
        assert.equal(updated.changed, 1);

        // Even with the classification bypassed, a read cannot change data: PostgreSQL and MySQL refuse it in their
        // read-only transaction, SQL Server rolls its transaction back.
        const bypass = DATABASE_RUNNERS[engine]({ connection: server.connection, password: server.password, statement: 'update items set price = 99', params: {}, rowLimit: 10, changesData: false, roots: {} }, signal);
        if (engine === 'sqlserver') await bypass;
        else await assert.rejects(bypass);
        const after = await query('select price from items where id = 1');
        assert.equal(Number(after.rows[0].price), 3, 'the price is unchanged');

        const limited = await query('select id from items order by id', {}, false, 1);
        assert.deepEqual([limited.rowCount, limited.truncated], [1, true]);
    });
}
