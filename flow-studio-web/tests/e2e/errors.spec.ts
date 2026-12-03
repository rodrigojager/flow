/**
 * E1 error handling in the Studio (ADR-0019): the On error section on several node types writes `onError`, the
 * On failure section in the flow settings writes `onFailure`, and a simulated run shows the handled mark and the
 * error route on the canvas.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type FlowServer } from './fixtures';

type Graph = { id: string; name: string; start: string; nodes: Array<Record<string, any>>; edges: Array<Record<string, any>>; onFailure?: Record<string, unknown> };

async function resetGraph(request: APIRequestContext, server: FlowServer): Promise<Graph> {
    const headers = { 'x-flow-studio-token': server.token };
    const template = await (await request.get(`${server.baseUrl}/api/template?name=Errors%20test`, { headers })).json();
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
}

async function saveAndWait(page: Page) {
    await page.getByTestId('save').click();
    await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
}

/** A flow whose `boom` step fails (an unknown name) and routes to `recover`; `soft` fails and continues. */
const handledGraph = {
    format: 'flow', id: 'errors-run', name: 'Errors run', start: 'start',
    nodes: [
        { id: 'start', type: 'input', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'soft', type: 'transform', label: 'Soft', condition: '({ value: missing.value })', onError: { then: 'continue', output: { value: 'default' } }, position: { x: 260, y: 0 } },
        { id: 'boom', type: 'transform', label: 'Boom', condition: '({ value: notDefined.value })', onError: { retry: { times: 1, delayMs: 0 }, then: 'goto', goto: 'recover' }, position: { x: 520, y: 0 } },
        { id: 'skipped', type: 'transform', label: 'Skipped', condition: '({ skipped: true })', position: { x: 780, y: 0 } },
        { id: 'recover', type: 'transform', label: 'Recover', condition: '({ recovered: error.nodeId })', position: { x: 780, y: 160 } },
        { id: 'end', type: 'end', label: 'End', position: { x: 1040, y: 0 } }
    ],
    edges: [
        { from: 'start', to: 'soft' }, { from: 'soft', to: 'boom' }, { from: 'boom', to: 'skipped' },
        { from: 'skipped', to: 'end' }, { from: 'recover', to: 'end' }
    ]
};

test.describe('Error handling', () => {
    test.beforeEach(async ({ request, flowServer }) => {
        await resetGraph(request, flowServer);
    });

    test('the On error section edits onError on several node types', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        for (const type of ['agent', 'http', 'transform']) {
            await page.getByTestId(`palette-item-${type}`).click();
            await expect(page.getByTestId('node-inspector')).toHaveAttribute('data-node-type', type);
            await page.getByTestId('tab-run').click();
            await expect(page.getByTestId('on-error-section')).toBeVisible();
            await expect(page.getByTestId('field-onError_retry_times')).toBeVisible();
            await expect(page.getByTestId('field-onError_then')).toBeVisible();
        }
        // The last block added (a Transform): two retries, exponential, then go to the End block.
        await page.getByTestId('field-onError_retry_times').fill('2');
        await page.getByTestId('field-onError_retry_delayMs').fill('500');
        await page.getByTestId('field-onError_retry_backoff').getByRole('radio', { name: 'exponential', exact: true }).click();
        await page.getByTestId('field-onError_then').getByRole('radio', { name: 'goto', exact: true }).click();
        await expect(page.getByTestId('on-error-section')).toHaveAttribute('data-then', 'goto');
        const endId = savedGraph(flowServer).nodes.find(node => node.type === 'end')!.id;
        await page.getByTestId('field-onError_goto').selectOption(endId);
        const nodeJson = async () => {
            await page.getByTestId('tab-json').click();
            return JSON.parse(await page.getByTestId('node-json').inputValue());
        };
        expect((await nodeJson()).onError).toEqual({ retry: { times: 2, delayMs: 500, backoff: 'exponential' }, then: 'goto', goto: endId });
        // Continue shows the default output instead of the goto node, and drops goto.
        await page.getByTestId('tab-run').click();
        await page.getByTestId('field-onError_then').getByRole('radio', { name: 'continue', exact: true }).click();
        await expect(page.getByTestId('field-onError_goto')).toHaveCount(0);
        await expect(page.getByTestId('field-onError_output')).toBeVisible();
        expect((await nodeJson()).onError).toEqual({ retry: { times: 2, delayMs: 500, backoff: 'exponential' }, then: 'continue' });
    });

    test('an onError edit on a block of the flow reaches the saved GraphSpec', async ({ page, flowServer }) => {
        await openEditor(page, flowServer);
        const agent = savedGraph(flowServer).nodes.find(node => node.type === 'agent')!;
        await page.getByTestId(`node-${agent.id}`).click();
        await page.getByTestId('tab-run').click();
        await page.getByTestId('field-onError_retry_times').fill('2');
        await page.getByTestId('field-onError_retry_delayMs').fill('2000');
        await saveAndWait(page);
        expect(savedGraph(flowServer).nodes.find(node => node.id === agent.id)!.onError).toEqual({ retry: { times: 2, delayMs: 2000 } });
    });

    test('the On failure section edits onFailure in the flow settings', async ({ page, flowServer }) => {
        // Another flow in the workspace to start on failure.
        writeFileSync(join(flowServer.workspace, 'incident.graph.json'), JSON.stringify({ ...handledGraph, id: 'incident', name: 'Incident' }));
        await openEditor(page, flowServer);
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await expect(page.getByTestId('graph-inspector')).toBeVisible();
        const section = page.getByTestId('on-failure-section');
        await expect(section).toBeVisible();
        await section.getByTestId('on-failure-notify').getByRole('button', { name: 'Telegram' }).click();
        await section.getByTestId('on-failure-notify').getByRole('button', { name: 'E-mail' }).click();
        await section.getByTestId('on-failure-email').fill('ops@example.test');
        await expect(section.getByTestId('on-failure-start-flow').locator('option[value="incident"]')).toHaveCount(1);
        await section.getByTestId('on-failure-start-flow').selectOption('incident');
        await saveAndWait(page);
        expect(savedGraph(flowServer).onFailure).toEqual({ notify: ['telegram', 'email'], email: { to: ['ops@example.test'] }, startFlow: 'incident' });
        // pt-BR has the texts too.
        await page.evaluate(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await page.reload();
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await expect(page.getByTestId('on-failure-section')).toContainText('Em caso de falha');
        await page.evaluate(() => localStorage.removeItem('flow-studio-locale'));
    });

    test('a simulated run shows the handled marks and the error route', async ({ page, flowServer }) => {
        const response = await fetch(`${flowServer.baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'x-flow-studio-token': flowServer.token, 'content-type': 'application/json' },
            body: JSON.stringify({ graph: handledGraph, input: {}, simulate: true })
        });
        expect(response.status).toBe(202);
        const runId = (await response.json()).run.id as string;
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        await expect(page.getByTestId('node-handled-boom')).toHaveAttribute('data-handled', 'routed');
        await expect(page.getByTestId('node-handled-soft')).toHaveAttribute('data-handled', 'continued');
        await expect(page.getByTestId('node-handled-recover')).toHaveCount(0);
        await expect(page.locator('.react-flow__edge.fs-gedge--error')).toHaveCount(1);
    });
});
