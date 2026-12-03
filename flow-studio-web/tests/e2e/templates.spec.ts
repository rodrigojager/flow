/**
 * W3, Templates: AC-W3-1 (both sections, needs badges and graph previews, search, the Preview drawer, "Use template"
 * opens an unsaved draft), AC-W3-2 ("Save as template" from the editor, the template under "My templates", Rename,
 * Delete after a confirmation), AC-W3-3 (Export downloads the package; import by the picker, by a drop and by a link
 * served here over plain http on 127.0.0.1 with FLOW_TEST_HOOKS=1; the inspection before the first use; a refused
 * archive shows its reason), the template's files written when its draft is saved (keep or replace per conflict) and AC-W3-4 (the menu and the title read "Templates" in pt-BR).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

let server: FlowServer;
let stopServer: () => Promise<void>;

test.beforeAll(async () => {
    const started = await startFlowServer({ env: { FLOW_TEST_HOOKS: '1' } });
    server = started.server;
    stopServer = started.stop;
});

test.afterAll(async () => {
    await stopServer?.();
});

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: await response.json() as T };
}

/** A personal template saved through the API from the server's graph. */
async function savedTemplate(name: string): Promise<string> {
    const { json: graphFile } = await api<{ graph: unknown }>('GET', '/api/graph');
    const { status, json } = await api<{ template: { id: string } }>('POST', '/api/templates', { graph: graphFile.graph, name, description: 'Saved by the spec.' });
    expect(status).toBe(201);
    return json.template.id;
}

/** The package of a template, as Export gives it. */
async function packageOf(id: string): Promise<Buffer> {
    const response = await fetch(`${server.baseUrl}/api/templates/${id}/export`, { headers: { 'x-flow-studio-token': server.token } });
    expect(response.status).toBe(200);
    return Buffer.from(await response.arrayBuffer());
}

async function openTemplates(page: Page): Promise<void> {
    await page.goto(server.studioUrl('/templates'));
    await expect(page.getByTestId('templates-shipped')).toBeVisible();
}

test.describe('Templates screen', () => {
    test('shows both sections with needs and previews, searches, previews and uses a template', async ({ page }) => {
        await openTemplates(page);
        const shipped = page.getByTestId('templates-shipped');
        await expect(shipped.getByRole('listitem').filter({ has: page.getByRole('heading') })).toHaveCount(3);
        await expect(page.getByRole('heading', { name: 'Shipped with Flow' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'My templates' })).toBeVisible();

        const news = page.getByTestId('template-card-news-monitor');
        await expect(news.getByTestId('template-needs')).toContainText('Schedule');
        await expect(news.getByTestId('template-graph')).toBeVisible();
        await expect(news).toContainText('Shipped with Flow');
        await expect(page.getByText('Any flow can be saved as a template')).toBeVisible();

        await page.getByTestId('templates-search').fill('pdf');
        await expect(page.getByTestId('template-card-pdf-study-notes')).toBeVisible();
        await expect(news).toHaveCount(0);
        await page.getByTestId('templates-search').fill('zzz-nothing');
        await expect(page.getByTestId('templates-no-result')).toBeVisible();
        await page.getByTestId('templates-search').fill('');

        await page.getByRole('button', { name: 'Preview News monitor' }).click();
        const drawer = page.getByTestId('template-preview');
        await expect(drawer).toBeVisible();
        await expect(drawer).toContainText('What it asks on the first run');
        await expect(drawer.getByTestId('template-graph')).toBeVisible();
        await expect(drawer.getByTestId('template-inspection')).toBeVisible();
        await expect(drawer.getByTestId('inspection-hosts')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(drawer).toHaveCount(0);

        await page.getByRole('button', { name: 'Preview News monitor' }).click();
        await drawer.getByTestId('template-preview-use').click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await expect(page.getByTestId('draft-review')).toBeVisible();
        await expect(page.getByTestId('editor-graph-name')).toHaveText('News monitor');

        await openTemplates(page);
        await page.getByRole('button', { name: 'Use template PDF study notes' }).click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        await expect(page.getByTestId('draft-review')).toBeVisible();
    });

    test('saves a flow as a template from the editor, renames and deletes it', async ({ page }) => {
        await page.goto(server.studioUrl('/editor'));
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await page.getByTestId('save-as-template').click();
        const dialog = page.getByTestId('save-template-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('save-template-files')).toBeVisible();
        await dialog.getByTestId('save-template-name').fill('Weekly digest');
        await dialog.getByTestId('save-template-description').fill('Sums up the week.');
        await dialog.getByTestId('save-template-tags').fill('digest, weekly');
        await dialog.getByTestId('save-template-icons').getByRole('button', { name: 'wallet' }).click();
        await dialog.getByTestId('save-template-submit').click();
        await expect(dialog.getByTestId('save-template-done')).toContainText('Weekly digest');
        await dialog.getByTestId('save-template-open-library').click();

        await expect(page).toHaveURL(/\/templates/);
        const mine = page.getByTestId('templates-mine');
        const card = mine.getByRole('listitem').filter({ hasText: 'Weekly digest' });
        await expect(card).toBeVisible();
        await expect(card).toContainText('Sums up the week.');
        await expect(card.getByTestId('template-graph')).toBeVisible();

        await card.getByRole('button', { name: 'More actions for Weekly digest' }).click();
        await card.getByRole('menuitem', { name: 'Rename' }).click();
        await card.getByRole('textbox', { name: 'New name' }).fill('Monthly digest');
        await card.getByTestId('template-rename').getByRole('button', { name: 'Rename' }).click();
        const renamed = mine.getByRole('listitem').filter({ hasText: 'Monthly digest' });
        await expect(renamed).toBeVisible();
        await expect(page.getByTestId('templates-notice')).toContainText('Monthly digest');

        await renamed.getByRole('button', { name: 'More actions for Monthly digest' }).click();
        await renamed.getByRole('menuitem', { name: 'Delete' }).click();
        const confirm = renamed.getByTestId('template-delete-confirm');
        await expect(confirm).toBeVisible();
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(renamed).toBeVisible();
        await renamed.getByRole('button', { name: 'More actions for Monthly digest' }).click();
        await renamed.getByRole('menuitem', { name: 'Delete' }).click();
        await renamed.getByTestId('template-delete-confirm').getByRole('button', { name: 'Delete' }).click();
        await expect(page.getByTestId('templates-notice')).toContainText('was deleted');
        await expect(mine.getByRole('listitem').filter({ hasText: 'Monthly digest' })).toHaveCount(0);
    });

    test('exports a package and imports it by the picker, a drop and a link, with the inspection first', async ({ page }) => {
        const id = await savedTemplate('Shared notes');
        await openTemplates(page);
        const card = page.getByTestId(`template-card-${id}`);
        await card.getByRole('button', { name: 'More actions for Shared notes' }).click();
        const downloading = page.waitForEvent('download');
        await card.getByRole('menuitem', { name: 'Export' }).click();
        const download = await downloading;
        expect(download.suggestedFilename()).toBe(`${id}.flow-template.zip`);
        const exported = readFileSync(await download.path());
        expect(exported.subarray(0, 2).toString('latin1')).toBe('PK');

        const shippedNews = page.getByTestId('template-card-news-monitor');
        await shippedNews.getByRole('button', { name: 'More actions for News monitor' }).click();
        await expect(shippedNews.getByRole('menuitem')).toHaveText(['Export']);
        await page.keyboard.press('Escape');

        // By the picker: the inspection opens first and is confirmed before the first use.
        const bytes = await packageOf(id);
        await page.getByTestId('templates-import').click();
        await expect(page.getByTestId('templates-import-panel')).toBeVisible();
        await page.getByTestId('templates-import-input').setInputFiles({ name: 'shared.flow-template.zip', mimeType: 'application/zip', buffer: bytes });
        await expect(page.getByTestId('templates-notice')).toContainText('was imported');
        const drawer = page.getByTestId('template-preview');
        await expect(drawer.getByTestId('template-first-use')).toBeVisible();
        await expect(drawer.getByTestId('template-inspection')).toBeVisible();
        await expect(drawer.getByTestId('template-preview-use')).toHaveCount(0);
        await page.keyboard.press('Escape');
        const imported = page.getByTestId('templates-mine').getByRole('listitem').filter({ hasText: 'Imported from shared.flow-template.zip' });
        await expect(imported).toHaveCount(1);
        await expect(imported).toContainText('Not inspected yet');
        await imported.getByRole('button', { name: 'Use template Shared notes' }).click();
        await expect(drawer.getByTestId('template-first-use')).toBeVisible();
        await drawer.getByTestId('template-confirm-use').click();
        await expect(page).toHaveURL(/\/editor\?draft=1/);
        await expect(page.getByTestId('draft-review')).toBeVisible();

        // By a drop anywhere on the screen.
        await openTemplates(page);
        await page.getByTestId('screen-templates').evaluate((element, data) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(data)], 'dropped.flow-template.zip', { type: 'application/zip' }));
            element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        }, [...bytes]);
        await expect(page.getByTestId('templates-notice')).toContainText('was imported');
        await expect(page.getByTestId('template-preview').getByTestId('template-first-use')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('templates-mine').getByRole('listitem').filter({ hasText: 'Imported from dropped.flow-template.zip' })).toHaveCount(1);

        // By a link served over plain http on 127.0.0.1 (allowed only with FLOW_TEST_HOOKS=1).
        const linkServer: Server = createServer((_request, response) => {
            response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length) });
            response.end(bytes);
        });
        await new Promise<void>(done => linkServer.listen(0, '127.0.0.1', done));
        try {
            const address = linkServer.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            const link = `http://127.0.0.1:${port}/linked.flow-template.zip`;
            await page.getByTestId('templates-import').click();
            await page.getByTestId('templates-import-link').fill(link);
            await page.getByTestId('templates-import-link-submit').click();
            await expect(page.getByTestId('templates-notice')).toContainText('was imported');
            await page.keyboard.press('Escape');
            await expect(page.getByTestId('templates-mine').getByRole('listitem').filter({ hasText: `Imported from ${link}` })).toHaveCount(1);
        } finally {
            await new Promise(done => linkServer.close(done));
        }
    });

    test('writes the files of a used template when its draft is saved, asking keep or replace for each conflict', async ({ page }) => {
        mkdirSync(join(server.workspace, 'notes'), { recursive: true });
        writeFileSync(join(server.workspace, 'notes', 'brief.md'), 'template copy\n');
        const { json: graphFile } = await api<{ graph: unknown }>('GET', '/api/graph');
        const { status, json } = await api<{ template: { id: string } }>('POST', '/api/templates', { graph: graphFile.graph, name: 'With a brief', files: ['notes/brief.md'] });
        expect(status).toBe(201);
        writeFileSync(join(server.workspace, 'notes', 'brief.md'), 'workspace copy\n');

        await openTemplates(page);
        await page.getByTestId(`template-card-${json.template.id}`).getByRole('button', { name: 'Use template With a brief' }).click();
        await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
        await page.getByTestId('save').click();
        const conflicts = page.getByTestId('template-conflicts');
        await expect(conflicts).toContainText('notes/brief.md');
        await conflicts.getByRole('radio', { name: 'Replace' }).click();
        await conflicts.getByTestId('template-conflicts-apply').click();
        await expect(page.getByTestId('editor-status')).toContainText('1 template file was written');
        await expect(conflicts).toHaveCount(0);
        expect(readFileSync(join(server.workspace, 'notes', 'brief.md'), 'utf8')).toBe('template copy\n');
    });

    test('shows the reason of a refused archive in the page', async ({ page }) => {
        await openTemplates(page);
        const before = await page.getByTestId('templates-mine').getByRole('listitem').count().catch(() => 0);
        await page.getByTestId('templates-import').click();
        await page.getByTestId('templates-import-input').setInputFiles({ name: 'broken.flow-template.zip', mimeType: 'application/zip', buffer: Buffer.from('this is not a zip archive') });
        const notice = page.getByTestId('templates-notice');
        await expect(notice).toContainText('The import was refused:');
        await expect(notice).toHaveAttribute('data-tone', 'error');
        await expect(notice).toHaveAttribute('role', 'alert');
        await expect(page.getByTestId('template-preview')).toHaveCount(0);
        expect(await page.getByTestId('templates-mine').getByRole('listitem').count().catch(() => 0)).toBe(before);
    });

    test('reads "Templates" in the menu and the title in Portuguese', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await page.goto(server.studioUrl('/templates'));
        await expect(page.getByTestId('nav-templates')).toHaveText('Templates');
        await expect(page.getByTestId('screen-templates').getByRole('heading', { level: 1 })).toHaveText('Templates');
        await expect(page.getByRole('heading', { name: 'Incluídos no Flow' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Meus templates' })).toBeVisible();
        await expect(page.getByTestId('template-card-news-monitor')).toContainText('Incluído no Flow');
    });
});
