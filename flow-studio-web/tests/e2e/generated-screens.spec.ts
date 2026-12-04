/**
 * G4, generated screens (ADR-0002): a simulated agent step lists ask_person and show_panel; its sample question waits in
 * Needs you with a "Generated" mark, is kept with "Keep this screen" and answered, and the editor shows the new Dialog
 * node; the run view's Panels tab marks the generated panel and offers to keep it.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, startFlowServer, test as sharedServerTest, type FlowServer } from './fixtures';

/** Needs you lists every waiting run of the workspace, so this spec gets a server of its own. */
const test = sharedServerTest.extend<object, { flowServer: FlowServer }>({
    flowServer: [
        async ({}, use) => {
            const { server, stop } = await startFlowServer();
            await use(server);
            await stop();
        },
        { scope: 'worker' }
    ]
});

type Run = { id: string; status: string };

const GRAPH_FILE = 'generated-screens.graph.json';

function screensGraph() {
    return {
        format: 'flow', id: 'generated-screens', name: 'Generated screens', start: 'start',
        permissions: { allow: ['runner:invoke', 'tool:read', 'ui:generate'] },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'agent', position: { x: 0, y: 0 } },
            {
                id: 'agent', type: 'agent', label: 'Ask the reader', prompt: 'Ask the person', runner: { providerId: 'openai' },
                agentTools: [{ use: 'ask_person' }, { use: 'show_panel' }], next: 'end', position: { x: 0, y: 200 }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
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

async function waitForStatus(server: FlowServer, runId: string, statuses: string[]): Promise<Run> {
    const deadline = Date.now() + 20_000;
    for (;;) {
        const run = (await api<{ run: Run }>(server, 'GET', `/api/runs/${runId}`)).json.run;
        if (statuses.includes(run.status) || Date.now() > deadline) return run;
        await new Promise(done => setTimeout(done, 150));
    }
}

async function waitingRun(server: FlowServer): Promise<string> {
    writeFileSync(join(server.workspace, GRAPH_FILE), JSON.stringify(screensGraph(), null, 2), 'utf8');
    const { status, json } = await api<{ run: Run }>(server, 'POST', '/api/runs', { graph: screensGraph(), input: {}, simulate: true });
    expect(status).toBe(202);
    expect((await waitForStatus(server, json.run.id, ['waiting'])).status).toBe('waiting');
    return json.run.id;
}

test.describe('generated screens', () => {
    test('AC-G4: the generated question waits in Needs you, is kept and answered, and the editor shows the new Dialog node', async ({ page, flowServer }) => {
        const runId = await waitingRun(flowServer);
        await page.goto(flowServer.studioUrl(`/inbox?run=${runId}`));
        const panel = page.getByTestId('inbox-panel');
        await expect(panel.getByTestId('dialog-view')).toContainText('Sample question');
        await expect(panel.getByTestId('generated-mark')).toHaveText('Generated');
        await expect(panel.getByTestId('inbox-generated-hint')).toBeVisible();

        await panel.getByTestId('keep-screen').click();
        await expect(panel.getByTestId('screen-kept')).toContainText(`Kept as the step kept-1 in ${GRAPH_FILE}.`);

        await panel.getByRole('radio', { name: 'Option A' }).click();
        await panel.getByRole('button', { name: 'Send' }).click();
        expect((await waitForStatus(flowServer, runId, ['completed', 'failed'])).status).toBe('completed');

        // The run view marks the generated panel and offers to keep it too.
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        await page.getByRole('tab', { name: 'Panels' }).click();
        const shown = page.getByTestId('run-panel');
        await expect(shown).toHaveCount(1);
        await expect(shown.getByTestId('generated-mark')).toBeVisible();
        await expect(shown.getByTestId('keep-screen')).toBeVisible();

        await page.goto(flowServer.studioUrl(`/editor?path=${encodeURIComponent(GRAPH_FILE)}`));
        await expect(page.getByTestId('node-kept-1')).toBeVisible();
        await expect(page.getByTestId('node-kept-1')).toContainText('Sample question');
    });

    test('a generated question shows the mark and "Keep this screen" in the run view', async ({ page, flowServer }) => {
        const runId = await waitingRun(flowServer);
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        const card = page.getByTestId('review-card');
        await expect(card.getByTestId('dialog-view')).toContainText('Sample question');
        await expect(card.getByTestId('generated-mark')).toHaveText('Generated');
        await expect(card.getByTestId('keep-screen')).toHaveText('Keep this screen');
        await card.getByRole('radio', { name: 'Option B' }).click();
        await card.getByRole('button', { name: 'Send' }).click();
        expect((await waitForStatus(flowServer, runId, ['completed', 'failed'])).status).toBe('completed');
    });
});
