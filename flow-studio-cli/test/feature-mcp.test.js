'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { runFlowStudioGraph, setLocale } = require('../../flow-studio-shared/lib');
require('../lib/features/index'); // registers every feature's messages, as the CLI does
const { mcpFeature, MCP_CATALOG, catalogServerConfig, mcpCommandLine, readMcpConfig } = require('../lib/features/mcp/index');
const { FlowStudioFileRunStore } = require('../lib/run-store');
const { FlowStudioRunManager } = require('../lib/run-manager');

setLocale('en');

const SERVER_SCRIPT = path.join(__dirname, 'helpers', 'test-mcp-server.js');
/** Fake secret value; it must reach the server process and nothing else. */
const FAKE_SECRET = 'fake-mcp-secret-not-real-91c2';

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-mcp-'));
    const starts = path.join(root, 'starts.log');
    await fs.mkdir(path.join(root, '.flow-studio'), { recursive: true });
    await fs.writeFile(path.join(root, '.flow-studio', 'mcp.json'), JSON.stringify({
        servers: {
            test: { command: process.execPath, args: [SERVER_SCRIPT], env: { TEST_MCP_STARTS: starts, TEST_TOKEN: { secret: 'TEST_MCP_TOKEN' } } }
        }
    }));
    const services = [];
    const ctx = {
        workspaceRoot: root,
        options: {},
        secrets: { get: async name => name === 'TEST_MCP_TOKEN' ? FAKE_SECRET : undefined, set: async () => undefined }
    };
    const createServices = () => {
        const created = mcpFeature.services(ctx);
        services.push(created.mcp);
        return created;
    };
    t.after(async () => {
        for (const service of services) await service.endRun();
        await fs.rm(root, { recursive: true, force: true });
    });
    const startCount = async () => (await fs.readFile(starts, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
    return { root, ctx, createServices, startCount };
}

function graph(nodes, permissions = { allow: ['tool:read'] }) {
    const ids = nodes.map(node => node.id);
    return {
        version: 'flow-studio/v2',
        id: 'mcp-connectors',
        name: 'MCP connectors',
        start: 'start',
        permissions,
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: ids[0] },
            ...nodes.map((node, index) => ({ label: node.id, ...node, next: ids[index + 1] || 'end' })),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

const mcpNode = (id, tool, args, outputPath, permission = 'read') => ({ id, type: 'mcp', mcp: { server: 'test', tool, args, permission, outputPath } });

test('a tool of the test server is called with mapped arguments and its result lands in state', async t => {
    const { createServices, startCount } = await fixture(t);
    const services = createServices();
    const result = await runFlowStudioGraph({
        graph: graph([
            mcpNode('echo', 'echo', { text: '{{word}}', times: '{{count}}' }, 'mcp.echo'),
            mcpNode('sum', 'sum', { a: '{{left}}', b: '5' }, 'mcp.sum'),
            mcpNode('token', 'env', { name: 'TEST_TOKEN' }, 'mcp.token')
        ]),
        input: { word: 'flow', count: 2, left: 37 },
        services
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.mcp.echo, 'flow flow');
    assert.deepEqual(result.finalContext.mcp.sum, { sum: 42 });
    // The vault secret reaches the server process through its env.
    assert.equal(result.finalContext.mcp.token, FAKE_SECRET);
    // One server process serves every call of the run; ending the run closes it.
    assert.equal(await startCount(), 1);
    assert.equal(services.mcp.openClients, 1);
    await services.mcp.endRun();
    assert.equal(services.mcp.openClients, 0);
});

test('a call needing an ungranted permission is refused and the server never starts', async t => {
    const { createServices, startCount } = await fixture(t);
    const result = await runFlowStudioGraph({
        graph: graph([mcpNode('write', 'echo', { text: 'x' }, 'mcp.out', 'write')], { allow: ['tool:read'] }),
        input: {},
        services: createServices()
    });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /tool:write/);
    assert.equal(result.finalContext.mcp, undefined);
    assert.equal(await startCount(), 0);
});

test('a tool error, an unknown server and a missing secret fail the node with a clear message', async t => {
    const { root, createServices } = await fixture(t);
    const failed = await runFlowStudioGraph({ graph: graph([mcpNode('fail', 'fail', {}, 'mcp.out')]), input: {}, services: createServices() });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /the test tool failed on purpose/);

    const unknown = await runFlowStudioGraph({
        graph: graph([{ id: 'x', type: 'mcp', mcp: { server: 'nowhere', tool: 'echo', permission: 'read', outputPath: 'out' } }]),
        input: {}, services: createServices()
    });
    assert.equal(unknown.status, 'failed');
    assert.match(unknown.error, /"nowhere" is not in/);

    await fs.writeFile(path.join(root, '.flow-studio', 'mcp.json'), JSON.stringify({
        servers: { test: { command: process.execPath, args: [SERVER_SCRIPT], env: { TEST_TOKEN: { secret: 'ABSENT_SECRET' } } } }
    }));
    const noSecret = await runFlowStudioGraph({ graph: graph([mcpNode('echo', 'echo', { text: 'x' }, 'mcp.out')]), input: {}, services: createServices() });
    assert.equal(noSecret.status, 'failed');
    assert.match(noSecret.error, /ABSENT_SECRET/);
});

test('the run manager closes the run\'s MCP clients when the run ends', async t => {
    const { root, createServices } = await fixture(t);
    const services = createServices();
    const manager = new FlowStudioRunManager(new FlowStudioFileRunStore(path.join(root, 'runs')));
    const started = await manager.start({ graph: graph([mcpNode('echo', 'echo', { text: 'hi' }, 'mcp.echo')]), input: {}, services });
    const record = await manager.wait(started.id);
    assert.equal(record.status, 'completed', record.error);
    assert.equal(record.result.finalContext.mcp.echo, 'hi');
    assert.equal(services.mcp.openClients, 0);
    assert.equal(JSON.stringify(record).includes(FAKE_SECRET), false);
});

/** Calls the feature's routes the way the server does. */
async function route(ctx, method, pathname, payload) {
    let answer;
    const handled = await (async () => {
        for (const handler of mcpFeature.routes) {
            if (await handler({
                method, pathname, parsed: new URL(`http://localhost${pathname}`), feature: ctx,
                sendJson: (status, body) => { answer = { status, body }; },
                body: async () => payload
            })) return true;
        }
        return false;
    })();
    return { handled, ...answer };
}

test('connector routes list the catalog, add a server only after the shown command is confirmed and list its tools', async t => {
    const { root, ctx } = await fixture(t);
    for (const entry of MCP_CATALOG) {
        assert.deepEqual(Object.keys(entry).sort(), ['args', 'command', 'description', 'env', 'id', 'name', 'permission']);
        assert.ok(['npx', 'uvx'].includes(entry.command), entry.id);
    }
    for (const id of ['fetch', 'filesystem', 'github', 'slack', 'wordpress']) assert.ok(MCP_CATALOG.some(entry => entry.id === id), id);

    const listed = await route(ctx, 'GET', '/api/connectors');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.catalog.length, MCP_CATALOG.length);
    assert.equal(listed.body.catalog.find(entry => entry.id === 'github').added, false);
    assert.deepEqual(listed.body.servers.map(server => server.id), ['test']);
    assert.deepEqual(listed.body.servers[0].env, [{ name: 'TEST_MCP_STARTS' }, { name: 'TEST_TOKEN', secret: 'TEST_MCP_TOKEN' }]);

    // Without confirmation nothing is written and the command to show comes back.
    const github = MCP_CATALOG.find(entry => entry.id === 'github');
    const expected = mcpCommandLine(catalogServerConfig(github, root));
    const unconfirmed = await route(ctx, 'POST', '/api/connectors/github', {});
    assert.equal(unconfirmed.status, 409);
    assert.equal(unconfirmed.body.command, expected);
    assert.equal((await readMcpConfig(root)).servers.github, undefined);
    const wrong = await route(ctx, 'POST', '/api/connectors/github', { confirm: 'npx something-else' });
    assert.equal(wrong.status, 409);

    const added = await route(ctx, 'POST', '/api/connectors/github', { confirm: expected });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(added.body.missingSecrets, ['GITHUB_PERSONAL_ACCESS_TOKEN']);
    assert.deepEqual((await readMcpConfig(root)).servers.github, {
        command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: { secret: 'GITHUB_PERSONAL_ACCESS_TOKEN' } }
    });
    assert.equal((await route(ctx, 'POST', '/api/connectors/github', { confirm: expected })).status, 409);
    assert.equal((await route(ctx, 'GET', '/api/connectors')).body.catalog.find(entry => entry.id === 'github').added, true);

    // A workspace folder placeholder becomes the real folder.
    const filesystem = catalogServerConfig(MCP_CATALOG.find(entry => entry.id === 'filesystem'), root);
    assert.equal(filesystem.args.at(-1), root);

    // A custom server needs the same confirmation.
    const custom = { command: process.execPath, args: [SERVER_SCRIPT] };
    const customLine = (await route(ctx, 'POST', '/api/connectors/local-test', custom)).body.command;
    assert.equal((await route(ctx, 'POST', '/api/connectors/local-test', { ...custom, confirm: customLine })).status, 201);

    const tools = await route(ctx, 'GET', '/api/connectors/local-test/tools');
    assert.equal(tools.status, 200, JSON.stringify(tools.body));
    assert.deepEqual(tools.body.tools.map(tool => tool.name), ['echo', 'sum', 'env', 'fail']);
    assert.equal((await route(ctx, 'GET', '/api/connectors/missing/tools')).status, 404);
    assert.equal((await route(ctx, 'POST', '/api/connectors/bad%20id', {})).status, 400);
    assert.equal((await route(ctx, 'GET', '/api/other')).handled, false);
});
