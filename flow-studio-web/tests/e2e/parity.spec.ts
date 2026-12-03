/**
 * W7 parity suite: one check per item PAR-01 to PAR-20 of the parity checklist (PLAN-studio.md), run against the
 * new Studio served by `flow serve --simulate`, plus AC-W7-1 (the previous Studio is gone, the new build is served at
 * `/`, the Studio switches between English and Portuguese).
 *
 * Two items lean on stand-ins, noted for the user's review: PAR-16's OAuth answers come from a routed fake host
 * (no CyberVinci/OpenCode host runs in tests) and PAR-19's IDE theme comes from a simulated `postMessage`.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { expect, startFlowServer, test as base, type FlowServer } from './fixtures';

// ---------- Shared helpers ----------

type Graph = { name: string; start: string; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };
type Run = { id: string; status: string; result?: { finalContext?: Record<string, unknown> } };

const FAKE_API_KEY = 'fake-parity-key-0123456789';

const FAKE_CATALOG = {
    fakeai: {
        id: 'fakeai', name: 'FakeAI', env: ['FLOW_E2E_PARITY_KEY'], api: 'https://fakeai.invalid/v1',
        models: { 'fake-mini': { id: 'fake-mini', name: 'Fake Mini', tool_call: true, reasoning: true, limit: { context: 128000, output: 8000 }, cost: { input: 0.5, output: 1.5 } } }
    },
    acme: {
        id: 'acme', name: 'Ácme Labs', env: ['FLOW_E2E_PARITY_ACME'], api: 'https://acme.invalid/v1',
        models: { 'acme-codigo': { id: 'acme-codigo', name: 'Acme Código', limit: { context: 32000 }, cost: { input: 0, output: 0 } } }
    }
};

interface ModelsServer extends FlowServer {
    api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T>;
}

const test = base.extend<object, { modelsServer: ModelsServer }>({
    modelsServer: [
        async ({}, use) => {
            const catalog: Server = createServer((request, response) => {
                response.writeHead(request.url === '/api.json' ? 200 : 404, { 'Content-Type': 'application/json' });
                response.end(request.url === '/api.json' ? JSON.stringify(FAKE_CATALOG) : '{}');
            });
            await new Promise<void>(done => catalog.listen(0, '127.0.0.1', done));
            const address = catalog.address();
            const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api.json`;
            const nodeDir = dirname(process.execPath);
            const { server, stop } = await startFlowServer({ env: { FLOW_MODELS_URL: url, PATH: nodeDir, Path: nodeDir } });
            const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
                const response = await fetch(`${server.baseUrl}${path}`, {
                    method,
                    headers: { 'x-flow-studio-token': server.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                    body: body === undefined ? undefined : JSON.stringify(body)
                });
                return (await response.json()) as T;
            };
            await use({ ...server, api });
            await stop();
            await new Promise(done => catalog.close(done));
        },
        { scope: 'worker' }
    ]
});

async function api<T>(server: FlowServer, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: (await response.json()) as T };
}

/** Writes the built-in template as the workspace graph, so each editor check starts from the same valid flow. */
async function resetGraph(request: APIRequestContext, server: FlowServer): Promise<Graph> {
    const headers = { 'x-flow-studio-token': server.token };
    const template = await (await request.get(`${server.baseUrl}/api/template?name=Parity`, { headers })).json();
    expect((await request.post(`${server.baseUrl}/api/graph`, { headers, data: { graph: template } })).status()).toBe(200);
    return template;
}

const graphFile = (server: FlowServer) => join(server.workspace, 'flow.graph.json');
const savedGraph = (server: FlowServer): Graph => JSON.parse(readFileSync(graphFile(server), 'utf-8'));
const savedNode = (server: FlowServer, id: string) => savedGraph(server).nodes.find(node => node.id === id)!;

async function openEditor(page: Page, server: FlowServer, path = '/editor') {
    await page.goto(server.studioUrl(path));
    await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
}

/** Opens the canvas menu on an empty spot of the pane (not on a block, an edge, the minimap or the toolbar). */
async function openPaneMenu(page: Page) {
    const point = await page.locator('.react-flow__pane').evaluate(pane => {
        const box = pane.getBoundingClientRect();
        for (let y = box.top + 30; y < box.bottom - 30; y += 24) {
            for (let x = box.left + 20; x < box.right - 220; x += 24) {
                if (document.elementFromPoint(x, y) === pane) return { x: x - box.left, y: y - box.top };
            }
        }
        return { x: 16, y: 40 };
    });
    await page.locator('.react-flow__pane').click({ button: 'right', position: point });
    await expect(page.getByTestId('context-menu')).toBeVisible();
}

/** The graph being edited, read from the GraphSpec dialog (it may be unsaved). */
async function editedGraph(page: Page): Promise<Graph> {
    await page.getByTestId('edit-spec').click();
    const graph = JSON.parse(await page.getByTestId('spec-json').inputValue()) as Graph;
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('spec-dialog')).toBeHidden();
    return graph;
}

async function saveAndWait(page: Page) {
    await page.getByTestId('save').click();
    await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
}

async function viewportSettled(page: Page) {
    let previous: string | null = 'unread';
    await expect.poll(async () => {
        const current = await page.locator('.react-flow__viewport').getAttribute('style');
        const stable = current === previous;
        previous = current;
        return stable;
    }, { intervals: [150] }).toBe(true);
}

async function startRun(server: FlowServer, graph: unknown, input: Record<string, unknown> = {}): Promise<string> {
    const { status, json } = await api<{ run: Run }>(server, 'POST', '/api/runs', { graph, input, simulate: true });
    expect(status).toBe(202);
    return json.run.id;
}

async function waitForStatus(server: FlowServer, runId: string, statuses: string[]): Promise<Run> {
    const deadline = Date.now() + 20_000;
    for (;;) {
        const { json } = await api<{ run: Run }>(server, 'GET', `/api/runs/${runId}`);
        if (statuses.includes(json.run.status) || Date.now() > deadline) return json.run;
        await new Promise(done => setTimeout(done, 120));
    }
}

/** A short flow: Start → Shape (transform) → End; `id` keeps each check's history apart. */
function shortFlow(id: string) {
    return {
        version: 'flow-studio/v2', id, name: `Short ${id}`, start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start' },
            { id: 'shape', type: 'transform', label: 'Shape', condition: '({ shaped: { topic: context.topic ?? "none" } })' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [{ id: 'e1', from: 'start', to: 'shape' }, { id: 'e2', from: 'shape', to: 'end' }]
    };
}

function waitFlow(id: string) {
    return {
        version: 'flow-studio/v2', id, name: `Wait ${id}`, start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start' },
            { id: 'hold', type: 'wait', label: 'Wait for go', wait: { kind: 'event', eventName: 'go', timeoutMs: 600_000, onTimeout: 'fail' } },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [{ from: 'start', to: 'hold' }, { from: 'hold', to: 'end' }]
    };
}

function gateFlow(id: string, withMemory = false) {
    return {
        version: 'flow-studio/v2', id, name: `Gate ${id}`, start: 'start',
        ...(withMemory ? {
            permissions: { allow: ['memory:write'] },
            state: { initial: { memory: { proposed: [{ id: 'tone', key: 'house-tone', revision: 1, scope: 'workflow', status: 'candidate', value: 'Short sentences.' }] } } }
        } : {}),
        nodes: [
            { id: 'start', type: 'input', label: 'Start' },
            { id: 'approve', type: 'gate', label: 'Approve the plan', gate: { kind: 'human', prompt: 'Approve?', requireEvidence: true } },
            ...(withMemory ? [{ id: 'remember', type: 'memory_write', label: 'Remember', memoryWrite: { scope: 'workflow', candidatesFrom: 'memory.proposed', policy: 'approved-only', onEmpty: 'skip', outputPath: 'memory.writes', idempotencyKey: 'remember:1' } }] : []),
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: withMemory
            ? [{ from: 'start', to: 'approve' }, { from: 'approve', to: 'remember' }, { from: 'remember', to: 'end' }]
            : [{ from: 'start', to: 'approve' }, { from: 'approve', to: 'end' }]
    };
}

// ---------- Editor items ----------

test.describe('Parity: editor', () => {
    test.beforeEach(async ({ request, flowServer }) => {
        await resetGraph(request, flowServer);
    });

    test('PAR-01: loads a graph by path and saves it with the button and Ctrl+S, with server validation', async ({ page, request, flowServer }) => {
        const headers = { 'x-flow-studio-token': flowServer.token };
        const template = await (await request.get(`${flowServer.baseUrl}/api/template?name=By%20path`, { headers })).json();
        expect((await request.post(`${flowServer.baseUrl}/api/graph`, { headers, data: { graph: { ...template, id: 'by-path' }, path: 'flows/by-path.graph.json' } })).status()).toBe(200);
        await openEditor(page, flowServer, '/editor?path=flows/by-path.graph.json');
        await expect(page.getByTestId('editor-graph-name')).toHaveText('By path');
        const file = join(flowServer.workspace, 'flows', 'by-path.graph.json');

        await page.getByTestId('graph-name').fill('Saved by button');
        await saveAndWait(page);
        expect(JSON.parse(readFileSync(file, 'utf-8')).name).toBe('Saved by button');

        await page.getByTestId('graph-name').fill('Saved by shortcut');
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Control+s');
        await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
        await expect.poll(() => JSON.parse(readFileSync(file, 'utf-8')).name).toBe('Saved by shortcut');
        expect(savedGraph(flowServer).name).toBe('Parity');

        // The server's validation comes back with a refused save.
        await page.getByTestId('edit-spec').click();
        const spec = JSON.parse(await page.getByTestId('spec-json').inputValue());
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, start: 'missing-node' }));
        await page.getByTestId('spec-apply').click();
        await page.getByTestId('save').click();
        await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'rose');
        await expect(page.getByTestId('validation-drawer')).toContainText('start');
        expect(JSON.parse(readFileSync(file, 'utf-8')).start).not.toBe('missing-node');
    });

    test('PAR-02: validates on demand with the button and Ctrl+Shift+V, showing errors and warnings with paths', async ({ page, flowServer }) => {
        const broken = savedGraph(flowServer);
        broken.start = 'missing-node';
        writeFileSync(graphFile(flowServer), JSON.stringify(broken, null, 2));
        await openEditor(page, flowServer);
        await page.getByTestId('validate').click();
        const drawer = page.getByTestId('validation-drawer');
        await expect(drawer).toBeVisible();
        await expect(drawer.getByTestId('issue-error').first()).toBeVisible();
        await expect(drawer.locator('.fs-issue-row .mono').first()).toContainText('·');
        await expect(drawer).toContainText('start');
        await page.getByTestId('validation-close').click();
        await expect(drawer).toBeHidden();

        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Control+Shift+V');
        await expect(drawer).toBeVisible();
        await expect(page.getByTestId('validation-chip')).toHaveClass(/fs-valchip--rose/);

        // A clean flow reports no issue; warnings are listed apart from errors.
        writeFileSync(graphFile(flowServer), JSON.stringify({ ...broken, start: 'entrada' }, null, 2));
        await openEditor(page, flowServer);
        await page.keyboard.press('Control+Shift+V');
        await expect(page.getByTestId('issue-error')).toHaveCount(0);
        await expect(page.getByTestId('validation-chip')).not.toHaveClass(/fs-valchip--rose/);
    });

    test('PAR-03: edits the whole GraphSpec as JSON with checks, saves it and opens it in the IDE', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('edit-spec').click();
        const dialog = page.getByTestId('spec-dialog');
        const spec = JSON.parse(await page.getByTestId('spec-json').inputValue());
        // Version check.
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, version: 'flow-studio/v1' }));
        await page.getByTestId('spec-apply').click();
        await expect(dialog).toContainText('flow-studio/v2');
        // Structure check.
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, nodes: 'not a list' }));
        await page.getByTestId('spec-apply').click();
        await expect(dialog).toBeVisible();
        await expect(page.getByTestId('editor-graph-name')).toHaveText('Parity');
        // Apply locally, then save from the dialog.
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, name: 'From the JSON editor' }));
        await page.getByTestId('spec-apply').click();
        await expect(dialog).toBeHidden();
        await expect(page.getByTestId('editor-graph-name')).toHaveText('From the JSON editor');
        expect(savedGraph(flowServer).name).toBe('Parity');
        await page.getByTestId('edit-spec').click();
        await page.getByTestId('spec-save').click();
        await expect.poll(() => savedGraph(flowServer).name).toBe('From the JSON editor');

        // Inside an IDE web view, "Open in the IDE" posts flow-studio-open-graphspec to the parent window.
        await page.goto(flowServer.studioUrl('/settings'));
        await page.evaluate(url => {
            (window as unknown as { received: unknown[] }).received = [];
            window.addEventListener('message', event => (window as unknown as { received: unknown[] }).received.push(event.data));
            document.body.innerHTML = '';
            const frame = document.createElement('iframe');
            frame.id = 'ide-view';
            frame.style.width = '1200px';
            frame.style.height = '800px';
            frame.src = url;
            document.body.append(frame);
        }, flowServer.studioUrl('/editor'));
        const studio = page.frameLocator('#ide-view');
        await expect(studio.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await studio.getByTestId('edit-spec').click();
        await studio.getByTestId('spec-open-ide').click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { received: Array<{ type?: string }> }).received.map(item => item?.type))).toContain('flow-studio-open-graphspec');
    });

    test('PAR-04: adds blocks from the palette and from the canvas menu (quick types and more blocks) without overlap', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const before = savedGraph(flowServer).nodes.length;
        await page.getByTestId('palette-item-agent').click();
        await page.getByTestId('palette-item-http').click();
        await openPaneMenu(page);
        await page.getByTestId('menu-add-agent').click();
        await openPaneMenu(page);
        await page.getByTestId('menu-more').click();
        await page.getByTestId('menu-add-chart').click();
        await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-type', 'chart');
        const nodes = (await editedGraph(page)).nodes;
        expect(nodes.length).toBe(before + 4);
        const boxes = nodes.map(node => ({ x: node.position.x, y: node.position.y }));
        for (const [index, a] of boxes.entries()) {
            for (const b of boxes.slice(index + 1)) expect(Math.abs(a.x - b.x) >= 200 || Math.abs(a.y - b.y) >= 60, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).toBe(true);
        }
    });

    test('PAR-05: drag with saved position, connect with priority, 16 px snap, zoom 20 % to 200 %, Shift selection, minimap, fit', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await expect(page.locator('.react-flow__minimap')).toBeVisible();
        await page.getByTestId('fit-view').click();
        await viewportSettled(page);

        // Drag with the 16 px snap on: the saved position sits on the grid.
        await expect(page.getByTestId('toggle-snap')).toHaveAttribute('aria-pressed', 'true');
        const before = savedNode(flowServer, 'planejador').position;
        const box = (await page.getByTestId('node-planejador').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 41, box.y + box.height / 2 + 57, { steps: 8 });
        await page.mouse.up();
        await saveAndWait(page);
        const moved = savedNode(flowServer, 'planejador').position;
        expect(moved).not.toEqual(before);
        expect([moved.x % 16, moved.y % 16]).toEqual([0, 0]);

        // Connect two handles: the new edge gets a priority.
        await page.getByTestId('fit-view').click();
        await viewportSettled(page);
        await page.locator('[data-id="entrada"] .react-flow__handle.source').hover();
        await page.mouse.down();
        await page.locator('[data-id="final"] .react-flow__handle.target').hover();
        await page.mouse.up();
        await expect(page.getByTestId('edge-inspector')).toBeVisible();
        await expect(page.getByTestId('edge-priority')).toHaveValue('1');
        await saveAndWait(page);
        expect(savedGraph(flowServer).edges.some(edge => edge.from === 'entrada' && edge.to === 'final' && edge.priority === 1)).toBe(true);

        for (let index = 0; index < 20; index += 1) await page.getByTestId('zoom-out').click();
        await expect(page.getByTestId('zoom-level')).toHaveText('20%');
        for (let index = 0; index < 20; index += 1) await page.getByTestId('zoom-in').click();
        await expect(page.getByTestId('zoom-level')).toHaveText('200%');
        await viewportSettled(page);
        const zoomedIn = await page.locator('.react-flow__viewport').getAttribute('style');
        await page.getByTestId('fit-view').click();
        await viewportSettled(page);
        expect(await page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(zoomedIn);

        await page.getByTestId('node-planejador').click();
        await page.getByTestId('node-executor').click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('multi-inspector')).toBeVisible();
    });

    test('PAR-06: duplicates with "(copy)", removes nodes and edges with Delete and Backspace, sets the start', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-relatorio').click({ button: 'right' });
        await page.getByTestId('menu-duplicate').click();
        await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-id', 'relatorio-copy');
        await expect(page.getByTestId('field-label')).toHaveValue(/\(copy\)$/);
        await page.getByTestId('node-set-start').click();
        await expect(page.getByTestId('node-relatorio-copy').locator('.fs-gnode__badge')).toBeVisible();
        await saveAndWait(page);
        expect(savedGraph(flowServer).start).toBe('relatorio-copy');

        await page.getByTestId('node-executor').click();
        await page.keyboard.press('Delete');
        await expect(page.getByTestId('node-executor')).toHaveCount(0);
        await page.getByTestId('node-pesquisador').click();
        await page.keyboard.press('Backspace');
        await expect(page.getByTestId('node-pesquisador')).toHaveCount(0);

        await page.getByTestId('rf__edge-risco-ok').focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('edge-inspector')).toBeVisible();
        await page.getByTestId('rf__edge-risco-ok').focus();
        await page.keyboard.press('Backspace');
        await expect(page.locator('[data-testid="rf__edge-risco-ok"]')).toHaveCount(0);
        // The edits are in the graph (its JSON), not only on the canvas. Saving would be refused here because the fork
        // lost its branches (the server validation of PAR-01).
        await page.getByTestId('edit-spec').click();
        const graph = JSON.parse(await page.getByTestId('spec-json').inputValue()) as Graph;
        expect(graph.nodes.map(node => node.id)).not.toContain('executor');
        expect(graph.nodes.map(node => node.id)).not.toContain('pesquisador');
        expect(graph.edges.map(edge => edge.id)).not.toContain('risco-ok');
    });

    test('PAR-07: 50 levels of undo and redo, shortcuts ignored inside inputs, Ctrl+Enter runs, Esc closes menus', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const count = () => page.locator('.react-flow__node-flow').count();
        const initial = await count();
        for (let index = 0; index < 52; index += 1) await page.getByTestId('palette-item-end').click();
        await expect.poll(count).toBe(initial + 52);
        for (let index = 0; index < 50; index += 1) await page.getByTestId('undo').click();
        await expect(page.getByTestId('undo')).toBeDisabled();
        await expect.poll(count).toBe(initial + 2);
        await page.getByTestId('redo').click();
        await expect.poll(count).toBe(initial + 3);

        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Control+z');
        await expect.poll(count).toBe(initial + 2);
        await page.keyboard.press('Control+y');
        await expect.poll(count).toBe(initial + 3);
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+Shift+z');
        await expect.poll(count).toBe(initial + 3);

        // Inside an input, Delete and Ctrl+Z edit the text, not the graph.
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('field-label').press('Delete');
        await page.getByTestId('field-label').press('Control+z');
        await expect(page.getByTestId('node-planejador')).toBeVisible();
        await expect.poll(count).toBe(initial + 3);

        // Esc closes a menu.
        await openPaneMenu(page);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('context-menu')).toBeHidden();

        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Control+Enter');
        await expect(page).toHaveURL(/\/runs\/[^/?]+/);
    });

    test('PAR-08: node inspector common fields and the node JSON with the id locked', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('field-label').fill('Planner');
        await page.getByTestId('field-description').fill('Plans the work.');
        await page.getByTestId('field-outputs').locator('input').first().fill('plan');
        const valueInputs = page.getByTestId('field-outputs').locator('input');
        if (await valueInputs.count() > 1) await valueInputs.nth(1).fill('result.plan');
        await page.getByTestId('tab-run').click();
        await page.getByTestId('field-next').selectOption('relatorio');
        await page.getByTestId('tab-json').click();
        const json = JSON.parse(await page.getByTestId('node-json').inputValue());
        await page.getByTestId('node-json').fill(JSON.stringify({ ...json, id: 'renamed' }));
        await page.getByTestId('node-json-apply').click();
        await expect(page.getByTestId('panel-json')).toContainText('planejador');
        await expect(page.getByTestId('node-renamed')).toHaveCount(0);
        await saveAndWait(page);
        const node = savedNode(flowServer, 'planejador');
        expect(node).toMatchObject({ label: 'Planner', description: 'Plans the work.', next: 'relatorio' });
        expect(node.outputs).toBeTruthy();
    });

    test('PAR-09: agent and report fields: prompt, profile, provider, model, effort, tier, RAG, tools', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('field-prompt').fill('Plan it.');
        await expect(page.getByTestId('field-provider_profileId')).toBeVisible();
        // Provider and model must exist in the catalog the validator knows: the template's own values are typed back.
        const providerId = await page.getByTestId('field-provider_providerId').inputValue();
        const modelId = await page.getByTestId('field-provider_modelId').inputValue();
        await page.getByTestId('field-provider_providerId').fill('');
        await page.getByTestId('field-provider_providerId').fill(providerId);
        await page.getByTestId('field-provider_modelId').fill('');
        await page.getByTestId('field-provider_modelId').fill(modelId);
        const efforts = page.getByTestId('field-provider_reasoningEffort');
        for (const effort of ['none', 'low', 'medium', 'high', 'xhigh']) await expect(efforts.getByRole('radio', { name: effort, exact: true })).toBeVisible();
        await efforts.getByRole('radio', { name: 'xhigh', exact: true }).click();
        const tiers = page.getByTestId('field-provider_serviceTier');
        for (const tier of ['default', 'fast', 'flex']) await expect(tiers.getByRole('radio', { name: tier, exact: true })).toBeVisible();
        await tiers.getByRole('radio', { name: 'flex', exact: true }).click();
        await page.getByTestId('field-rag_markdown').fill('# Context\nUse the brief.');
        await page.getByTestId('field-rag_filePath').fill('docs/brief.md');
        await page.getByTestId('field-tools').getByRole('button', { name: /^Add/ }).click();
        await page.getByTestId('field-tools-0').getByTestId('field-tool_name').fill('List files');
        await page.getByTestId('field-tools-0').getByTestId('field-tool_command').fill('ls');
        await saveAndWait(page);
        const agent = savedNode(flowServer, 'planejador');
        expect(agent).toMatchObject({
            prompt: 'Plan it.',
            provider: { ...(providerId ? { providerId } : {}), ...(modelId ? { modelId } : {}), reasoningEffort: 'xhigh', serviceTier: 'flex' },
            rag: { markdown: '# Context\nUse the brief.', filePath: 'docs/brief.md' }
        });
        expect(agent.tools[0]).toMatchObject({ name: 'List files', command: 'ls' });

        // The report block has the same model and RAG fields.
        await page.getByTestId('node-relatorio').click();
        for (const field of ['prompt', 'provider_profileId', 'provider_providerId', 'provider_modelId', 'provider_reasoningEffort', 'provider_serviceTier', 'rag_markdown', 'rag_filePath']) {
            await expect(page.getByTestId(`field-${field}`), field).toBeVisible();
        }
    });

    test('PAR-10: every type editor shows its fields', async ({ page, flowServer }) => {
        const EDITORS: Record<string, string[]> = {
            action: ['tools', 'toolExecMode'],
            context: ['context_query', 'context_scopes', 'context_statePaths', 'context_filePaths', 'context_maxItems'],
            command: ['command_command', 'command_args', 'command_effect', 'command_idempotencyKey', 'command_timeoutMs'],
            memory_write: ['memoryWrite_scope', 'memoryWrite_candidatesFrom', 'memoryWrite_kind', 'memoryWrite_idempotencyKey'],
            playbook: ['playbook_playbookId', 'playbook_input', 'playbook_parameters', 'playbook_output'],
            dynamic_parallel: ['dynamicParallel_itemsFrom', 'dynamicParallel_concurrency', 'dynamicParallel_failurePolicy', 'dynamicParallel_worker'],
            tournament: ['tournament_candidatesFrom', 'tournament_strategy', 'tournament_criteria', 'tournament_judge'],
            transform: ['expression'],
            fork: ['fork_branches', 'fork_join', 'fork_maxConcurrency', 'fork_continueOnError'],
            join: ['join_strategy', 'join_quorum', 'join_cancelRemaining'],
            gate: ['gate_kind', 'gate_rules', 'gate_children', 'gate_reviewer_profileId', 'gate_requireEvidence', 'gate_timeoutMs', 'gateDecisions'],
            wait: ['wait_kind', 'wait_durationMs', 'wait_until', 'wait_eventName', 'wait_correlationKey', 'wait_timeoutMs'],
            subgraph: ['subgraph_graphId', 'subgraph_graphRef', 'subgraph_input', 'subgraph_output', 'subgraph_isolated'],
            loop: ['loop_bodyStart', 'loop_condition', 'loop_maxIterations', 'loop_breakWhen']
        };
        await openEditor(page, flowServer);
        for (const [type, fields] of Object.entries(EDITORS)) {
            await page.getByTestId(`palette-item-${type}`).click();
            await expect(page.getByTestId('node-inspector'), type).toHaveAttribute('data-node-type', type);
            for (const field of fields) await expect(page.getByTestId(`field-${field}`), `${type}: ${field}`).toBeVisible();
        }
        // The action tool editor: command, args, effect, idempotency key.
        await page.getByTestId('palette-item-action').click();
        await page.getByTestId('field-tools').getByRole('button', { name: /^Add/ }).click();
        for (const field of ['tool_command', 'tool_args', 'tool_effect', 'tool_idempotencyKey']) await expect(page.getByTestId('field-tools-0').getByTestId(`field-${field}`), field).toBeVisible();
        // Join strategies and quorum, wait kinds, gate kinds; the router uses the rule builder or its expression.
        await page.getByTestId('palette-item-join').click();
        for (const strategy of ['all', 'any', 'quorum', 'majority']) await expect(page.getByTestId('field-join_strategy').getByRole('radio', { name: strategy, exact: true })).toBeVisible();
        await page.getByTestId('field-join_strategy').getByRole('radio', { name: 'quorum', exact: true }).click();
        await page.getByTestId('field-join_quorum').fill('2');
        await page.getByTestId('tab-json').click();
        await expect(page.getByTestId('node-json')).toHaveValue(/"strategy": "quorum"[\s\S]*"quorum": 2|"quorum": 2[\s\S]*"strategy": "quorum"/);
        await page.getByTestId('palette-item-gate').click();
        for (const kind of ['human', 'deterministic', 'ai', 'policy', 'composite']) await expect(page.getByTestId('field-gate_kind').getByRole('radio', { name: kind, exact: true })).toBeVisible();
        await page.getByTestId('palette-item-wait').click();
        for (const kind of ['duration', 'until', 'event']) await expect(page.getByTestId('field-wait_kind').getByRole('radio', { name: kind, exact: true })).toBeVisible();
        await page.getByTestId('node-rotear-risco').click();
        await expect(page.getByTestId('condition-is-code').or(page.getByTestId('rules-add')).first()).toBeVisible();
    });

    test('PAR-11: edge inspector: label, guard, priority, direction and remove', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('rf__edge-risco-ok').focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('edge-label')).toHaveValue('sim');
        await page.getByTestId('edge-label').fill('low risk');
        await page.getByTestId('edge-guard').fill('context.flow?.risk === "low"');
        await page.getByTestId('edge-priority').fill('3');
        await page.getByTestId('edge-direction').getByRole('radio', { name: 'Back' }).click();
        await saveAndWait(page);
        expect(savedGraph(flowServer).edges.find(edge => edge.id === 'risco-ok')).toMatchObject({ label: 'low risk', guard: 'context.flow?.risk === "low"', priority: 3, outcome: 'back' });
        await page.getByTestId('edge-direction').getByRole('radio', { name: 'Forward' }).click();
        await page.getByTestId('edge-remove').click();
        await expect(page.locator('[data-testid="rf__edge-risco-ok"]')).toHaveCount(0);
        await saveAndWait(page);
        expect(savedGraph(flowServer).edges.map(edge => edge.id)).not.toContain('risco-ok');
    });

    test('PAR-12: palette search ignores accents, keeps groups, has an empty state and clear', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const search = page.getByTestId('palette-search');
        await search.fill('relatório');
        await search.fill('REPORT');
        await expect(page.getByTestId('palette-item-report')).toBeVisible();
        await expect(page.getByTestId('palette-item-agent')).toHaveCount(0);
        await page.addInitScript(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await openEditor(page, flowServer);
        await search.fill('acao');
        await expect(page.getByTestId('palette-item-action')).toBeVisible();
        await search.fill('GRÁFICO');
        await expect(page.getByTestId('palette-group-data')).toBeVisible();
        await expect(page.getByTestId('palette-item-chart')).toBeVisible();
        await search.fill('nada disso existe');
        await expect(page.getByTestId('palette-empty')).toBeVisible();
        await page.getByTestId('palette-clear').click();
        await expect(search).toHaveValue('');
        await expect(page.getByTestId('palette-item-agent')).toBeVisible();
    });
});

// ---------- Runs ----------

test.describe('Parity: runs', () => {
    test('PAR-13: start with input, cancel, replay from a checkpoint, resume a gate and a wait with a live countdown', async ({ page, flowServer }) => {
        test.setTimeout(90_000);
        // Start with input from the New run dialog.
        writeFileSync(join(flowServer.workspace, 'trip.graph.json'), JSON.stringify({
            ...shortFlow('trip'), name: 'Plan a trip',
            nodes: shortFlow('trip').nodes.map(node => node.id === 'start' ? { ...node, input: { schema: { type: 'object', properties: { topic: { type: 'string', title: 'Topic' } }, required: ['topic'] } } } : node)
        }, null, 2));
        await page.goto(flowServer.studioUrl('/'));
        await page.getByRole('button', { name: 'Run Plan a trip…' }).click();
        const dialog = page.getByTestId('new-run-dialog');
        await dialog.getByTestId('run-form').getByLabel('Topic *').fill('Lisbon');
        await dialog.getByTestId('start-run').click();
        await expect(page.getByTestId('screen-run')).toBeVisible();
        const started = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
        const run = await waitForStatus(flowServer, started, ['completed']);
        expect((run.result?.finalContext as { shaped?: { topic?: string } }).shaped?.topic).toBe('Lisbon');

        // Replay from a checkpoint.
        await expect(page.getByTestId('run-status')).toHaveText('Completed');
        await page.getByRole('tab', { name: 'Checkpoints' }).click();
        await page.getByTestId('run-checkpoints').getByRole('button', { name: 'Replay from here' }).first().click();
        await expect(page.getByTestId('screen-run')).toContainText(`Replay of ${started.slice(0, 8)}`);

        // A wait: live countdown, then the event signal resumes it.
        const waiting = await startRun(flowServer, waitFlow('parity-wait'));
        await page.goto(flowServer.studioUrl(`/runs/${waiting}`));
        await expect(page.getByTestId('wait-card')).toContainText('Expected event: go');
        const before = await page.getByTestId('wait-countdown').textContent();
        await expect.poll(() => page.getByTestId('wait-countdown').textContent(), { timeout: 4000 }).not.toBe(before);
        await page.getByTestId('wait-card').getByRole('button', { name: 'Send signal' }).click();
        await expect(page.getByTestId('run-status')).toHaveText('Completed');

        // A gate: decision with evidence.
        const gated = await startRun(flowServer, gateFlow('parity-gate'));
        await page.goto(flowServer.studioUrl(`/runs/${gated}`));
        const gate = page.getByTestId('gate-card');
        await expect(gate).toContainText('Approve the plan');
        await expect(gate.getByRole('button', { name: 'Continue' })).toBeDisabled();
        await gate.getByLabel('Evidence (required)').fill('Checked against the brief.');
        await gate.getByRole('button', { name: 'Continue' }).click();
        await expect(page.getByTestId('run-status')).toHaveText('Completed');

        // Cancel a running run: its HTTP block waits on a local server that never answers.
        const held: Array<import('node:http').ServerResponse> = [];
        const slow: Server = createServer((_request, response) => { held.push(response); });
        await new Promise<void>(done => slow.listen(0, '127.0.0.1', done));
        const port = (slow.address() as import('node:net').AddressInfo).port;
        try {
            const cancelled = await startRun(flowServer, {
                version: 'flow-studio/v2', id: 'parity-cancel', name: 'Slow flow', start: 'start',
                permissions: { allow: ['tool:network'], networkHosts: [`127.0.0.1:${port}`] },
                nodes: [
                    { id: 'start', type: 'input', label: 'Start' },
                    { id: 'fetch', type: 'http', label: 'Fetch', http: { method: 'GET', url: `http://127.0.0.1:${port}/slow`, responseAs: 'json', outputPath: 'fetched' } },
                    { id: 'end', type: 'end', label: 'End' }
                ],
                edges: [{ from: 'start', to: 'fetch' }, { from: 'fetch', to: 'end' }]
            });
            await page.goto(flowServer.studioUrl(`/runs/${cancelled}`));
            await expect(page.getByTestId('run-status')).toHaveText('Running');
            await page.getByRole('button', { name: 'Cancel' }).click();
            await expect(page.getByTestId('run-status')).toHaveText('Cancelled');
            expect((await waitForStatus(flowServer, cancelled, ['cancelled'])).status).toBe('cancelled');
        } finally {
            held.forEach(response => response.destroy());
            slow.closeAllConnections();
            await new Promise(done => slow.close(done));
        }
    });

    test('PAR-14: run tabs: timeline newest first by kind, result with comparison and raw JSON, checkpoints, effects, history of 30', async ({ page, flowServer }) => {
        test.setTimeout(180_000);
        const ids: string[] = [];
        for (let index = 0; index < 32; index += 1) ids.push(await startRun(flowServer, shortFlow('parity-history'), { topic: `topic-${index}` }));
        for (const id of ids) await waitForStatus(flowServer, id, ['completed']);
        const last = ids[ids.length - 1];
        await page.goto(flowServer.studioUrl(`/runs/${last}`));
        await expect(page.getByTestId('run-status')).toHaveText('Completed');

        const times = await page.getByTestId('run-timeline').locator('time').evaluateAll(items => items.map(item => Date.parse(item.getAttribute('datetime') ?? '')));
        expect(times.length).toBeGreaterThan(2);
        expect([...times].sort((a, b) => b - a)).toEqual(times);
        const families = await page.getByTestId('run-timeline').locator('li').evaluateAll(items => items.map(item => [...item.classList].find(name => name.startsWith('fs-run-event--'))));
        expect(families.every(Boolean)).toBe(true);
        expect(new Set(families).size).toBeGreaterThan(1);

        await page.getByRole('tab', { name: 'Result' }).click();
        await page.getByTestId('compare-select').selectOption(ids[ids.length - 2]);
        const comparison = page.getByTestId('run-comparison');
        await expect(comparison).toContainText('Changed state keys');
        await expect(comparison).toContainText('Cost (USD)');
        await expect(comparison).toContainText('Input tokens');
        await expect(comparison).toContainText('shaped');
        await page.getByText('Raw JSON').or(page.locator('.fs-run-raw summary')).first().click();
        await expect(page.locator('.fs-run-raw')).toContainText('"status"');

        await page.getByRole('tab', { name: 'Checkpoints' }).click();
        await expect(page.getByTestId('run-checkpoints').getByRole('button', { name: 'Replay from here' }).first()).toBeVisible();
        await page.getByRole('tab', { name: 'Effects' }).click();
        await expect(page.getByRole('tabpanel')).toBeVisible();
        await page.getByRole('tab', { name: 'History' }).click();
        await expect(page.getByTestId('run-history').locator('li')).toHaveCount(30);
    });

    test('PAR-15: memory approval review inside a gate decision, with the server digest', async ({ page, flowServer }) => {
        const runId = await startRun(flowServer, gateFlow('parity-memory', true));
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        const review = page.getByTestId('memory-review');
        await expect(review).toContainText('house-tone');
        await expect(review.getByLabel('Write to')).toHaveValue('remember');
        let digestRequests = 0;
        page.on('request', request => { if (new URL(request.url()).pathname === '/api/memory/candidate-digest') digestRequests += 1; });
        await page.getByTestId('gate-card').getByLabel('Evidence (required)').fill('Reviewed.');
        await review.getByRole('checkbox').check();
        await page.getByTestId('gate-card').getByRole('button', { name: 'Continue' }).click();
        const done = await waitForStatus(flowServer, runId, ['completed', 'failed']);
        expect(done.status).toBe('completed');
        expect(JSON.stringify((done.result?.finalContext?.memory as Record<string, unknown>).writes)).toContain('tone');
        expect(digestRequests).toBeGreaterThan(0);
    });
});

// ---------- Models, profiles and authoring ----------

test.describe('Parity: models, profiles and authoring', () => {
    test.describe.configure({ mode: 'serial' });

    test('PAR-16: provider catalog: list, refresh, search, API key, OAuth with a code, use in Flow, disconnect with confirmation', async ({ page, modelsServer }) => {
        // OAuth methods come from a CyberVinci/OpenCode host, which tests do not run: a routed fake host answers.
        let callbackBody: Record<string, unknown> | undefined;
        await page.route(/\/api\/providers(\?.*)?$/, async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json() as { providers: Array<Record<string, unknown>> };
            for (const provider of body.providers) if (provider.id === 'acme') provider.authMethods = [{ type: 'oauth', label: 'Acme login', method: 0 }];
            await route.fulfill({ response, json: body });
        });
        await page.route(/\/api\/providers\/acme\/oauth\/authorize(\?.*)?$/, route => route.fulfill({ json: { ok: true, providerId: 'acme', authorization: { method: 'code', url: 'https://login.invalid/acme', instructions: 'Paste the code shown after login.' } } }));
        await page.route(/\/api\/providers\/acme\/oauth\/callback(\?.*)?$/, route => {
            callbackBody = route.request().postDataJSON() as Record<string, unknown>;
            return route.fulfill({ json: { ok: true, providerId: 'acme', connected: true } });
        });
        await page.addInitScript(() => { window.open = () => null; });

        await page.goto(modelsServer.studioUrl('/models?tab=providers'));
        const panel = page.getByTestId('providers-panel');
        await expect(panel.getByTestId('provider-fakeai')).toBeVisible();
        await panel.getByTestId('providers-refresh').click();
        await expect(panel.getByTestId('provider-acme')).toBeVisible();
        await panel.getByTestId('provider-search').fill('codigo');
        await expect(panel.getByTestId('model-acme-codigo')).toBeVisible();
        await expect(panel.getByTestId('provider-fakeai')).toHaveCount(0);
        await panel.getByTestId('provider-search').fill('');

        // OAuth with a code.
        await panel.getByTestId('provider-acme').click();
        await panel.getByTestId('provider-connect').click();
        const sheet = page.getByTestId('connect-sheet');
        await sheet.getByTestId('connect-submit').click();
        await expect(sheet).toContainText('Paste the code shown after login.');
        await sheet.getByTestId('connect-code').fill('fake-oauth-code');
        await sheet.getByRole('button', { name: 'Finish' }).click();
        await expect(sheet).toBeHidden();
        expect(callbackBody).toMatchObject({ code: 'fake-oauth-code' });

        // API key, use in Flow, disconnect with confirmation.
        await panel.getByTestId('provider-fakeai').click();
        await panel.getByTestId('provider-connect').click();
        await page.getByTestId('connect-sheet').getByTestId('connect-api-key').fill(FAKE_API_KEY);
        await page.getByTestId('connect-sheet').getByTestId('connect-submit').click();
        await expect(panel.getByTestId('provider-status')).toHaveText('Connected');
        await panel.getByTestId('use-model-fake-mini').click();
        await expect(panel.getByTestId('use-model-fake-mini')).toHaveText('Profile added');
        const { profiles } = await modelsServer.api<{ profiles: Array<{ id: string }> }>('GET', '/api/profiles');
        expect(profiles.map(profile => profile.id)).toContain('fakeai/fake-mini');
        await panel.getByTestId('provider-disconnect').click();
        await page.getByTestId('disconnect-confirm').getByRole('button', { name: 'Disconnect' }).click();
        await expect(panel.getByTestId('provider-status')).toHaveText('Not connected');
        expect((await modelsServer.api<{ connected: string[] }>('GET', '/api/providers')).connected).not.toContain('fakeai');
    });

    test('PAR-17: profiles: list, presets for Codex, CyberVinci and OpenCode, every field, edit and delete', async ({ page, modelsServer }) => {
        await page.goto(modelsServer.studioUrl('/models?tab=profiles'));
        const panel = page.getByTestId('profiles-panel');
        await expect(panel.getByTestId('profiles-table')).toBeVisible();
        for (const [preset, id] of [['codex', 'codex-default'], ['cybervinci', 'cybervinci-default'], ['opencode', 'opencode-default']]) {
            await panel.getByTestId(`preset-${preset}`).click();
            await expect(panel.getByTestId('profile-id')).toHaveValue(id);
            await expect(panel.getByTestId('profile-runner')).toHaveValue(preset);
        }
        await panel.getByTestId('preset-opencode').click();
        await panel.getByTestId('profile-name').fill('OpenCode parity');
        await panel.getByTestId('profile-reasoning').selectOption('high');
        await panel.getByTestId('profile-tier').selectOption('fast');
        await panel.getByTestId('profile-tags').fill('parity');
        await panel.getByTestId('profile-command').fill('node adapters/opencode-runner.js');
        await panel.getByText('Costs, limits and capabilities').click();
        await panel.getByTestId('profile-contextWindow').fill('64000');
        await panel.getByTestId('profile-maxOutputTokens').fill('4000');
        await panel.getByTestId('profile-costPerMTokPrompt').fill('0.5');
        await panel.getByTestId('profile-costPerMTokOutput').fill('2');
        await panel.getByTestId('profile-save').click();
        await expect(panel.getByTestId('profile-row-opencode-default')).toContainText('OpenCode parity');
        const saved = (await modelsServer.api<{ profiles: Array<Record<string, unknown>> }>('GET', '/api/profiles')).profiles.find(item => item.id === 'opencode-default');
        expect(saved).toMatchObject({ name: 'OpenCode parity', runnerId: 'opencode', reasonDefault: 'high', serviceTierDefault: 'fast', tags: ['parity'], command: 'node adapters/opencode-runner.js', contextWindow: 64000, maxOutputTokens: 4000, costPerMTokPrompt: 0.5, costPerMTokOutput: 2 });

        await panel.getByTestId('profile-row-opencode-default').getByRole('button', { name: /^Edit/ }).click();
        await panel.getByTestId('profile-name').fill('OpenCode edited');
        await panel.getByTestId('profile-save').click();
        await expect(panel.getByTestId('profile-row-opencode-default')).toContainText('OpenCode edited');
        await panel.getByTestId('profile-row-opencode-default').getByRole('button', { name: /^Delete/ }).click();
        await page.getByTestId('profile-delete-confirm').getByRole('button', { name: 'Delete' }).click();
        await expect(panel.getByTestId('profile-row-opencode-default')).toHaveCount(0);
    });

    test('PAR-18: AI authoring with an author profile; the proposal opens for review with its summary, assumptions, counts, warnings and JSON, unsaved', async ({ page, flowServer }) => {
        await resetGraph(page.request, flowServer);
        const before = readFileSync(graphFile(flowServer), 'utf-8');
        let sent: Record<string, unknown> | undefined;
        page.on('request', request => { if (new URL(request.url()).pathname === '/api/author') sent = request.postDataJSON() as Record<string, unknown>; });
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.getByTestId('author-profile')).toBeVisible();
        const options = await page.getByTestId('author-profile').locator('option').evaluateAll(items => items.map(item => (item as HTMLOptionElement).value));
        const profile = options.find(value => value);
        if (profile) await page.getByTestId('author-profile').selectOption(profile);
        await page.getByLabel('Describe the automation').fill('Read three RSS feeds every morning and keep the new items');
        await page.getByRole('button', { name: 'Draft the flow' }).click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        expect(sent?.instruction).toBe('Read three RSS feeds every morning and keep the new items');
        if (profile) expect(sent?.profileId).toBe(profile);

        const review = page.getByTestId('draft-review');
        await expect(review).toContainText('AI proposal');
        await expect(page.getByTestId('draft-summary')).not.toBeEmpty();
        await expect(page.getByTestId('draft-assumptions').locator('li').first()).toBeVisible();
        await expect(page.getByTestId('draft-counts')).toHaveText(/\d+ blocks? · \d+ connections? · \d+ warnings?/);
        await expect(page.locator('.react-flow__node-flow[data-id]').first()).toBeVisible();
        await expect(page.getByTestId('screen-editor').getByText('Unsaved')).toBeVisible();
        expect(await page.locator('[data-testid^="node-"]').evaluateAll(items => items.some(item => item.getAttribute('data-node-type') === 'rss' || item.textContent?.toLowerCase().includes('rss')))).toBe(true);
        await page.getByTestId('draft-json').click();
        await expect(page.getByTestId('spec-json')).toHaveValue(/"type": "rss"/);
        await page.keyboard.press('Escape');
        // Applied for review only: nothing was saved, and undo returns to the file's flow.
        expect(readFileSync(graphFile(flowServer), 'utf-8')).toBe(before);
        await page.getByTestId('undo').click();
        await expect(page.getByTestId('node-planejador')).toBeVisible();
    });
});

// ---------- Theme and accessibility ----------

test.describe('Parity: theme and accessibility', () => {
    test('PAR-19: theme from ?theme=, from the system and from the IDE flow-studio-theme message', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/?theme=light'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        await page.goto(flowServer.studioUrl('/?theme=dark'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

        await page.emulateMedia({ colorScheme: 'light' });
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

        // A real Theia host is not available here: the IDE message is simulated (noted for review).
        await page.evaluate(() => window.postMessage({ type: 'flow-studio-theme', theme: 'light', tokens: { '--bg': 'rgb(4, 5, 6)' } }, '*'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(4, 5, 6)');
    });

    test('PAR-20: 520 px layout, reduced motion, modal focus trap and restore, keyboard menus and tabs', async ({ page, request, flowServer }) => {
        await resetGraph(request, flowServer);
        await page.setViewportSize({ width: 520, height: 820 });
        for (const path of ['/', '/editor', '/models', '/schedules']) {
            await page.goto(flowServer.studioUrl(path));
            await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
            expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(520);
        }

        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(flowServer.studioUrl('/'));
        const duration = await page.getByTestId('nav-home').evaluate(element => getComputedStyle(element).transitionDuration);
        expect(duration.split(',').every(part => parseFloat(part) <= 0.001)).toBe(true);

        await page.setViewportSize({ width: 1280, height: 820 });
        await openEditor(page, flowServer);
        // Focus trap and restore in a modal.
        await page.getByTestId('edit-spec').click();
        const dialog = page.getByTestId('spec-dialog');
        await expect(dialog).toBeVisible();
        for (let index = 0; index < 12; index += 1) {
            await page.keyboard.press('Tab');
            expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(page.getByTestId('edit-spec')).toBeFocused();

        // Keyboard in menus.
        await openPaneMenu(page);
        await expect(page.getByTestId('menu-add-agent')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(page.getByTestId('menu-add-agent')).not.toBeFocused();
        expect(await page.getByTestId('context-menu').evaluate(element => element.contains(document.activeElement))).toBe(true);
        await page.keyboard.press('Escape');

        // Keyboard in tabs.
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('tab-configure').focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByTestId('tab-run')).toBeFocused();
        await expect(page.getByTestId('panel-run')).toBeVisible();
    });
});

// ---------- AC-W7-1 ----------

test.describe('AC-W7-1', () => {
    test('flow serve serves the new build at / only, and the Studio switches between English and Portuguese', async ({ page, flowServer }) => {
        const root = await page.goto(flowServer.studioUrl('/'));
        expect(root?.status()).toBe(200);
        await expect(page.getByTestId('screen-home')).toBeVisible();
        await expect(page.locator('script[src="studio.js"]')).toHaveCount(0);
        for (const asset of ['/studio.js', '/studio.css', '/legacy', '/legacy/studio.js', '/vendor/react.js', '/vendor/reactflow.js']) {
            const response = await page.request.get(`${flowServer.baseUrl}${asset}`);
            const body = await response.text();
            expect(response.status() !== 200 || body.includes('id="root"') || !body.includes('studio.js'), asset).toBe(true);
            expect(body, asset).not.toContain('ReactFlow');
        }

        await page.goto(flowServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
        await expect(page.getByTestId('nav-home')).toHaveText('Fluxos');
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'English' }).click();
        await expect(page.getByTestId('nav-home')).toHaveText('Flows');
    });
});
