'use strict';

// The `tools` feature: `flow tools list` and `GET /api/agent-tools` list what an agent step may call (ADR-0017).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { blockToolForms, screenToolSpecs, setLocale } = require('../../flow-studio-shared/lib');
require('../lib/features/index');
const { toolsFeature } = require('../lib/features/tools/index');

setLocale('en');

const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const SERVER_SCRIPT = path.join(__dirname, 'helpers', 'test-mcp-server.js');

async function workspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-tools-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, '.flow-studio'), { recursive: true });
    await fs.writeFile(path.join(root, '.flow-studio', 'mcp.json'), JSON.stringify({
        servers: {
            calc: { command: process.execPath, args: [SERVER_SCRIPT] },
            broken: { command: process.execPath, args: [path.join(root, 'missing-server.js')] }
        }
    }));
    return root;
}

async function flow(args, cwd) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

test('flow tools list --json lists the block tools and the tools of the test MCP server', async t => {
    const root = await workspace(t);
    const result = await flow(['tools', 'list', '--json', '--server', 'calc', '--workspace', root], root);
    assert.equal(result.code, 0, result.stderr);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.ok, true);
    const names = answer.tools.map(tool => tool.name);
    assert.deepEqual(names, ['mcp_calc_echo', 'mcp_calc_sum', 'mcp_calc_env', 'mcp_calc_fail']);
    assert.deepEqual(answer.tools[1], { use: 'mcp:calc/sum', name: 'mcp_calc_sum', description: 'Adds two numbers', source: 'mcp', effect: 'read' });
    assert.deepEqual(answer.servers, [{ id: 'broken' }, { id: 'calc' }]);

    const all = await flow(['tools', 'list', '--json', '--workspace', root], root);
    assert.equal(all.code, 1, 'a server that cannot list its tools fails the command');
    const everything = JSON.parse(all.stdout);
    const blocks = everything.tools.filter(tool => tool.source === 'block');
    assert.deepEqual(blocks.map(tool => [tool.use, tool.name, tool.effect]), [['http', 'http', 'network'], ['store', 'data', 'write'], ['chart', 'chart', 'write'], ['notify', 'notify', 'message'], ['documents', 'documents', 'write'], ['extract', 'extract', 'none'], ['generate_document', 'generate_document', 'write'], ['knowledge', 'knowledge', 'read'], ['database', 'database', 'read']]);
    assert.deepEqual(blocks[3].requiredConfig, ['channels']);
    assert.ok(everything.tools.some(tool => tool.use === 'mcp:calc/echo'));
    assert.ok(everything.servers.find(server => server.id === 'broken').error);
});

test('GET /api/agent-tools answers the built-in tools and the server ids, and one server\'s tools on demand', async t => {
    const root = await workspace(t);
    const feature = { workspaceRoot: root, options: {}, secrets: { get: async () => undefined, set: async () => undefined } };
    const ask = async query => {
        let status;
        let payload;
        const handled = await toolsFeature.routes[0]({
            method: 'GET', pathname: '/api/agent-tools', parsed: new URL(`http://127.0.0.1/api/agent-tools${query}`), feature,
            sendJson: (code, body) => { status = code; payload = body; }
        });
        assert.equal(handled, true);
        return { status, payload };
    };
    const built = await ask('');
    assert.equal(built.status, 200);
    assert.deepEqual(built.payload.tools.map(tool => tool.name), [...blockToolForms().map(entry => entry.form.name), ...screenToolSpecs().map(spec => spec.name)]);
    assert.deepEqual(built.payload.servers, [{ id: 'calc' }, { id: 'broken' }]);
    const calc = await ask('?server=calc');
    assert.deepEqual(calc.payload.tools.map(tool => tool.use), ['mcp:calc/echo', 'mcp:calc/sum', 'mcp:calc/env', 'mcp:calc/fail']);
    assert.deepEqual(calc.payload.servers, [{ id: 'broken' }, { id: 'calc' }]);
    const invalid = await ask('?server=../x');
    assert.equal(invalid.status, 400);
});
