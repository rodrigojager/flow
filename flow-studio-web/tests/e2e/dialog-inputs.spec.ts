/**
 * D1, dialog input rules: AC-D1-2 (the Studio renders select-all, "Other" with its text box and the slider's number
 * box, and the answer marks typed values) and AC-D1-5 (the inspector lists the choice inputs with "Accept a typed
 * value" on by default; a graph without the property behaves as on). Since 2.2 jgenui draws the inputs (G1), inside the
 * one [data-jgenui] root whose mode and tokens follow the Studio's.
 */
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type FlowServer } from './fixtures';

const SURFACE = {
    components: [
        { id: 'root', component: 'Column', children: ['tags', 'channel', 'region', 'priority'] },
        {
            id: 'tags', component: 'ChoicePicker', label: 'Tags', variant: 'multipleSelection', value: { '@path': '/tags' },
            options: [{ label: 'AI', value: 'ai' }, { label: 'Tools', value: 'tools' }, { label: 'News', value: 'news' }]
        },
        {
            id: 'channel', component: 'ChoicePicker', label: 'Channel', variant: 'mutuallyExclusive', value: { '@path': '/channel' },
            options: [{ label: 'Blog', value: 'blog' }, { label: 'Newsletter', value: 'newsletter' }],
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/channel' } } }, message: 'Pick a channel.' }]
        },
        {
            id: 'region', component: 'ChoicePicker', label: 'Region', variant: 'mutuallyExclusive', value: { '@path': '/region' }, acceptTypedValue: false,
            options: [{ label: 'Europe', value: 'eu' }, { label: 'Americas', value: 'am' }]
        },
        { id: 'priority', component: 'Slider', label: 'Priority', min: 0, max: 10, steps: 10, value: { '@path': '/priority' } }
    ],
    dataModel: { tags: [], channel: [], region: [], priority: 5 }
};

function inputsGraph(id = 'dialog-inputs', surface: unknown = SURFACE) {
    return {
        format: 'flow',
        id,
        name: 'Dialog inputs',
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'ask', position: { x: 0, y: 0 } },
            {
                id: 'ask', type: 'dialog', label: 'Ask', position: { x: 260, y: 0 },
                dialog: {
                    title: 'Choose', surface,
                    actions: [{ id: 'approve', label: 'Approve', style: 'primary', next: 'end' }],
                    channels: ['app', 'studio'], outputPath: 'ask.answer'
                }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 520, y: 0 } }
        ],
        edges: [{ id: 'e1', from: 'start', to: 'ask' }, { id: 'e2', from: 'ask', to: 'end' }]
    };
}

type Run = { id: string; status: string; error?: string; result?: { finalContext?: Record<string, any> } };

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

async function openDialog(page: Page, server: FlowServer, runId: string) {
    await page.goto(server.studioUrl(`/dialog/${runId}`));
    const view = page.getByTestId('dialog-view');
    await expect(view.getByRole('heading', { name: 'Choose' })).toBeVisible();
    return view;
}

test.describe('dialog inputs', () => {
    test('AC-D1-2: select-all, "Other" with a typed value and the slider number box; the answer marks typed values', async ({ page, flowServer }) => {
        const runId = await waitingRun(flowServer, inputsGraph());
        const view = await openDialog(page, flowServer, runId);
        const tags = view.getByRole('group', { name: 'Tags' }).first();

        // Select all marks every option and shows as on only while all are marked.
        const selectAll = view.getByRole('checkbox', { name: 'Select all' });
        await expect(selectAll).toHaveCount(1);
        await selectAll.check();
        for (const tag of ['AI', 'Tools', 'News']) await expect(view.getByRole('checkbox', { name: tag, exact: true })).toHaveAttribute('aria-checked', 'true');
        await view.getByRole('checkbox', { name: 'News', exact: true }).click();
        await expect(selectAll).not.toBeChecked();
        await expect(tags).toBeVisible();

        // "Other" on a multiple choice adds a typed value next to the listed ones.
        await view.getByRole('checkbox', { name: 'Other' }).click();
        await view.getByLabel('Tags: your own value').fill('Local events');
        // "Other" on a single choice replaces the pick.
        await view.getByRole('radio', { name: 'Other' }).click();
        await view.getByLabel('Channel: your own value').fill('Podcast');
        // The input with typed values off has no "Other".
        await expect(view.getByRole('radiogroup', { name: 'Region' }).getByRole('radio')).toHaveCount(2);
        await view.getByRole('radio', { name: 'Europe' }).click();

        // The number box follows the slider and is clamped to its limits.
        const box = view.getByLabel('Exact value');
        await expect(box).toHaveValue('5');
        await box.fill('42');
        await box.press('Tab');
        await expect(box).toHaveValue('10');
        await expect(view.getByRole('slider')).toHaveAttribute('aria-valuenow', '10');
        await box.fill('7');
        await expect(view.getByRole('slider')).toHaveAttribute('aria-valuenow', '7');

        await view.getByRole('button', { name: 'Approve' }).click();
        await expect(view.getByTestId('dialog-outcome')).toHaveText('Answer sent: Approve.');
        const done = await waitForStatus(flowServer, runId, ['completed', 'failed']);
        expect(done.status, done.error).toBe('completed');
        expect(done.result?.finalContext?.ask.answer).toMatchObject({
            action: 'approve',
            data: { tags: ['ai', 'tools', 'Local events'], channel: ['Podcast'], region: ['eu'], priority: 7 },
            typed: { tags: ['Local events'], channel: ['Podcast'] }
        });

        // The server refuses a typed value where it is off.
        const refused = await waitingRun(flowServer, inputsGraph('dialog-inputs-refused'));
        const answer = await api<{ errors: Array<{ field: string; code: string }> }>(flowServer, 'POST', `/api/runs/${refused}/answer`, { action: 'approve', data: { tags: [], channel: ['blog'], region: ['Asia'], priority: 5 } });
        expect(answer.status).toBe(422);
        expect(answer.json.errors.map(error => `${error.field}:${error.code}`)).toEqual(['region:option']);
    });

    test('AC-D1-5: the inspector switch is on by default and writes acceptTypedValue only when off', async ({ page, flowServer }) => {
        const saved = await api(flowServer, 'POST', '/api/graph', { graph: inputsGraph('dialog-inputs-editor') });
        expect(saved.status).toBe(200);
        await page.goto(flowServer.studioUrl('/editor'));
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await page.getByTestId('node-ask').click();
        const field = page.getByTestId('field-dialog_choiceInputs');
        await expect(field).toBeVisible();
        const tagsSwitch = field.getByTestId('choice-input-tags').getByRole('switch', { name: 'Accept a typed value' });
        await expect(tagsSwitch).toHaveAttribute('aria-checked', 'true');
        await expect(field.getByTestId('choice-input-channel').getByRole('switch')).toHaveAttribute('aria-checked', 'true');
        await expect(field.getByTestId('choice-input-region').getByRole('switch')).toHaveAttribute('aria-checked', 'false');
        await expect(field.getByRole('switch')).toHaveCount(3);

        await tagsSwitch.click();
        await expect(tagsSwitch).toHaveAttribute('aria-checked', 'false');
        await field.getByTestId('choice-input-region').getByRole('switch').click();
        await page.getByTestId('save').click();
        await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
        const graph = JSON.parse(readFileSync(join(flowServer.workspace, 'flow.graph.json'), 'utf-8'));
        const components = graph.nodes.find((item: { id: string }) => item.id === 'ask').dialog.surface.components as Array<Record<string, unknown>>;
        const byId = Object.fromEntries(components.map(component => [component.id, component]));
        expect(byId.tags.acceptTypedValue).toBe(false);
        expect('acceptTypedValue' in byId.channel).toBe(false);
        expect('acceptTypedValue' in byId.region).toBe(false);

        // A graph that says nothing about typed values accepts them.
        const surface = structuredClone(SURFACE);
        delete (surface.components[3] as Record<string, unknown>).acceptTypedValue;
        const runId = await waitingRun(flowServer, inputsGraph('dialog-inputs-default', surface));
        const view = await openDialog(page, flowServer, runId);
        await expect(view.getByRole('radiogroup', { name: 'Region' }).getByRole('radio', { name: 'Other' })).toBeVisible();
        const accepted = await api<{ answer: { typed?: Record<string, string[]> } }>(flowServer, 'POST', `/api/runs/${runId}/answer`, { action: 'approve', data: { tags: [], channel: ['blog'], region: ['Asia'], priority: 5 } });
        expect(accepted.status).toBe(202);
        expect(accepted.json.answer.typed).toEqual({ region: ['Asia'] });
    });

    test('the dialog follows the Studio between dark and light: its [data-jgenui] root takes the mode and the Studio tokens', async ({ page, flowServer }) => {
        const runId = await waitingRun(flowServer, inputsGraph('dialog-inputs-theme'));
        await page.goto(`${flowServer.studioUrl(`/dialog/${runId}`)}&theme=dark`);
        const view = page.getByTestId('dialog-view');
        await expect(view.getByRole('heading', { name: 'Choose' })).toBeVisible();
        const scope = view.locator('[data-jgenui]');
        await expect(scope).toHaveCount(1);
        await expect(view.locator('[data-jgenui] [data-jgenui]')).toHaveCount(0);
        const tokens = () => scope.evaluate(element => ({
            mode: element.getAttribute('data-jgenui-mode'),
            studio: document.documentElement.dataset.theme,
            background: getComputedStyle(element).getPropertyValue('--jgenui-background').trim(),
            panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()
        }));
        const panels: Record<string, string> = {};
        for (const theme of ['light', 'dark', 'light']) {
            // The host IDE's theme message, as app/theme.ts hears it.
            await page.evaluate(next => window.postMessage({ type: 'flow-studio-theme', theme: next }, '*'), theme);
            await expect(scope).toHaveAttribute('data-jgenui-mode', theme);
            const seen = await tokens();
            expect(seen.studio).toBe(theme);
            expect(seen.background).toBe(seen.panel);
            panels[theme] = seen.panel;
        }
        expect(panels.light).not.toBe(panels.dark);
    });
});
