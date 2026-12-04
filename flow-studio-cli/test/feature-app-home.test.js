'use strict';

// The Pack assistant and the app home screen (slice G6): `POST /api/pack/home-screen` with the replay model of
// test/fixtures/generator/home/ builds a home screen from a first message and changes it from a follow-up; a recipe
// with another data source is refused; `GET /api/app` reads a workspace with a home file and a completed run.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setLocale } = require('../../flow-studio-shared/lib');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');

setLocale('en');

const REPLAY_DIR = path.join(__dirname, 'fixtures', 'generator', 'home');
const MODEL = { providerId: 'openrouter', modelId: 'openrouter/fake-model' };

function homeGraph() {
    return {
        format: 'flow', id: 'home-app', name: 'Home app', start: 'start', edges: [],
        permissions: { allow: ['runner:invoke'] },
        budget: { maxSteps: 20, maxDurationMs: 60_000 },
        nodes: [
            {
                id: 'start', type: 'input', label: 'Start', next: 'draft', position: { x: 0, y: 0 },
                input: { schema: { type: 'object', properties: { topic: { type: 'string', title: 'Topic', default: 'news' }, limit: { type: 'integer', title: 'Limit', default: 5 } } } }
            },
            { id: 'draft', type: 'agent', label: 'Draft', prompt: 'Write notes on {{topic}}', runner: { providerId: 'openai' }, outputs: { items: 'The notes, one object per note' }, next: 'end', position: { x: 0, y: 200 } },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
        ]
    };
}

test('the Pack assistant builds a home screen and changes it; GET /api/app reads the last completed run', { timeout: 120_000 }, async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-app-home-'));
    const graphPath = path.join(workspace, 'flow.graph.json');
    const graph = homeGraph();
    await fs.writeFile(graphPath, JSON.stringify(graph, null, 2), 'utf8');
    const server = await startCliServer({ workspace, graphPath, env: { FLOW_LOCALE: 'en', FLOW_TEST_HOOKS: '1', FLOW_GENERATOR_REPLAY_DIR: REPLAY_DIR }, extraArgs: ['--simulate'] });
    t.after(async () => {
        await stopCliServer(server);
        await fs.rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    // Nothing packed yet: the app answers its name and no home.
    const empty = await cliRequest(server, '/api/app');
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body, { ok: true, name: 'Home app', panels: [] });

    const first = await cliRequest(server, '/api/pack/home-screen', { method: 'POST', body: { graph: 'flow.graph.json', message: 'Ask the topic and the limit, run, and list the last notes', model: MODEL } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const recipe = first.body.recipe;
    assert.equal(recipe.kind, 'dashboard');
    assert.equal(recipe.catalog, 'jgenui-base@0.1.0');
    assert.equal(recipe.actions, undefined, 'a dashboard has no actions: the app draws the Run button');
    const bound = recipe.surface.components.filter(component => component.value && component.value['@path']).map(component => component.value['@path']);
    assert.deepEqual(bound.sort(), ['/params/limit', '/params/topic']);
    assert.deepEqual(recipe.params, { topic: { type: 'text', default: 'news' }, limit: { type: 'number', default: 5 } });
    assert.ok(recipe.surface.components.some(component => component.component === 'DataTable' && component.data === 'items'));
    assert.deepEqual(recipe.data.items, { source: 'flow-last-run', query: { language: 'state-path', text: 'items' } });

    const followUp = await cliRequest(server, '/api/pack/home-screen', { method: 'POST', body: { graph, message: 'Only the titles, five at most', recipe, model: MODEL } });
    assert.equal(followUp.status, 200, JSON.stringify(followUp.body));
    assert.equal(followUp.body.recipe.title, 'Field notes today');
    assert.notDeepEqual(followUp.body.recipe, recipe);
    assert.deepEqual(followUp.body.recipe.surface.components.find(component => component.id === 'latest').columns, ['title']);

    const noModel = await cliRequest(server, '/api/pack/home-screen', { method: 'POST', body: { graph, message: 'Anything' } });
    assert.equal(noModel.status, 422);
    assert.match(noModel.body.message, /model profile/);

    // A home screen whose data entry names another source is refused, as are a parameter that is not an Entry field,
    // an input bound outside the parameters and an action.
    const { homeScreenProblems, flowStructure } = require('../lib/features/pack/home-screen');
    const foreign = { ...recipe, data: { items: { source: 'warehouse', query: { language: 'sql', text: 'select 1' } } } };
    const problems = homeScreenProblems(foreign, graph);
    assert.ok(problems.some(problem => problem.path === '/data/items/source' && /flow-last-run/.test(problem.message)), JSON.stringify(problems));
    const stray = JSON.parse(JSON.stringify(recipe));
    stray.surface.components.find(component => component.id === 'topic').value = { '@path': '/params/subject' };
    stray.params.subject = { type: 'text', default: '' };
    const strayProblems = homeScreenProblems(stray, graph);
    assert.deepEqual(strayProblems.map(problem => problem.path), ['/params/subject', '/surface/components/2'], JSON.stringify(strayProblems));
    assert.ok(strayProblems.every(problem => /Entry fields[a-z ]*: topic, limit/.test(problem.message)));
    const local = JSON.parse(JSON.stringify(recipe));
    local.surface.components.find(component => component.id === 'topic').value = { '@path': '/topic' };
    local.surface.dataModel = { topic: '' };
    assert.deepEqual(homeScreenProblems(local, graph).map(problem => problem.path), ['/surface/components/2']);
    assert.deepEqual(homeScreenProblems({ ...recipe, actions: [{ id: 'run', label: 'Run' }] }, graph).map(problem => problem.path), ['/actions']);
    assert.deepEqual(homeScreenProblems(recipe, graph), []);
    const structure = flowStructure(graph);
    assert.deepEqual(structure.sources.map(source => source.id), ['flow-last-run']);
    assert.deepEqual(structure.sources[0].entities.map(entity => entity.name), ['input', 'items']);
    assert.deepEqual(structure.sources[0].entities[0].fields.map(field => field.name), ['topic', 'limit']);

    // A completed run, its state carrying the rows the home screen lists, and the home file `flow pack` writes.
    const started = await cliRequest(server, '/api/runs', { method: 'POST', body: { graph, input: { topic: 'birds' } } });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run.id;
    const deadline = Date.now() + 20_000;
    for (;;) {
        const { body } = await cliRequest(server, `/api/runs/${runId}`);
        assert.notEqual(body.run.status, 'failed', body.run.error);
        if (body.run.status === 'completed') break;
        if (Date.now() > deadline) throw new Error(`run ${runId} did not complete`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    const runFile = path.join(workspace, '.flow-studio', 'runs', `${runId}.json`);
    const record = JSON.parse(await fs.readFile(runFile, 'utf8'));
    record.result.finalContext.items = [{ title: 'Heron', seen: 2 }, { title: 'Kestrel', seen: 1 }];
    await fs.writeFile(runFile, JSON.stringify(record), 'utf8');
    await fs.mkdir(path.join(workspace, '.flow-studio', 'app'), { recursive: true });
    await fs.writeFile(path.join(workspace, '.flow-studio', 'app', 'home.json'), JSON.stringify({ recipe: followUp.body.recipe }), 'utf8');

    const app = await cliRequest(server, '/api/app');
    assert.equal(app.status, 200, JSON.stringify(app.body));
    assert.equal(app.body.name, 'Home app');
    assert.equal(app.body.home.title, 'Field notes today');
    assert.equal(app.body.lastRun.id, runId);
    assert.deepEqual(app.body.run.data.items.rows, [{ title: 'Heron', seen: 2 }, { title: 'Kestrel', seen: 1 }]);
    assert.deepEqual(app.body.panels, []);
});
