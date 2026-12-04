/**
 * G6, the Pack assistant and the app home screen: AC-G6-1 to AC-G6-3. With the replay model of the CLI's
 * test/fixtures/generator/home/, the Home screen step proposes a screen, a follow-up changes it, "Use this screen"
 * puts it in the package and the Name step previews it; `/app` draws the packaged home with the last completed run's
 * rows, its Run button starts a run and the Studio link works. Opened without `?theme=`, `/app` and `/dialog/<runId>`
 * draw inside [data-jgenui] roots whose mode follows the system's color scheme (`/app` while open) and whose
 * `--jgenui-background` is the page's `--panel`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

const REPLAY_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../flow-studio-cli/test/fixtures/generator/home');
const API_PROFILE = { id: 'fast-api', name: 'Fast API', providerId: 'openrouter', modelId: 'openrouter/fake-model' };

type Run = { id: string; status: string; error?: string };

/** The server's own graph: Entry fields topic and limit, a simulated agent, End. */
const HOME_APP = {
    format: 'flow', id: 'home-app', name: 'Home app', start: 'start', edges: [],
    permissions: { allow: ['runner:invoke'] },
    budget: { maxSteps: 20, maxDurationMs: 60_000 },
    nodes: [
        {
            id: 'start', type: 'input', label: 'Start', next: 'draft', position: { x: 0, y: 0 },
            input: { schema: { type: 'object', properties: { topic: { type: 'string', title: 'Topic', default: 'news' }, limit: { type: 'integer', title: 'Limit', default: 5 } } } }
        },
        { id: 'draft', type: 'agent', label: 'Draft', prompt: 'Write notes on {{topic}}', runner: { providerId: 'openai' }, outputs: { items: 'The notes' }, next: 'end', position: { x: 0, y: 200 } },
        { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 400 } }
    ]
};

/** A flow that waits on a dialog, for the dialog page's mode. */
const ASK = {
    format: 'flow', id: 'home-ask', name: 'Ask', start: 'start', edges: [],
    nodes: [
        { id: 'start', type: 'input', label: 'Start', next: 'ask', position: { x: 0, y: 0 } },
        {
            id: 'ask', type: 'dialog', label: 'Ask', position: { x: 260, y: 0 },
            dialog: {
                title: 'Choose', channels: ['app', 'studio'], outputPath: 'ask.answer',
                surface: { components: [{ id: 'root', component: 'Column', children: ['note'] }, { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } }], dataModel: { note: '' } },
                actions: [{ id: 'approve', label: 'Approve', style: 'primary', next: 'end' }]
            }
        },
        { id: 'end', type: 'end', label: 'End', position: { x: 520, y: 0 } }
    ]
};

let server: FlowServer;
let stopServer: () => Promise<void>;

test.beforeAll(async () => {
    const started = await startFlowServer({ env: { FLOW_TEST_HOOKS: '1', FLOW_GENERATOR_REPLAY_DIR: REPLAY_DIR, FLOW_PACK_REVEAL: '0' } });
    server = started.server;
    stopServer = started.stop;
    writeFileSync(join(server.workspace, 'flow.graph.json'), JSON.stringify(HOME_APP, null, 2));
    expect((await call(server, 'POST', '/api/profiles', { profiles: [API_PROFILE] })).status).toBe(200);
});

test.afterAll(async () => {
    await stopServer?.();
});

test.describe.configure({ mode: 'serial' });

async function call<T>(target: FlowServer, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${target.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': target.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: await response.json() as T };
}

async function waitFor(runId: string, statuses: string[]): Promise<Run> {
    const deadline = Date.now() + 20_000;
    for (;;) {
        const run = (await call<{ run: Run }>(server, 'GET', `/api/runs/${runId}`)).json.run;
        if (statuses.includes(run.status)) return run;
        if (run.status === 'failed' || Date.now() > deadline) throw new Error(`run ended ${run.status}: ${run.error ?? ''}`);
        await new Promise(done => setTimeout(done, 150));
    }
}

/** The jgenui root's mode and tokens beside the page's own. */
function scopeTokens(page: Page, selector: string) {
    return page.locator(selector).first().evaluate(element => ({
        mode: element.getAttribute('data-jgenui-mode'),
        studio: document.documentElement.dataset.theme,
        background: getComputedStyle(element).getPropertyValue('--jgenui-background').trim(),
        panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()
    }));
}

let homeRecipe: unknown;

test('AC-G6-1: the Home screen step proposes a screen, a follow-up changes it and the Name step previews it', async ({ page }) => {
    await page.goto(server.studioUrl('/pack?graph=flow.graph.json'));
    await expect(page.getByTestId('pack-step-name')).toBeVisible();
    await expect(page.getByTestId('pack-name-home')).toHaveCount(0);
    await page.getByTestId('pack-next').click();
    const step = page.getByTestId('pack-step-home');
    await expect(step).toBeVisible();
    await expect(step.getByTestId('pack-home-profile')).toHaveValue('fast-api');
    await expect(step.getByTestId('pack-home-state')).toContainText('the app opens the Studio');

    await step.getByTestId('pack-home-message').fill('Ask the topic and the limit, and list the last notes');
    await step.getByTestId('pack-home-send').click();
    await expect(step.getByTestId('pack-home-reply').last()).toContainText('Here is "Field notes"');
    const preview = step.getByTestId('pack-home-preview');
    await expect(preview.locator('[data-jgenui]')).toHaveCount(1);
    await expect(preview.getByRole('heading', { name: 'Field notes', exact: true })).toBeVisible();
    await expect(preview.getByText('Last result')).toBeVisible();

    await step.getByTestId('pack-home-message').fill('Only the titles, five at most');
    await step.getByTestId('pack-home-send').click();
    await expect(step.getByTestId('pack-home-reply').last()).toContainText('Here is "Field notes today"');
    await expect(preview.getByRole('heading', { name: 'Field notes today' })).toBeVisible();
    await expect(preview.getByText('Latest titles')).toBeVisible();

    await step.getByTestId('pack-home-use').click();
    await expect(step.getByTestId('pack-home-state')).toContainText('The app opens on "Field notes today"');
    await expect(page.getByTestId('pack-cli')).toContainText('--home-screen home.json');

    await page.getByTestId('pack-step-tab-name').click();
    const named = page.getByTestId('pack-name-home-preview');
    await expect(named.getByRole('heading', { name: 'Field notes today' })).toBeVisible();

    homeRecipe = JSON.parse(readFileSync(join(REPLAY_DIR, '02.json'), 'utf8')).recipe;
});

test('AC-G6-2: /app draws the home screen with the last run, its Run button starts a run, the Studio is one link away', async ({ page }) => {
    // What `flow pack` writes into the packed workspace, and a completed run whose state holds the listed rows.
    mkdirSync(join(server.workspace, '.flow-studio', 'app'), { recursive: true });
    writeFileSync(join(server.workspace, '.flow-studio', 'app', 'home.json'), JSON.stringify({ recipe: homeRecipe }));
    const first = await call<{ run: Run }>(server, 'POST', '/api/runs', { graph: HOME_APP, input: { topic: 'birds' } });
    expect(first.status).toBe(202);
    await waitFor(first.json.run.id, ['completed']);
    const runFile = join(server.workspace, '.flow-studio', 'runs', `${first.json.run.id}.json`);
    const record = JSON.parse(readFileSync(runFile, 'utf8'));
    record.result.finalContext.items = [{ title: 'Heron', seen: 2 }, { title: 'Kestrel', seen: 1 }];
    writeFileSync(runFile, JSON.stringify(record));

    await page.goto(server.studioUrl('/app'));
    const screen = page.getByTestId('screen-app');
    await expect(screen.getByRole('heading', { name: 'Home app', level: 1 })).toBeVisible();
    const scope = screen.locator('[data-jgenui]').first();
    await expect(scope.getByRole('heading', { name: 'Field notes today' })).toBeVisible();
    await expect(scope.getByRole('cell', { name: 'Heron' })).toBeVisible();
    await expect(scope.getByRole('cell', { name: 'Kestrel' })).toBeVisible();
    await expect(screen.locator('[data-jgenui] [data-jgenui]')).toHaveCount(0);
    await expect(scope.getByTestId('app-run')).toHaveCount(0);
    await expect(page.getByTestId('app-status')).toContainText('Last run finished');

    const before = (await call<{ runs: Run[] }>(server, 'GET', '/api/runs')).json.runs.length;
    await scope.getByRole('textbox', { name: 'Topic' }).fill('owls');
    await page.getByTestId('app-run').click();
    await expect(page.getByTestId('app-status')).toHaveAttribute('data-status', 'completed', { timeout: 20_000 });
    await expect(page.getByTestId('app-status')).toHaveText('Run completed');
    const runs = (await call<{ runs: Array<Run & { input: Record<string, unknown> }> }>(server, 'GET', '/api/runs')).json.runs;
    expect(runs.length).toBe(before + 1);
    expect(runs.some(run => run.input.topic === 'owls' && run.input.limit === 5)).toBe(true);

    await page.getByTestId('app-open-studio').click();
    await expect(page).toHaveURL(/\/\?token=/);
    await expect(page.getByTestId('screen-home')).toBeVisible();
});

test('AC-G6-3: without ?theme=, /app and /dialog follow the system color scheme in the Studio theme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(server.studioUrl('/app'));
    const root = '[data-testid="screen-app"] [data-jgenui]';
    await expect(page.locator(root).first()).toHaveAttribute('data-jgenui-mode', 'light');
    const light = await scopeTokens(page, root);
    expect(light.studio).toBe('light');
    expect(light.background).toBe(light.panel);

    // The long-lived app page follows a change of the system's mode while open.
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator(root).first()).toHaveAttribute('data-jgenui-mode', 'dark');
    const dark = await scopeTokens(page, root);
    expect(dark.studio).toBe('dark');
    expect(dark.background).toBe(dark.panel);
    expect(dark.panel).not.toBe(light.panel);

    const asked = await call<{ run: Run }>(server, 'POST', '/api/runs', { graph: ASK, input: {}, simulate: true });
    expect(asked.status).toBe(202);
    await waitFor(asked.json.run.id, ['waiting']);
    for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(server.studioUrl(`/dialog/${asked.json.run.id}`));
        const scope = '[data-testid="dialog-view"] [data-jgenui]';
        await expect(page.locator(scope).first()).toHaveAttribute('data-jgenui-mode', scheme);
        const seen = await scopeTokens(page, scope);
        expect(seen.studio).toBe(scheme);
        expect(seen.background).toBe(seen.panel);
    }
});
