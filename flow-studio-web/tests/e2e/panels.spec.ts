/**
 * G3, the Panel block in the Studio: AC-G3-1 and AC-G3-2. A simulated run shows two panels, one of them twice; the
 * run view's Panels tab and the bare page `/panels/<runId>` list the last version per panel id, each drawn by jgenui
 * inside one [data-jgenui] root whose mode is the Studio's, with axe passing in dark and light.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test, type FlowServer } from './fixtures';

type Run = { id: string; status: string; error?: string };

const ORDERS = [{ region: 'North', amount: 120 }, { region: 'South', amount: 80 }, { region: 'East', amount: 45 }];

function salesSurface(title: string) {
    return {
        components: [
            { id: 'root', component: 'DashboardGrid', children: ['revenue', 'byRegion', 'orders'] },
            { id: 'revenue', component: 'KpiCard', label: title, data: 'totals', field: 'revenue', span: 4 },
            { id: 'byRegion', component: 'ChartPanel', title: 'By region', kind: 'bar', data: 'orders', x: 'region', y: ['amount'], span: 8 },
            { id: 'orders', component: 'DataTable', title: 'Orders', data: 'orders', columns: ['region', 'amount'] }
        ]
    };
}

function panelsGraph(id: string) {
    const data = { totals: 'sales.totals', orders: 'sales.orders' };
    return {
        format: 'flow', id, name: 'Panels demo', start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'first' },
            { id: 'first', type: 'panel', label: 'First sales', panel: { id: 'sales', title: 'Sales draft', surface: salesSurface('Draft revenue'), data }, next: 'stock' },
            { id: 'stock', type: 'panel', label: 'Stock check', panel: { id: 'stock', title: 'Stock', surface: { components: [{ id: 'root', component: 'DataTable', title: 'Stock rows', data: 'orders' }] }, data: { orders: 'sales.orders' } }, next: 'final' },
            { id: 'final', type: 'panel', label: 'Final sales', panel: { id: 'sales', title: 'Sales final', surface: salesSurface('Final revenue'), data }, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

async function api<T>(server: FlowServer, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: await response.json() as T };
}

async function completedRun(server: FlowServer, graph: unknown): Promise<string> {
    const input = { sales: { totals: { revenue: 245 }, orders: ORDERS } };
    const { status, json } = await api<{ run: Run }>(server, 'POST', '/api/runs', { graph, input, simulate: true });
    expect(status).toBe(202);
    const deadline = Date.now() + 20_000;
    for (;;) {
        const run = (await api<{ run: Run }>(server, 'GET', `/api/runs/${json.run.id}`)).json.run;
        if (run.status === 'completed') return run.id;
        if (run.status === 'failed' || Date.now() > deadline) throw new Error(`run ended ${run.status}: ${run.error ?? ''}`);
        await new Promise(done => setTimeout(done, 150));
    }
}

async function axeViolations(page: Page): Promise<string[]> {
    const results = await new AxeBuilder({ page }).exclude('.react-flow__minimap').exclude('canvas').analyze();
    return results.violations.map(violation => `${violation.id}: ${violation.nodes.map(item => item.target.join(' ')).join(', ')}`);
}

/** Every panel's jgenui root takes the Studio's mode; nothing jgenui draws is nested in another root. */
async function expectModes(page: Page, list: ReturnType<Page['getByTestId']>, mode: 'dark' | 'light') {
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    const roots = list.locator('[data-jgenui]');
    await expect(list.locator('[data-jgenui] [data-jgenui]')).toHaveCount(0);
    for (const root of await roots.all()) await expect(root).toHaveAttribute('data-jgenui-mode', mode);
}

test.describe('panels', () => {
    test('AC-G3-1: the Panels tab shows the last version of each panel, newest first', async ({ page, flowServer }) => {
        const runId = await completedRun(flowServer, panelsGraph('panels-tab'));
        await page.goto(`${flowServer.studioUrl(`/runs/${runId}`)}&theme=dark`);
        const tab = page.getByRole('tab', { name: 'Panels' });
        await expect(tab).toBeVisible();
        // The other tabs keep their order; Panels comes last.
        await expect(page.getByRole('tab')).toHaveText(['Live', 'Result', 'Checkpoints', 'Effects', 'History', 'Panels']);
        await tab.click();
        const list = page.getByTestId('run-panels');
        const panels = list.getByTestId('run-panel');
        await expect(panels).toHaveCount(2);
        await expect(panels.nth(0)).toHaveAttribute('data-panel-id', 'sales');
        await expect(panels.nth(0).getByRole('heading', { name: 'Sales final' })).toBeVisible();
        await expect(panels.nth(0)).toContainText('Final sales');
        await expect(panels.nth(0)).toContainText('Final revenue');
        await expect(panels.nth(0)).toContainText('245');
        await expect(panels.nth(0)).toContainText('North');
        await expect(panels.nth(0)).not.toContainText('Sales draft');
        await expect(panels.nth(1)).toHaveAttribute('data-panel-id', 'stock');
        await expect(panels.nth(1).getByRole('heading', { name: 'Stock' })).toBeVisible();
        await expectModes(page, list, 'dark');
        expect(await axeViolations(page)).toEqual([]);

        await page.evaluate(() => window.postMessage({ type: 'flow-studio-theme', theme: 'light' }, '*'));
        await expectModes(page, list, 'light');
        expect(await axeViolations(page)).toEqual([]);
    });

    test('a run without panels has no Panels tab', async ({ page, flowServer }) => {
        const graph = { format: 'flow', id: 'panels-none', name: 'No panels', start: 'start', nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'end' }, { id: 'end', type: 'end', label: 'End' }], edges: [] };
        const runId = await completedRun(flowServer, graph);
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        await expect(page.getByRole('tab', { name: 'Live' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Panels' })).toHaveCount(0);
    });

    test('AC-G3-2: /panels/<runId> lists the panels alone, with a link to the run, in dark and light', async ({ page, flowServer }) => {
        const runId = await completedRun(flowServer, panelsGraph('panels-page'));
        for (const mode of ['light', 'dark'] as const) {
            await page.goto(`${flowServer.studioUrl(`/panels/${runId}`)}&theme=${mode}`);
            const screen = page.getByTestId('screen-panels');
            await expect(screen.getByRole('heading', { level: 1 })).toHaveText('Panels of Panels demo');
            await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
            const list = screen.getByTestId('run-panels');
            await expect(list.getByTestId('run-panel')).toHaveCount(2);
            await expect(list.getByRole('heading', { name: 'Sales final' })).toBeVisible();
            await expect(list.getByRole('heading', { name: 'Stock' })).toBeVisible();
            await expectModes(page, list, mode);
            expect(await axeViolations(page)).toEqual([]);
        }
        await page.getByTestId('panels-open-run').click();
        await expect(page.getByTestId('screen-run')).toBeVisible();
    });

    test('/panels/<runId> of an unknown run says so', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/panels/run-that-does-not-exist'));
        await expect(page.getByTestId('panels-status')).toContainText('run-that-does-not-exist');
    });
});
