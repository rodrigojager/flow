'use strict';

// The Database block (D5): classification of reads and changes, one statement only, connection checks by engine,
// the tool form's fixed config, simulation, and a real run against a fake database service.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    FLOW_GRAPH_FORMAT,
    blockHandlerFor,
    classifyStatement,
    runFlowStudioGraph,
    scanSql,
    setLocale,
    t,
    validateFlowStudioGraph
} = require('../lib');

setLocale('en');

const POSTGRES = { host: 'db.local', port: 5432, database: 'sales', user: 'flow', passwordSecret: 'SALES_DB' };

function graph(database, extra = {}) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'database', name: 'Database', start: 'db',
        nodes: [
            { id: 'db', type: 'database', label: 'Database', database, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: { allow: ['tool:read'] },
        ...extra
    };
}

function errorsOf(database) {
    return validateFlowStudioGraph(graph(database)).errors.filter(issue => issue.code.startsWith('database.'));
}

test('classification: reads, changes, one statement only, keywords hidden in quotes and comments', () => {
    for (const read of [
        'select * from orders where month = :month',
        '  SELECT 1;  ',
        'with recent as (select * from orders) select * from recent',
        "select 'insert; delete' as text -- update t\n",
        'select "update" from t /* drop table t; */',
        'explain select 1',
        'pragma table_info(orders)',
        'show tables',
        'select replace(name, \'a\', \'b\') from t',
        'select $$; delete from t$$',
        'select a::int from t'
    ]) assert.equal(classifyStatement(read), 'read', read);
    for (const change of [
        'update orders set paid = 1 where id = :id',
        'insert into orders values (1)',
        'delete from orders',
        'with gone as (delete from orders returning *) select * from gone',
        'select * into backup from orders',
        'select * from orders for update',
        'create table t (a int)',
        'pragma journal_mode = wal',
        'exec sp_who',
        'merge into t using s on t.id = s.id when matched then delete'
    ]) assert.equal(classifyStatement(change), 'change', change);
    assert.equal(classifyStatement('select 1; select 2'), 'multiple');
    assert.equal(classifyStatement('select 1; delete from t'), 'multiple');
    assert.equal(classifyStatement("select 'x\\'; delete from t; --'"), 'multiple', 'a backslash-escaped quote cannot hide a statement');
    assert.equal(classifyStatement('  -- nothing\n ; '), 'empty');
    assert.deepEqual(scanSql("a 'b' -- c\nd").map(segment => segment.kind), ['code', 'quoted', 'code', 'comment', 'code']);
});

test('validation: one statement, a change only with changesData, connection fields by engine, a vault name, a row limit up to 100000', () => {
    assert.deepEqual(errorsOf({ engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'select * from t where a = :a', params: { a: 'input.a' }, outputPath: 'out' }), []);
    assert.deepEqual(errorsOf({ engine: 'postgres', connection: POSTGRES, statement: 'update t set a = 1', changesData: true, rowLimit: 100000, outputPath: 'out' }), []);

    const refused = errorsOf({ engine: 'sqlite', connection: { file: 'a.sqlite' }, statement: 'update t set a = 1', outputPath: 'out' });
    assert.deepEqual(refused.map(issue => [issue.code, issue.message]), [['database.statement', t('blocks.database.changesRefused', { nodeId: 'db' })]]);
    const multiple = errorsOf({ engine: 'sqlite', connection: { file: 'a.sqlite' }, statement: 'select 1; select 2', outputPath: 'out' });
    assert.deepEqual(multiple.map(issue => issue.message), [t('blocks.database.statementMultiple', { nodeId: 'db' })]);
    const noFile = errorsOf({ engine: 'sqlite', connection: { host: 'x' }, statement: 'select 1', outputPath: 'out' });
    assert.deepEqual(noFile.map(issue => issue.message), [t('blocks.database.fileRequired', { nodeId: 'db' })]);
    const noHost = errorsOf({ engine: 'mysql', connection: { database: 'd', user: 'u' }, statement: 'select 1', outputPath: 'out' });
    assert.deepEqual(noHost.map(issue => issue.message), [t('blocks.database.serverRequired', { nodeId: 'db', engine: 'mysql' })]);
    const badSecret = errorsOf({ engine: 'sqlserver', connection: { ...POSTGRES, passwordSecret: 'not a name' }, statement: 'select 1', outputPath: 'out' });
    assert.deepEqual(badSecret.map(issue => issue.message), [t('blocks.database.secretInvalid', { nodeId: 'db', name: 'not a name' })]);
    for (const bad of [
        { engine: 'sqlite', connection: { file: 'a' }, statement: 'select 1', rowLimit: 0, outputPath: 'out' },
        { engine: 'sqlite', connection: { file: 'a' }, statement: 'select 1', rowLimit: 100001, outputPath: 'out' },
        { engine: 'oracle', connection: { file: 'a' }, statement: 'select 1', outputPath: 'out' },
        { engine: 'sqlite', connection: { file: 'a' }, statement: 'select 1', params: { 'a.b': 'x' }, outputPath: 'out' }
    ]) assert.ok(errorsOf(bad).some(issue => issue.code === 'database.config'), JSON.stringify(bad));
    for (const locale of ['en', 'pt-BR']) {
        setLocale(locale);
        for (const key of ['summary', 'statementEmpty', 'statementMultiple', 'changesRefused', 'fileRequired', 'serverRequired', 'secretInvalid']) {
            assert.notEqual(t(`blocks.database.${key}`), `blocks.database.${key}`);
        }
    }
    setLocale('en');
});

test('the tool form: statement and params from the model, engine, connection and changesData fixed by the author', () => {
    const handler = blockHandlerFor('database');
    const form = handler.tool;
    assert.equal(form.name, 'database');
    assert.deepEqual(form.requiredConfig, ['engine', 'connection', 'changesData']);
    assert.deepEqual(form.inputSchema.required, ['statement']);
    const fixed = { engine: 'sqlite', connection: { file: 'a.sqlite' }, changesData: false };
    const config = form.toConfig({ statement: 'select * from t where a = :a', params: { a: 1, 'bad.name': 2 }, engine: 'postgres', changesData: true }, fixed);
    assert.deepEqual(config, {
        statement: 'select * from t where a = :a', params: { a: 'toolInput.params.a' },
        engine: 'sqlite', connection: { file: 'a.sqlite' }, changesData: false, outputPath: 'toolResult'
    });
    assert.equal(handler.effectOf({ id: 'd', type: 'database', label: 'd', database: config }), 'read');
    assert.equal(handler.effectOf({ id: 'd', type: 'database', label: 'd', database: { ...config, changesData: true } }), 'write');
});

test('simulation writes an empty result; a real run binds params from the state through the service, as a read', async () => {
    const config = { engine: 'sqlite', connection: { file: 'data/sales.sqlite' }, statement: 'select * from t where a = :a', params: { a: 'a' }, outputPath: 'out' };
    const simulated = await runFlowStudioGraph({ graph: graph(config), input: { a: 7 }, simulationMode: true });
    assert.equal(simulated.status, 'completed', simulated.error);
    assert.deepEqual(simulated.finalContext.out, { columns: [], rows: [], rowCount: 0, changed: 0, truncated: false });

    const requests = [];
    const database = {
        async query(request) {
            requests.push(request);
            return { columns: ['a'], rows: [{ a: 7 }], rowCount: 1, changed: 0, truncated: false };
        }
    };
    const result = await runFlowStudioGraph({ graph: graph(config), input: { a: 7 }, services: { database }, workspaceRoot: process.cwd() });
    assert.equal(result.status, 'completed', result.error);
    assert.deepEqual(result.finalContext.out.rows, [{ a: 7 }]);
    assert.deepEqual(requests[0].params, { a: 7 });
    assert.equal(requests[0].rowLimit, 1000);
    assert.equal(requests[0].changesData, false);
    assert.ok(requests[0].roots.workspaceRoot);
});
