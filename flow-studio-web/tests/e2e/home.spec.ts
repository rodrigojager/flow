import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, type FlowServer } from './fixtures';

/** A minimal Entry → End graph; `schema` becomes the Entry `input.schema`. */
function graph(id: string, name: string, schema?: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
        format: 'flow',
        id,
        name,
        start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'end', ...(schema ? { input: { schema } } : {}) },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        budget: { maxSteps: 20, maxDurationMs: 10_000 },
        ...extra
    };
}

const ONE_CLICK = graph('daily-digest', 'Daily digest', undefined, {
    triggers: [{ id: 'every-30m', kind: 'schedule', enabled: true, schedule: { every: '30m', tz: 'UTC' }, overlap: 'skip', catchUp: 'ignore', mode: 'simulate' }]
});
const PROMPT = graph('ask-question', 'Ask a question', {
    type: 'object',
    properties: { question: { type: 'string', title: 'Question', 'x-flow-widget': 'textarea' } },
    required: ['question']
});
const FORM = graph('trip-form', 'Plan a trip', {
    type: 'object',
    properties: {
        city: { type: 'string', title: 'City' },
        nights: { type: 'integer', title: 'Nights', minimum: 1 },
        cabin: { type: 'string', title: 'Cabin', enum: ['economy', 'business'] },
        newsletter: { type: 'boolean', title: 'Newsletter', default: false }
    },
    required: ['city', 'nights']
});

function writeGraphs(server: FlowServer) {
    // flow.graph.json is also the server's own graph file, which POST /api/author reads.
    writeFileSync(join(server.workspace, 'flow.graph.json'), JSON.stringify(ONE_CLICK, null, 2));
    writeFileSync(join(server.workspace, 'ask-question.graph.json'), JSON.stringify(PROMPT, null, 2));
    writeFileSync(join(server.workspace, 'trip-form.graph.json'), JSON.stringify(FORM, null, 2));
}

async function openHome(page: Page, server: FlowServer) {
    await page.goto(server.studioUrl('/'));
    await expect(page.getByTestId('flows-table')).toBeVisible();
}

async function waitForRun(server: FlowServer, runId: string): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const response = await fetch(`${server.baseUrl}/api/runs/${encodeURIComponent(runId)}`, { headers: { 'x-flow-studio-token': server.token } });
        const { run } = await response.json() as { run: Record<string, unknown> };
        if (run.status !== 'running') return run;
        await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`run ${runId} did not finish`);
}

const runIdOf = (url: string): string => decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');

test.describe('Flows home', () => {
    test.beforeEach(({ flowServer }) => writeGraphs(flowServer));

    test('lists the workspace graphs with input kind, trigger and last run', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        const oneClick = page.getByTestId('flow-row-daily-digest');
        await expect(oneClick).toContainText('Daily digest');
        await expect(oneClick).toContainText('flow.graph.json');
        await expect(oneClick).toContainText('One click');
        await expect(oneClick.getByTestId('flow-trigger')).toHaveText('Every 30m');
        await expect(page.getByTestId('flow-row-ask-question')).toContainText('Prompt');
        await expect(page.getByTestId('flow-row-ask-question').getByTestId('flow-trigger')).toHaveText('Manual');
        await expect(page.getByTestId('flow-row-trip-form')).toContainText('Form');
        await expect(page.getByTestId('flow-row-trip-form').getByRole('button', { name: 'Run Plan a trip…' })).toBeVisible();
    });

    test('starts a one-click flow from the list and opens the run view; the list then shows the last run', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        await page.getByRole('button', { name: 'Run Daily digest', exact: true }).click();
        await expect(page).toHaveURL(/\/runs\/[^/?]+/);
        await expect(page.getByTestId('screen-run')).toBeVisible();
        expect(new URL(page.url()).searchParams.get('token')).toBe(flowServer.token);
        const run = await waitForRun(flowServer, runIdOf(page.url()));
        expect(run.status).toBe('completed');
        expect((run.graph as { id: string }).id).toBe('daily-digest');

        await openHome(page, flowServer);
        await expect(page.getByTestId('flow-row-daily-digest').getByTestId('flow-last-run')).toContainText('Completed');
        await expect(page.getByTestId('flow-row-trip-form').getByTestId('flow-last-run')).toHaveText('Never');
    });

    test('a prompt flow opens the New run dialog with the prompt box and attachments', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        await page.getByRole('button', { name: 'Run Ask a question…' }).click();
        const dialog = page.getByTestId('new-run-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('heading', { name: 'New run: Ask a question' })).toBeVisible();
        await dialog.getByLabel('Question *').fill('Summarize the notes');
        await dialog.getByLabel('Workspace file to attach').fill('docs/notes.md');
        await dialog.getByRole('button', { name: 'Attach' }).click();
        await expect(dialog.getByRole('list', { name: 'Attached files' })).toContainText('docs/notes.md');
        await expect(dialog.getByRole('region', { name: 'Same run from the command line' })).toContainText('flow run ask-question.graph.json --input');
        await dialog.getByTestId('start-run').click();
        await expect(page.getByTestId('screen-run')).toBeVisible();
        const run = await waitForRun(flowServer, runIdOf(page.url()));
        expect(String((run.input as Record<string, unknown>).question)).toBe('Summarize the notes\n\nAttached workspace files:\n- docs/notes.md');
    });

    test('Esc closes the New run dialog and returns focus to the list', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        const opener = page.getByRole('button', { name: 'Run Ask a question…' });
        await opener.click();
        await expect(page.getByTestId('new-run-dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('new-run-dialog')).toBeHidden();
        await expect(opener).toBeFocused();
    });

    test('a form flow shows its declared fields and rejects a missing required field', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        let runRequests = 0;
        page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs') runRequests += 1; });
        await page.getByRole('button', { name: 'Run Plan a trip…' }).click();
        const dialog = page.getByTestId('new-run-dialog');
        const form = dialog.getByTestId('run-form');
        await expect(form.getByLabel('City *')).toBeVisible();
        await expect(form.getByLabel('Nights *')).toHaveAttribute('type', 'number');
        await expect(form.getByLabel('Cabin')).toBeVisible();
        await expect(form.getByRole('switch', { name: 'Newsletter' })).toHaveAttribute('aria-checked', 'false');

        // Missing required field: refused in the dialog, nothing is sent.
        await form.getByLabel('Nights *').fill('2');
        await dialog.getByTestId('start-run').click();
        await expect(form.locator('[data-field="city"]')).toContainText('This field is required.');
        await expect(form.getByLabel('City *')).toHaveAttribute('aria-invalid', 'true');
        expect(runRequests).toBe(0);
        await expect(dialog).toBeVisible();

        // A value the schema refuses: the server's field error shows under the field.
        await form.getByLabel('City *').fill('Lisbon');
        await form.getByLabel('Nights *').fill('0');
        await dialog.getByTestId('start-run').click();
        await expect(form.locator('[data-field="nights"]')).toContainText('Must be at least 1.');
        expect(runRequests).toBe(1);

        await form.getByLabel('Nights *').fill('3');
        await form.getByLabel('Cabin').selectOption('business');
        await expect(dialog.getByRole('region', { name: 'Same run from the command line' }))
            .toHaveText(`flow run trip-form.graph.json --input '{"city":"Lisbon","nights":3,"cabin":"business","newsletter":false}'`);
        await dialog.getByTestId('start-run').click();
        await expect(page.getByTestId('screen-run')).toBeVisible();
        const run = await waitForRun(flowServer, runIdOf(page.url()));
        expect(run.input).toMatchObject({ city: 'Lisbon', nights: 3, cabin: 'business', newsletter: false });
    });

    test('saves a preset, applies it and deletes it', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        await page.getByRole('button', { name: 'Run Plan a trip…' }).click();
        const dialog = page.getByTestId('new-run-dialog');
        const form = dialog.getByTestId('run-form');
        await form.getByLabel('City *').fill('Porto');
        await form.getByLabel('Nights *').fill('2');
        await dialog.getByLabel('Name of a new preset').fill('weekend');
        await dialog.getByRole('button', { name: 'Save as preset' }).click();
        await expect(dialog).toContainText('Preset weekend saved.');
        await page.keyboard.press('Escape');

        await page.getByRole('button', { name: 'Run Plan a trip…' }).click();
        await expect(dialog.getByTestId('preset-select').locator('option', { hasText: 'weekend' })).toHaveCount(1);
        await dialog.getByTestId('preset-select').selectOption('weekend');
        await expect(form.getByLabel('City *')).toHaveValue('Porto');
        await expect(form.getByLabel('Nights *')).toHaveValue('2');
        await dialog.getByRole('button', { name: 'Delete preset' }).click();
        await expect(dialog).toContainText('Preset weekend deleted.');
        const stored = await fetch(`${flowServer.baseUrl}/api/presets/trip-form`, { headers: { 'x-flow-studio-token': flowServer.token } });
        expect((await stored.json() as { presets: unknown[] }).presets).toEqual([]);
    });

    test('run options reach the run request and the CLI equivalent', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        await page.getByRole('button', { name: 'Run Daily digest with options' }).click();
        const dialog = page.getByTestId('new-run-dialog');
        await dialog.getByTestId('run-mode').getByRole('radio', { name: 'Simulated' }).click();
        await dialog.getByLabel('Model override').fill('openai/gpt-5');
        await dialog.getByLabel('Maximum steps').fill('7');
        await dialog.getByLabel('Budget (US$)').fill('0.5');
        await expect(dialog.getByRole('region', { name: 'Same run from the command line' }))
            .toHaveText('flow run flow.graph.json --model openai/gpt-5 --max-steps 7 --simulate');
        const sent = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs');
        await dialog.getByTestId('start-run').click();
        const body = (await sent).postDataJSON() as Record<string, unknown>;
        expect(body).toMatchObject({ simulate: true, defaultProvider: 'openai/gpt-5', maxSteps: 7, path: 'flow.graph.json', input: {} });
        expect((body.graph as { budget: Record<string, unknown> }).budget).toMatchObject({ maxSteps: 20, maxCostUsd: 0.5 });
        await expect(page.getByTestId('screen-run')).toBeVisible();
    });

    test('the AI box opens the draft in the editor without saving it', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        await page.getByLabel('Describe the automation').fill('Read the RSS feeds of three news sites every morning');
        await page.getByRole('button', { name: 'Draft the flow' }).click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        await expect(page.getByTestId('screen-editor')).toBeVisible();
        const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem('flow-studio-editor-draft') ?? 'null'));
        // The editor may already have taken the draft; when it has not, it is the simulated author's proposal.
        if (draft) {
            expect(draft.origin).toBe('author');
            expect(draft.graph.nodes.some((node: { type: string }) => node.type === 'rss')).toBe(true);
        }
        const graphs = await fetch(`${flowServer.baseUrl}/api/graphs`, { headers: { 'x-flow-studio-token': flowServer.token } });
        expect((await graphs.json() as { graphs: Array<{ id: string }> }).graphs.map(item => item.id)).not.toContain('simulated-draft');
    });

    test('shows the shipped templates and opens one in the editor', async ({ page, flowServer }) => {
        await openHome(page, flowServer);
        const cards = page.getByTestId('template-cards');
        await expect(cards.getByRole('listitem')).toHaveCount(3);
        await expect(page.getByTestId('template-news-monitor')).toContainText('News monitor');
        await expect(page.getByTestId('template-news-monitor')).toContainText('Scheduled');
        await expect(page.getByTestId('template-pdf-study-notes')).toContainText('Form');
        await page.getByRole('button', { name: 'Use template News monitor' }).click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        await expect(page.getByTestId('screen-editor')).toBeVisible();
    });

    test('has no accessibility violations on the home and the New run dialog', async ({ page, flowServer }) => {
        for (const theme of ['dark', 'light']) {
            await page.goto(flowServer.studioUrl(`/?theme=${theme}`));
            await expect(page.getByTestId('flows-table')).toBeVisible();
            await expect(page.getByTestId('template-cards')).toBeVisible();
            const home = await new AxeBuilder({ page }).analyze();
            expect(home.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html).join(' | ')}`)).toEqual([]);
            await page.getByRole('button', { name: 'Run Plan a trip…' }).click();
            await expect(page.getByTestId('run-form')).toBeVisible();
            const dialog = await new AxeBuilder({ page }).include('[data-testid="new-run-dialog"]').analyze();
            expect(dialog.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html).join(' | ')}`)).toEqual([]);
            await page.screenshot({ path: test.info().outputPath(`home-dialog-${theme}.png`) });
            await page.keyboard.press('Escape');
        }
    });
});

test.describe('Flows home in Portuguese', () => {
    test.use({ locale: 'pt-BR' });

    test('shows the home and the dialog in Portuguese', async ({ page, flowServer }) => {
        writeGraphs(flowServer);
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.getByRole('heading', { name: 'O que você quer automatizar?' })).toBeVisible();
        await expect(page.getByTestId('flow-row-trip-form')).toContainText('Formulário');
        await page.getByRole('button', { name: 'Executar Plan a trip…' }).click();
        await expect(page.getByTestId('new-run-dialog').getByRole('heading', { name: 'Nova execução: Plan a trip' })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath('home-dialog-pt-BR.png') });
    });
});

test.describe('Flows home: a flow built by hand', () => {
    test('New blank flow opens Start → End in the editor and saves it to a new file, leaving flow.graph.json alone', async ({ page, flowServer }) => {
        const defaultFile = join(flowServer.workspace, 'flow.graph.json');
        const created = join(flowServer.workspace, 'new-flow.graph.json');
        const before = readFileSync(defaultFile, 'utf-8');
        try {
            await page.goto(flowServer.studioUrl('/'));
            await page.getByTestId('new-blank-flow').click();
            await expect(page).toHaveURL(/\/editor\?draft=1/);
            await expect(page.getByTestId('node-start')).toBeVisible();
            await expect(page.getByTestId('node-end')).toBeVisible();
            await expect(page.getByTestId('draft-review')).toHaveCount(0);
            await page.getByTestId('save').click();
            await expect(page.getByTestId('editor-status')).toContainText('new-flow.graph.json');
            expect(JSON.parse(readFileSync(created, 'utf-8')).nodes.map((node: { type: string }) => node.type)).toEqual(['input', 'end']);
            expect(readFileSync(defaultFile, 'utf-8')).toBe(before);
        } finally {
            rmSync(created, { force: true });
        }
    });

    test('Run and Edit stay reachable in a narrow window with long flow paths', async ({ page, flowServer }) => {
        const deep = join(flowServer.workspace, 'a-rather-long-folder-name', 'another-long-folder-name');
        mkdirSync(deep, { recursive: true });
        writeFileSync(join(deep, 'narrow-window-check.graph.json'), JSON.stringify(graph('narrow-window-check', 'Narrow window check')));
        try {
            await page.setViewportSize({ width: 900, height: 800 });
            await page.goto(flowServer.studioUrl('/'));
            const edit = page.getByTestId('flow-row-narrow-window-check').getByRole('button', { name: /Edit/ });
            await expect(edit).toBeVisible();
            const box = await edit.boundingBox();
            expect(box && box.x + box.width).toBeLessThanOrEqual(900);
        } finally {
            rmSync(join(flowServer.workspace, 'a-rather-long-folder-name'), { recursive: true, force: true });
        }
    });
});
