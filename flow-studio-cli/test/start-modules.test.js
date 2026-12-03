'use strict';

// Start time: the heavy third-party modules (FLOW_HEAVY_MODULES) are loaded only when a feature first does real
// work, so `flow serve`, `flow --version` and `flow validate` start without them.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

const LIB = path.resolve(__dirname, '../lib');

function endGraph(id) {
    return { format: 'flow', id, name: id, start: 'end', nodes: [{ id: 'end', type: 'end', label: 'End' }], edges: [], budget: { maxSteps: 5, maxDurationMs: 10_000 } };
}

async function workspaceWithGraph() {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-start-modules-'));
    const graphPath = path.join(workspace, 'flow-studio.graph.json');
    await fs.writeFile(graphPath, JSON.stringify(endGraph('start-modules')), 'utf8');
    return { workspace, graphPath };
}

/** Runs `body` (an async function source) in a fresh Node process and answers the heavy modules loaded after it. */
function loadedAfter(body, cwd) {
    const script = [
        `const { loadedHeavyModules } = require(${JSON.stringify(path.join(LIB, 'heavy-modules.js'))});`,
        `(${body})().then(() => { process.stdout.write('\\nLOADED ' + JSON.stringify(loadedHeavyModules()) + '\\n'); },`,
        '  error => { console.error(error); process.exitCode = 1; });'
    ].join('\n');
    const output = execFileSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, windowsHide: true });
    const line = output.split(/\r?\n/).find(text => text.startsWith('LOADED '));
    assert.ok(line, `no LOADED line in: ${output}`);
    return JSON.parse(line.slice('LOADED '.length));
}

function cliCall(args) {
    return `() => require(${JSON.stringify(path.join(LIB, 'cli.js'))}).createFlowStudioCli(${JSON.stringify(args)})`;
}

test('flow serve answers health without loading any heavy module', async () => {
    const { workspace, graphPath } = await workspaceWithGraph();
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_TEST_HOOKS: '1' } });
    try {
        const health = await cliRequest(server, '/api/health');
        assert.equal(health.status, 200);
        assert.deepEqual(health.body.loadedModules, []);
    } finally {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true });
    }
});

test('flow --version and flow validate load no heavy module', async () => {
    const { workspace, graphPath } = await workspaceWithGraph();
    try {
        assert.deepEqual(loadedAfter(cliCall(['--version']), workspace), []);
        assert.deepEqual(loadedAfter(cliCall(['validate', graphPath]), workspace), []);
    } finally {
        await fs.rm(workspace, { recursive: true, force: true });
    }
});

test('the detector lists a heavy module once a feature uses it', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-start-modules-'));
    try {
        const render = `async () => {
            const { FlowStudioEChartsChartService } = require(${JSON.stringify(path.join(LIB, 'features/chart/index.js'))});
            const service = new FlowStudioEChartsChartService({ workspaceRoot: ${JSON.stringify(workspace)} });
            await service.render({ kind: 'bar', data: 'x', formats: ['svg'], width: 400, height: 300, outputPath: 'o' }, [{ group: 'a', value: 1 }], 'run-start');
        }`;
        const loaded = loadedAfter(render, workspace);
        assert.ok(loaded.includes('echarts'), `echarts missing from ${JSON.stringify(loaded)}`);
    } finally {
        await fs.rm(workspace, { recursive: true, force: true });
    }
});
