/**
 * W2, Needs you: AC-W2-1 (a form, a review and a gate answered in place; each item leaves, its run continues and the
 * menu counter drops within five seconds, also while Flows is open), AC-W2-2 (an item answered through the API
 * disappears; answering it late shows "already answered") and AC-W2-3 ("Open run", the empty state, the parts in both
 * languages).
 */
import type { Page } from '@playwright/test';
import { expect, startFlowServer, test as sharedServerTest, type FlowServer } from './fixtures';

/**
 * Needs you lists every item waiting in the workspace, and other specs leave waiting runs on the shared worker server,
 * so this spec gets a server of its own.
 */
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

async function waitingRun(server: FlowServer, graph: unknown): Promise<string> {
    const { status, json } = await api<{ run: Run }>(server, 'POST', '/api/runs', { graph, input: {}, simulate: true });
    expect(status).toBe(202);
    expect((await waitForStatus(server, json.run.id, ['waiting'])).status).toBe('waiting');
    return json.run.id;
}

/** The spec's server is shared by its tests: every test starts from an empty inbox (waiting runs cannot be cancelled, so answer). */
async function clearInbox(server: FlowServer): Promise<void> {
    const { json } = await api<{ items: Array<{ runId: string; kind: string }> }>(server, 'GET', '/api/inbox');
    for (const item of json.items) {
        if (item.kind === 'gate') await api(server, 'POST', `/api/runs/${item.runId}/resume`, { gate: { decisionId: 'continue', action: 'continue' } });
        else await api(server, 'POST', `/api/runs/${item.runId}/answer`, { action: 'send', data: {} });
        await waitForStatus(server, item.runId, ['completed', 'failed']);
    }
}

function dialogGraph(id: string, title: string, options: { review?: boolean } = {}) {
    return {
        format: 'flow',
        id,
        name: `${title} flow`,
        start: 'start',
        state: { initial: { notes: 'Three articles kept, two dropped.' } },
        nodes: [
            { id: 'start', type: 'input', label: 'Start' },
            {
                id: 'ask', type: 'dialog', label: options.review ? 'Curate' : 'Scope',
                dialog: {
                    title,
                    ...(options.review ? { show: [{ kind: 'text', from: 'notes', title: 'Notes' }] } : {}),
                    surface: { components: [{ id: 'root', component: 'Column', children: ['intro'] }, { id: 'intro', component: 'Text', text: 'Please confirm.' }], dataModel: {} },
                    actions: [{ id: 'send', label: 'Send', style: 'primary', next: 'end' }],
                    channels: ['app', 'studio'], outputPath: 'ask.answer'
                }
            },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [{ from: 'start', to: 'ask' }, { from: 'ask', to: 'end' }]
    };
}

function gateGraph(id: string, title: string) {
    return {
        format: 'flow',
        id,
        name: `${title} flow`,
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start' },
            { id: 'decide', type: 'gate', label: title, gate: { kind: 'human', prompt: 'Send it?' } },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [{ from: 'start', to: 'decide' }, { from: 'decide', to: 'end' }]
    };
}

function item(page: Page, runId: string) {
    return page.locator(`[data-testid="inbox-item"][data-run-id="${runId}"]`);
}

test.describe('Needs you', () => {
    test('AC-W2-1: a form, a review and a gate answered in place; the counter drops also while Flows is open', async ({ page, flowServer }) => {
        await clearInbox(flowServer);
        const form = await waitingRun(flowServer, dialogGraph('inbox-form', 'Which chapters?'));
        const review = await waitingRun(flowServer, dialogGraph('inbox-review', 'Pick the articles', { review: true }));
        const gate = await waitingRun(flowServer, gateGraph('inbox-gate', 'Send the headlines'));

        await page.goto(flowServer.studioUrl('/inbox'));
        await expect(page.getByTestId('inbox-item')).toHaveCount(3);
        await expect(page.getByTestId('inbox-total')).toContainText('3 waiting');
        await expect(page.getByTestId('nav-inbox-count')).toContainText('3');
        await expect(page.getByTestId('nav-inbox-count')).toContainText('3 items need you');
        await expect(item(page, form).getByTestId('inbox-kind')).toHaveText('Form');
        await expect(item(page, review).getByTestId('inbox-kind')).toHaveText('Review');
        await expect(item(page, gate).getByTestId('inbox-kind')).toHaveText('Gate');
        await expect(item(page, form)).toContainText('Which chapters? flow › Scope');

        const panel = page.getByTestId('inbox-panel');
        // Form: selected, answered in place; the item leaves and the next one is selected.
        await item(page, form).click();
        await expect(item(page, form)).toHaveAttribute('aria-current', 'true');
        await expect(panel.getByTestId('dialog-view')).toContainText('Which chapters?');
        await panel.getByRole('button', { name: 'Send' }).click();
        await expect(item(page, form)).toHaveCount(0);
        await expect(page.getByTestId('inbox-item')).toHaveCount(2);
        await expect(page.locator('[data-testid="inbox-item"][aria-current="true"]')).toHaveCount(1);
        expect((await waitForStatus(flowServer, form, ['completed', 'failed'])).status).toBe('completed');
        await expect(page.getByTestId('nav-inbox-count')).toContainText('2', { timeout: 5_000 });

        // Review: its viewer shows, then the answer.
        await item(page, review).click();
        await expect(panel.getByTestId('dialog-view')).toContainText('Three articles kept, two dropped.');
        await panel.getByRole('button', { name: 'Send' }).click();
        await expect(item(page, review)).toHaveCount(0);
        expect((await waitForStatus(flowServer, review, ['completed', 'failed'])).status).toBe('completed');

        // Gate: the run view's card, decided in place.
        await item(page, gate).click();
        const card = panel.getByTestId('gate-card');
        await expect(card).toContainText('Send the headlines');
        await expect(card).toContainText('Send it?');
        await card.getByRole('button', { name: 'Continue' }).click();
        await expect(page.getByTestId('inbox-empty')).toContainText('Nothing needs you right now');
        expect((await waitForStatus(flowServer, gate, ['completed', 'failed'])).status).toBe('completed');
        await expect(page.getByTestId('nav-inbox-count')).toHaveCount(0, { timeout: 5_000 });

        // While Flows is open, an answer elsewhere drops the counter within five seconds.
        const other = await waitingRun(flowServer, dialogGraph('inbox-form', 'Which chapters?'));
        await page.getByTestId('nav-home').click();
        await expect(page.getByTestId('nav-inbox-count')).toContainText('1', { timeout: 5_000 });
        expect((await api(flowServer, 'POST', `/api/runs/${other}/answer`, { action: 'send', data: {} })).status).toBe(202);
        await expect(page.getByTestId('nav-inbox-count')).toHaveCount(0, { timeout: 5_000 });
    });

    test('AC-W2-2: an item answered through the API disappears; answering it late shows "already answered"', async ({ page, flowServer }) => {
        await clearInbox(flowServer);
        const first = await waitingRun(flowServer, dialogGraph('inbox-late', 'Late form'));
        const second = await waitingRun(flowServer, dialogGraph('inbox-late', 'Late form'));
        const gate = await waitingRun(flowServer, gateGraph('inbox-late-gate', 'Late gate'));

        // `?run=` selects that run's item.
        await page.goto(flowServer.studioUrl(`/inbox?run=${second}`));
        await expect(item(page, second)).toHaveAttribute('aria-current', 'true');
        const panel = page.getByTestId('inbox-panel');
        await expect(panel.getByTestId('dialog-view')).toBeVisible();

        expect((await api(flowServer, 'POST', `/api/runs/${second}/answer`, { action: 'send', data: {} })).status).toBe(202);
        await expect(item(page, second)).toHaveCount(0, { timeout: 5_000 });
        await expect(item(page, first)).toHaveCount(1);
        await panel.getByRole('button', { name: 'Send' }).click();
        await expect(panel.getByTestId('dialog-view')).toContainText(/Already answered by .+ through/);

        // A gate decided elsewhere.
        await item(page, gate).click();
        const card = panel.getByTestId('gate-card');
        await expect(card).toBeVisible();
        const resumed = await api(flowServer, 'POST', `/api/runs/${gate}/resume`, { gate: { decisionId: 'continue', action: 'continue' } });
        expect(resumed.status).toBeLessThan(300);
        await expect(item(page, gate)).toHaveCount(0, { timeout: 5_000 });
        await card.getByRole('button', { name: 'Continue' }).click();
        await expect(panel.getByTestId('inbox-notice')).toContainText('Already answered elsewhere');
    });

    test('AC-W2-3: "Open run" and the empty state', async ({ page, flowServer }) => {
        await clearInbox(flowServer);
        await page.goto(flowServer.studioUrl('/inbox'));
        await expect(page.getByTestId('inbox-empty')).toContainText('Nothing needs you right now');
        await expect(page.getByTestId('nav-inbox-count')).toHaveCount(0);

        const runId = await waitingRun(flowServer, dialogGraph('inbox-open', 'Open me'));
        await expect(item(page, runId)).toHaveCount(1, { timeout: 5_000 });
        await item(page, runId).click();
        await page.getByTestId('inbox-open-run').click();
        await expect(page).toHaveURL(new RegExp(`/runs/${runId}`));
        await expect(page.getByTestId('screen-run')).toBeVisible();
        await clearInbox(flowServer);
    });
});

test.describe('Needs you in Portuguese', () => {
    test.use({ locale: 'pt-BR' });

    test('AC-W2-3: the parts in pt-BR', async ({ page, flowServer }) => {
        await clearInbox(flowServer);
        await page.goto(flowServer.studioUrl('/inbox'));
        await expect(page.getByTestId('screen-inbox')).toContainText('Precisa de você');
        await expect(page.getByTestId('inbox-empty')).toContainText('Nada precisa de você agora');

        const form = await waitingRun(flowServer, dialogGraph('inbox-pt', 'Formulário de teste'));
        const gate = await waitingRun(flowServer, gateGraph('inbox-pt-gate', 'Portão de teste'));
        await expect(page.getByTestId('inbox-item')).toHaveCount(2, { timeout: 5_000 });
        await expect(page.getByTestId('inbox-total')).toContainText('2 aguardando');
        await expect(page.getByTestId('nav-inbox-count')).toContainText('2 itens precisam de você', { timeout: 5_000 });
        await expect(item(page, form).getByTestId('inbox-kind')).toHaveText('Formulário');
        await expect(item(page, gate).getByTestId('inbox-kind')).toHaveText('Portão');
        await item(page, form).click();
        await expect(page.getByTestId('inbox-open-run')).toHaveText('Abrir execução');
        await clearInbox(flowServer);
    });
});
