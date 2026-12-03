/**
 * AC-L1-4: the Studio sends its language with every request, so a server validation error appears in the Studio's
 * language even when the server runs in another one.
 */
import type { Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

const START_MISSING = {
    en: 'The start node "missing-node" does not exist.',
    pt: 'O nó inicial "missing-node" não existe.'
};

let server: FlowServer;
let stopServer: () => Promise<void>;

test.beforeAll(async () => {
    const started = await startFlowServer({ env: { FLOW_LOCALE: 'pt-BR' } });
    server = started.server;
    stopServer = started.stop;
});

test.afterAll(async () => {
    await stopServer?.();
});

async function writeBrokenGraph(page: Page) {
    const headers = { 'x-flow-studio-token': server.token };
    const template = await (await page.request.get(`${server.baseUrl}/api/template?name=Language`, { headers })).json();
    expect((await page.request.post(`${server.baseUrl}/api/graph`, { headers, data: { graph: template } })).status()).toBe(200);
    const file = join(server.workspace, 'flow.graph.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf-8')), start: 'missing-node' }, null, 2));
}

async function chooseLanguage(page: Page, name: 'English' | 'Português (Brasil)') {
    await page.goto(server.studioUrl('/settings'));
    await page.getByTestId('locale-switch').getByRole('radio', { name }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', name === 'English' ? 'en' : 'pt-BR');
}

async function validateInEditor(page: Page) {
    await page.goto(server.studioUrl('/editor'));
    await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('validate').click();
    const drawer = page.getByTestId('validation-drawer');
    await expect(drawer).toBeVisible();
    return drawer;
}

test('AC-L1-4: a server validation error follows the Studio language, not the server language', async ({ page }) => {
    await writeBrokenGraph(page);

    await chooseLanguage(page, 'English');
    let drawer = await validateInEditor(page);
    await expect(drawer).toContainText(START_MISSING.en);
    await expect(drawer).not.toContainText(START_MISSING.pt);

    await chooseLanguage(page, 'Português (Brasil)');
    drawer = await validateInEditor(page);
    await expect(drawer).toContainText(START_MISSING.pt);
    await expect(drawer).not.toContainText(START_MISSING.en);
});
