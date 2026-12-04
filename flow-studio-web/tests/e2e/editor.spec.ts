/**
 * The editor (W3): AC-W3-1 (every palette block opens Configure, Run and JSON; an edit reaches the saved GraphSpec;
 * undo and redo restore it), AC-W3-2 (rule builder → condition, view as code, save and validate) and the parity
 * items PAR-01 to PAR-12, PAR-19 and PAR-20 of PLAN-studio.md.
 */
import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type FlowServer } from './fixtures';

/** Palette item id → the node type it adds (`trigger` adds a schedule trigger). */
const PALETTE: Record<string, string> = {
    schedule: 'trigger', input: 'input', end: 'end', agent: 'agent', report: 'report', http: 'http', rss: 'rss', store: 'store', chart: 'chart',
    dialogForm: 'dialog', dialogReview: 'dialog', notify: 'notify', router: 'router', transform: 'transform', gate: 'gate', wait: 'wait', loop: 'loop',
    subgraph: 'subgraph', fork: 'fork', join: 'join', dynamic_parallel: 'dynamic_parallel', tournament: 'tournament', playbook: 'playbook',
    context: 'context', memory_write: 'memory_write', action: 'action', command: 'command', mcp: 'mcp',
    panel: 'panel', documents: 'documents', extract: 'extract', generate_document: 'generate_document', knowledge: 'knowledge', database: 'database'
};

type Graph = { name: string; start: string; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>>; triggers?: unknown[] };

/** Writes the built-in template as the workspace graph, so each test starts from the same valid flow. */
async function resetGraph(request: APIRequestContext, server: FlowServer): Promise<Graph> {
    const headers = { 'x-flow-studio-token': server.token };
    const template = await (await request.get(`${server.baseUrl}/api/template?name=Editor%20test`, { headers })).json();
    const saved = await request.post(`${server.baseUrl}/api/graph`, { headers, data: { graph: template } });
    expect(saved.status()).toBe(200);
    return template;
}

function savedGraph(server: FlowServer): Graph {
    return JSON.parse(readFileSync(join(server.workspace, 'flow.graph.json'), 'utf-8'));
}

async function openEditor(page: Page, server: FlowServer) {
    await page.goto(server.studioUrl('/editor'));
    await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('node-planejador')).toBeVisible();
}

/** Waits until an animated viewport change (fit, center) has finished. */
async function viewportSettled(page: Page) {
    const transform = () => page.locator('.react-flow__viewport').getAttribute('style');
    let previous: string | null = 'unread';
    await expect.poll(async () => {
        const current = await transform();
        const stable = current === previous;
        previous = current;
        return stable;
    }, { intervals: [150] }).toBe(true);
}

async function saveAndWait(page: Page) {
    await page.getByTestId('save').click();
    await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
}

test.describe('Editor', () => {
    test.beforeEach(async ({ request, flowServer }) => {
        await resetGraph(request, flowServer);
    });

    test('AC-W3-1: every palette block opens an inspector with Configure, Run and JSON tabs', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const ids = await page.locator('[data-testid^="palette-item-"]').evaluateAll(items => items.map(item => item.getAttribute('data-testid')!.slice('palette-item-'.length)));
        expect(ids.sort()).toEqual(Object.keys(PALETTE).sort());
        for (const [itemId, type] of Object.entries(PALETTE)) {
            await page.getByTestId(`palette-item-${itemId}`).click();
            if (type === 'trigger') {
                await expect(page.getByTestId('trigger-inspector')).toBeVisible();
                await expect(page.locator('[data-testid^="trigger-schedule-"]').first()).toBeVisible();
                continue;
            }
            const inspector = page.getByTestId('node-inspector');
            await expect(inspector, itemId).toHaveAttribute('data-node-type', type);
            await expect(page.getByTestId('panel-configure')).toBeVisible();
            await expect(page.getByTestId('field-label')).toBeVisible();
            await page.getByTestId('tab-run').click();
            await expect(page.getByTestId('panel-run')).toBeVisible();
            await expect(page.getByTestId('on-error-section')).toBeVisible();
            await expect(page.getByTestId('field-onError_retry_times')).toBeVisible();
            await page.getByTestId('tab-json').click();
            await expect(page.getByTestId('node-json')).toHaveValue(new RegExp(`"type": "${type}"`));
            const nodeId = await page.getByTestId('node-id').innerText();
            await expect(page.getByTestId(`node-${nodeId}`)).toBeVisible();
        }
        // Blocks were placed without overlapping each other.
        const boxes = await page.locator('.react-flow__node-flow').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(box => ({ x: box.x, y: box.y, w: box.width, h: box.height })));
        for (const [index, a] of boxes.entries()) {
            for (const b of boxes.slice(index + 1)) {
                const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
                expect(overlap).toBe(false);
            }
        }
    });

    test('AC-W3-1: an edit reaches the saved GraphSpec; undo and redo restore it (PAR-01, PAR-07)', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-planejador').click();
        const original = await page.getByTestId('field-label').inputValue();
        await page.getByTestId('field-label').fill('Planner edited');
        await page.getByTestId('field-prompt').fill('Plan the work step by step.');
        await expect(page.getByTestId('node-planejador')).toContainText('Planner edited');
        await saveAndWait(page);
        let node = savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!;
        expect(node.label).toBe('Planner edited');
        expect(node.prompt).toBe('Plan the work step by step.');

        await page.getByTestId('undo').click();
        await page.getByTestId('undo').click();
        await expect(page.getByTestId('field-label')).toHaveValue(original);
        await page.keyboard.press('Control+s');
        await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
        await expect.poll(() => savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!.label).toBe(original);

        await page.getByTestId('redo').click();
        await expect(page.getByTestId('field-label')).toHaveValue('Planner edited');
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+y');
        await page.keyboard.press('Control+Shift+z');
        await page.getByTestId('node-planejador').click();
        await expect(page.getByTestId('field-prompt')).toHaveValue('Plan the work step by step.');
        await saveAndWait(page);
        node = savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!;
        expect(node.label).toBe('Planner edited');
    });

    test('AC-W3-2: the rule builder produces a condition, shows it as code, saves and validates', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-rotear-risco').click();
        await expect(page.getByTestId('condition-is-code')).toBeVisible();
        await page.getByTestId('rules-use-builder').click();
        await page.getByTestId('rule-0-path').fill('flow.score');
        await page.getByTestId('rule-0-op').selectOption('gte');
        await page.getByTestId('rule-0-value').fill('3');
        await page.getByTestId('rules-add').click();
        await page.getByTestId('rule-1-path').fill('flow.plan');
        await page.getByTestId('rule-1-op').selectOption('exists');
        await page.getByTestId('rules-combine').getByRole('radio', { name: 'any rule' }).click();
        await page.getByTestId('rules-view-code').click();
        const code = page.getByTestId('rules-code');
        await expect(code).toContainText('context?.["flow"]?.["score"] >= 3');
        await expect(code).toContainText('||');
        await expect(page.getByTestId('rules-error')).toHaveCount(0);

        await saveAndWait(page);
        const router = savedGraph(flowServer).nodes.find(item => item.id === 'rotear-risco')!;
        expect(router.rules).toEqual({ combine: 'any', items: [{ path: 'flow.score', op: 'gte', value: 3 }, { path: 'flow.plan', op: 'exists' }] });
        expect(router.condition).toContain('context?.["flow"]?.["score"] >= 3');

        await page.keyboard.press('Control+Shift+V');
        await expect(page.getByTestId('validation-drawer')).toBeVisible();
        await expect(page.getByTestId('issue-error')).toHaveCount(0);
        await expect(page.getByTestId('validation-chip')).not.toHaveClass(/fs-valchip--rose/);

        // "Edit as code" drops the rules and keeps the generated condition as code.
        await page.getByTestId('node-rotear-risco').click();
        await page.getByTestId('rules-edit-code').click();
        await expect(page.getByTestId('condition-is-code')).toBeVisible();
        await expect(page.getByTestId('field-condition')).toHaveValue(/>= 3/);
    });

    test('the Data block filter uses the same rule builder', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('palette-item-store').click();
        await page.getByTestId('rules-add').click();
        await page.getByTestId('rule-0-path').fill('source');
        await page.getByTestId('rule-0-op').selectOption('eq');
        await page.getByTestId('rule-0-value').fill('BBC');
        await page.getByTestId('tab-json').click();
        await expect(page.getByTestId('node-json')).toHaveValue(/"where": \{\s*"combine": "all",\s*"items": \[\s*\{\s*"path": "source",\s*"op": "eq",\s*"value": "BBC"/);
    });

    test('PAR-02 and PAR-03: validation with paths and the GraphSpec editor', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('edit-spec').click();
        const dialog = page.getByTestId('spec-dialog');
        await expect(dialog).toBeVisible();
        const spec = JSON.parse(await page.getByTestId('spec-json').inputValue());
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, format: 'other' }));
        await page.getByTestId('spec-apply').click();
        await expect(dialog).toContainText('The format must be "flow".');
        await page.getByTestId('spec-json').fill(JSON.stringify({ ...spec, name: 'Renamed in JSON', start: 'missing-node' }));
        await page.getByTestId('spec-apply').click();
        await expect(dialog).toBeHidden();
        await expect(page.getByTestId('editor-graph-name')).toHaveText('Renamed in JSON');
        await page.getByTestId('validate').click();
        await expect(page.getByTestId('validation-drawer')).toBeVisible();
        await expect(page.getByTestId('issue-error').first()).toBeVisible();
        await expect(page.getByTestId('validation-drawer')).toContainText('start');
        // A save refused by the server keeps the file and shows why.
        await page.getByTestId('save').click();
        await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'rose');
        expect(savedGraph(flowServer).name).not.toBe('Renamed in JSON');
        // Esc closes the drawer; the spec dialog traps focus and Esc closes it, restoring focus.
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('validation-drawer')).toBeHidden();
        await page.getByTestId('edit-spec').click();
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(page.getByTestId('edit-spec')).toBeFocused();
    });

    test('PAR-04 and PAR-06: context menus, duplicate, set as start and delete', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 16, y: 40 } });
        const menu = page.getByTestId('context-menu');
        await expect(menu).toBeVisible();
        await expect(page.getByTestId('menu-add-agent')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();

        await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 16, y: 40 } });
        await page.getByTestId('menu-more').click();
        await page.getByTestId('menu-add-chart').click();
        await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-type', 'chart');

        await page.getByTestId('node-planejador').click({ button: 'right' });
        await page.getByTestId('menu-duplicate').click();
        await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-id', 'planejador-copy');
        await expect(page.getByTestId('field-label')).toHaveValue(/\(copy\)$/);

        await page.getByTestId('node-set-start').click();
        await expect(page.getByTestId('node-planejador-copy').locator('.fs-gnode__badge')).toBeVisible();

        // Delete inside an input edits the text, not the graph.
        await page.getByTestId('field-label').press('Delete');
        await expect(page.getByTestId('node-planejador-copy')).toBeVisible();

        await page.getByTestId('node-planejador-copy').click();
        await page.keyboard.press('Delete');
        await expect(page.getByTestId('node-planejador-copy')).toHaveCount(0);
        await page.keyboard.press('Control+z');
        await expect(page.getByTestId('node-planejador-copy')).toBeVisible();
    });

    test('PAR-05 and PAR-11: connect, the edge inspector, snap, zoom, minimap and fit', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await expect(page.locator('.react-flow__minimap')).toBeVisible();

        // Connect the Entry to the final block by dragging between handles.
        await page.getByTestId('fit-view').click();
        await viewportSettled(page);
        const source = page.locator('[data-id="entrada"] .react-flow__handle.source');
        const target = page.locator('[data-id="final"] .react-flow__handle.target');
        await source.hover();
        await page.mouse.down();
        await target.hover();
        await page.mouse.up();
        await expect(page.getByTestId('edge-inspector')).toBeVisible();
        await expect(page.getByTestId('edge-priority')).toHaveValue('1');

        await page.getByTestId('edge-label').fill('shortcut');
        await page.getByTestId('edge-guard').fill('context.flow?.skip === true');
        await page.getByTestId('edge-direction').getByRole('radio', { name: 'Back' }).click();
        await saveAndWait(page);
        const edge = savedGraph(flowServer).edges.find(item => item.from === 'entrada' && item.to === 'final')!;
        expect(edge).toMatchObject({ label: 'shortcut', guard: 'context.flow?.skip === true', outcome: 'back', priority: 1 });

        await page.getByTestId('edge-remove').click();
        await expect(page.locator('[data-testid="rf__edge-entrada->final"]')).toHaveCount(0);

        // Select an existing edge from the canvas with the keyboard.
        await page.getByTestId('rf__edge-risco-ok').focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('edge-label')).toHaveValue('yes');

        // Drag a node with snap on: the saved position sits on the 16 px grid.
        await page.getByTestId('toggle-snap').click();
        await page.getByTestId('toggle-snap').click();
        await expect(page.getByTestId('toggle-snap')).toHaveAttribute('aria-pressed', 'true');
        const before = savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!.position;
        const box = (await page.getByTestId('node-planejador').boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 37, box.y + box.height / 2 + 53, { steps: 8 });
        await page.mouse.up();
        await saveAndWait(page);
        const moved = savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!;
        expect(moved.position).not.toEqual(before);
        expect(moved.position.x % 16).toBe(0);
        expect(moved.position.y % 16).toBe(0);

        // Zoom stays between 20 % and 200 %.
        for (let index = 0; index < 20; index += 1) await page.getByTestId('zoom-in').click();
        await expect(page.getByTestId('zoom-level')).toHaveText('200%');
        for (let index = 0; index < 20; index += 1) await page.getByTestId('zoom-out').click();
        await expect(page.getByTestId('zoom-level')).toHaveText('20%');

        // Shift adds to the selection.
        await page.getByTestId('fit-view').click();
        await viewportSettled(page);
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('node-executor').click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('multi-inspector')).toBeVisible();
    });

    test('PAR-08: the node JSON keeps the id locked', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('node-planejador').click();
        await page.getByTestId('tab-json').click();
        const json = JSON.parse(await page.getByTestId('node-json').inputValue());
        await page.getByTestId('node-json').fill(JSON.stringify({ ...json, id: 'renamed' }));
        await page.getByTestId('node-json-apply').click();
        await expect(page.getByTestId('panel-json')).toContainText('planejador');
        await page.getByTestId('node-json').fill(JSON.stringify({ ...json, description: 'From JSON' }));
        await page.getByTestId('node-json-apply').click();
        await page.getByTestId('tab-configure').click();
        await expect(page.getByTestId('field-description')).toHaveValue('From JSON');
        await page.getByTestId('tab-run').click();
        await page.getByTestId('field-onError_retry_times').fill('2');
        await page.getByTestId('field-next').selectOption('relatorio');
        await saveAndWait(page);
        const node = savedGraph(flowServer).nodes.find(item => item.id === 'planejador')!;
        expect(node).toMatchObject({ description: 'From JSON', onError: { retry: { times: 2, delayMs: 0 } }, next: 'relatorio' });
    });

    test('PAR-12: palette search ignores accents, has groups, an empty state and clear', async ({ page, flowServer }) => {
        await page.addInitScript(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await openEditor(page, flowServer);
        const search = page.getByTestId('palette-search');
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.keyboard.press('/');
        await expect(search).toBeFocused();
        await search.fill('acao');
        await expect(page.getByTestId('palette-item-action')).toBeVisible();
        await expect(page.getByTestId('palette-item-agent')).toHaveCount(0);
        await search.fill('GRÁFICO');
        await expect(page.getByTestId('palette-group-data')).toBeVisible();
        await expect(page.getByTestId('palette-item-chart')).toBeVisible();
        await search.fill('nada disso existe');
        await expect(page.getByTestId('palette-empty')).toBeVisible();
        await page.getByTestId('palette-clear').click();
        await expect(page.getByTestId('palette-item-agent')).toBeVisible();
        await expect(page.getByTestId('palette-group-trigger')).toContainText('Gatilhos');
    });

    test('PAR-01: loads a graph by path and saves it back to that file', async ({ page, request, flowServer }) => {
        const headers = { 'x-flow-studio-token': flowServer.token };
        const template = await (await request.get(`${flowServer.baseUrl}/api/template?name=Second%20flow`, { headers })).json();
        expect((await request.post(`${flowServer.baseUrl}/api/graph`, { headers, data: { graph: { ...template, id: 'second' }, path: 'flows/second.graph.json' } })).status()).toBe(200);
        await page.goto(flowServer.studioUrl('/editor?path=flows/second.graph.json'));
        await expect(page.getByTestId('editor-graph-name')).toHaveText('Second flow');
        await page.getByTestId('graph-name').fill('Second flow, edited');
        await saveAndWait(page);
        const saved = JSON.parse(readFileSync(join(flowServer.workspace, 'flows', 'second.graph.json'), 'utf-8'));
        expect(saved.name).toBe('Second flow, edited');
        expect(savedGraph(flowServer).name).not.toBe('Second flow, edited');
    });

    test('Ctrl+Enter runs the flow and opens its run', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.keyboard.press('Control+Enter');
        await expect(page).toHaveURL(/\/runs\/[^/?]+/);
    });

    test('Explain this flow and auto layout', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        await page.getByTestId('explain').click();
        await expect(page.getByTestId('explain-text')).not.toBeEmpty();
        await page.keyboard.press('Escape');
        await page.getByTestId('auto-layout').click();
        await saveAndWait(page);
        const nodes = savedGraph(flowServer).nodes;
        expect(new Set(nodes.map(node => `${node.position.x},${node.position.y}`)).size).toBe(nodes.length);
    });

    test('PAR-19 and PAR-20: theme, axe, narrow layout and keyboard menus', async ({ page, flowServer }) => {
        for (const theme of ['dark', 'light']) {
            await page.goto(flowServer.studioUrl(`/editor?theme=${theme}`));
            await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
            await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
            await page.getByTestId('node-planejador').click();
            const results = await new AxeBuilder({ page }).include('[data-testid="screen-editor"]').exclude('.react-flow__renderer').analyze();
            expect(results.violations.map(item => `${item.id}: ${item.nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([]);
        }
        await page.screenshot({ path: test.info().outputPath('editor.png') });
        await test.info().attach('editor', { path: test.info().outputPath('editor.png'), contentType: 'image/png' });

        await page.setViewportSize({ width: 520, height: 800 });
        await page.goto(flowServer.studioUrl('/editor'));
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await expect(page.getByTestId('palette')).toBeHidden();
        await page.getByTestId('toggle-palette').click();
        await expect(page.getByTestId('palette')).toBeVisible();
        await page.getByTestId('palette-item-transform').click();
        await expect(page.getByTestId('node-inspector')).toBeVisible();
        await page.getByTestId('tab-configure').focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByTestId('tab-run')).toBeFocused();
        await expect(page.getByTestId('panel-run')).toBeVisible();
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(width).toBeLessThanOrEqual(520);
    });
});
