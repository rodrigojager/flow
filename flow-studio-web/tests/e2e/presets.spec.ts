/**
 * AI presets (P1): each preset of the "AI tasks" palette group inserts configured nodes, the Classify modal asks for
 * the categories, the inspector shows what a node needs, and the texts follow the Studio language.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type FlowServer } from './fixtures';

type Graph = { start: string; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>> };

async function resetGraph(request: APIRequestContext, server: FlowServer): Promise<void> {
    const headers = { 'x-flow-studio-token': server.token };
    const template = await (await request.get(`${server.baseUrl}/api/template?name=Presets%20test`, { headers })).json();
    expect((await request.post(`${server.baseUrl}/api/graph`, { headers, data: { graph: template } })).status()).toBe(200);
}

function savedGraph(server: FlowServer): Graph {
    return JSON.parse(readFileSync(join(server.workspace, 'flow.graph.json'), 'utf-8'));
}

async function openEditor(page: Page, server: FlowServer) {
    await page.goto(server.studioUrl('/editor'));
    await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
}

async function saveAndWait(page: Page) {
    await page.getByTestId('save').click();
    await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
}

test.describe('AI presets', () => {
    test.beforeEach(async ({ request, flowServer }) => {
        await resetGraph(request, flowServer);
    });

    test('AC-P1-1: each preset is inserted from the palette as configured nodes', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const before = savedGraph(flowServer).nodes.length;
        await expect(page.getByTestId('palette-group-aiTasks')).toContainText('AI tasks');

        await page.getByTestId('palette-preset-summarize').click();
        await expect(page.getByTestId('preset-dialog')).toBeVisible();
        await page.getByTestId('preset-length').selectOption('long');
        await page.getByTestId('preset-insert').click();
        await expect(page.getByTestId('preset-dialog')).toHaveCount(0);

        await page.getByTestId('palette-preset-translate').click();
        await expect(page.getByTestId('preset-language')).toHaveValue('English');
        await page.getByTestId('preset-language').fill('');
        await expect(page.getByTestId('preset-insert')).toBeDisabled();
        await page.getByTestId('preset-language').fill('Spanish');
        await page.getByTestId('preset-insert').click();

        for (const presetId of ['writeAndRunCode', 'browseWeb', 'processMedia']) {
            await page.getByTestId(`palette-preset-${presetId}`).click();
            await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-type', 'agent');
        }
        await saveAndWait(page);

        const added = savedGraph(flowServer).nodes.slice(before);
        expect(added.map(node => [node.type, node.outputs])).toEqual([
            ['agent', { result: 'summary' }],
            ['agent', { result: 'translation' }],
            ['agent', { result: 'result' }],
            ['agent', { result: 'findings' }],
            ['agent', { result: 'files' }]
        ]);
        expect(added[0].prompt).toContain('detailed summary');
        expect(added[1].prompt).toContain('into Spanish');
        expect(added.slice(2).map(node => node.needs)).toEqual([['code'], ['browser'], ['media']]);
        expect(added[2].runner).toEqual({ providerId: 'codex', fallbacks: [{ providerId: 'opencode' }] });
    });

    test('AC-P1-2: Classify asks for 2 to 12 categories and inserts a router with one branch per category', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const before = savedGraph(flowServer);
        await page.getByTestId('palette-preset-classify').click();
        const categories = page.getByTestId('preset-categories');
        await categories.fill('invoice');
        await expect(page.getByTestId('preset-insert')).toBeDisabled();
        await expect(page.getByTestId('preset-error')).toBeVisible();
        await categories.fill('invoice\nreceipt\ncontract');
        await expect(page.getByTestId('preset-error')).toHaveCount(0);
        await page.getByTestId('preset-insert').click();
        await saveAndWait(page);

        const graph = savedGraph(flowServer);
        const added = graph.nodes.slice(before.nodes.length);
        expect(added.map(node => node.type)).toEqual(['agent', 'router', 'end', 'end', 'end', 'end']);
        expect(added.slice(2).map(node => node.label)).toEqual(['invoice', 'receipt', 'contract', 'Other']);
        const [agent, router] = added;
        expect(agent.outputs).toEqual({ result: 'classification.category' });
        const branches = graph.edges.filter(edge => edge.from === router.id);
        expect(branches).toHaveLength(4);
        expect(branches.filter(edge => edge.guard).map(edge => edge.label)).toEqual(['invoice', 'receipt', 'contract']);
        expect(graph.edges.some(edge => edge.from === agent.id && edge.to === router.id)).toBe(true);

        // One undo removes the whole preset.
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await page.getByTestId('undo').click();
        await saveAndWait(page);
        expect(savedGraph(flowServer).nodes).toHaveLength(before.nodes.length);
    });

    test('AC-P1-3: the inspector shows what a node needs, and the texts follow pt-BR', async ({ page, flowServer }) => {
        await page.addInitScript(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await openEditor(page, flowServer);
        await expect(page.getByTestId('palette-group-aiTasks')).toContainText('Tarefas de IA');
        await expect(page.getByTestId('palette-preset-browseWeb')).toContainText('Navegar na web');

        await page.getByTestId('palette-preset-writeAndRunCode').click();
        const needs = page.getByTestId('node-needs');
        await expect(needs).toBeVisible();
        await expect(page.getByTestId('node-need-code')).toContainText('Codex ou OpenCode');

        await page.getByTestId('palette-preset-translate').click();
        await expect(page.getByTestId('preset-language')).toHaveValue('português do Brasil');
        await page.getByTestId('preset-insert').click();
        await saveAndWait(page);
        const [code, translate] = savedGraph(flowServer).nodes.slice(-2);
        expect(code.label).toBe('Escrever e executar código');
        expect(translate.label).toBe('Traduzir');
        expect(translate.prompt).toMatch(/^Traduza o texto abaixo para português do Brasil\./);
    });
});
