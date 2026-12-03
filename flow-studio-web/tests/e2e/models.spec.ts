/**
 * Slice W6: Models and runners (provider catalog, connect by API key, profiles and presets, channel settings), the
 * vault and the connectors screen, against `flow serve --simulate` with a fake provider catalog (a local HTTP server
 * given as FLOW_MODELS_URL) and a temporary Flow config folder. Every key and token here is fake.
 */
import AxeBuilder from '@axe-core/playwright';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, startFlowServer, test as base, type FlowServer } from './fixtures';

const FAKE_API_KEY = 'fake-provider-key-0123456789';
const FAKE_BOT_TOKEN = 'fake-bot-token-9876543210';
const FAKE_SECRET_VALUE = 'fake-vault-value-555';

/** The catalog in the shape of models.dev (`{ <provider>: { id, name, env, api, models } }`). */
const FAKE_CATALOG = {
    fakeai: {
        id: 'fakeai',
        name: 'FakeAI',
        env: ['FLOW_E2E_FAKEAI_KEY'],
        api: 'https://fakeai.invalid/v1',
        models: {
            'fake-mini': { id: 'fake-mini', name: 'Fake Mini', tool_call: true, reasoning: true, limit: { context: 128000, output: 8000 }, cost: { input: 0.5, output: 1.5 } },
            'fake-large': { id: 'fake-large', name: 'Fake Large', limit: { context: 1000000, output: 32000 }, cost: { input: 3, output: 15 } }
        }
    },
    acme: {
        id: 'acme',
        name: 'Ácme Labs',
        env: ['FLOW_E2E_ACME_KEY'],
        api: 'https://acme.invalid/v1',
        models: { 'acme-codigo': { id: 'acme-codigo', name: 'Acme Código', limit: { context: 32000 }, cost: { input: 0, output: 0 } } }
    }
};

interface ModelsServer extends FlowServer {
    configDir: string;
    api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T>;
}

async function startCatalogServer(): Promise<{ url: string; server: Server }> {
    const server = createServer((request, response) => {
        response.writeHead(request.url === '/api.json' ? 200 : 404, { 'Content-Type': 'application/json' });
        response.end(request.url === '/api.json' ? JSON.stringify(FAKE_CATALOG) : '{}');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    return { url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api.json`, server };
}

const test = base.extend<object, { modelsServer: ModelsServer }>({
    modelsServer: [
        async ({}, use) => {
            const catalog = await startCatalogServer();
            // PATH holds only Node's folder, so the provider broker finds no CyberVinci/OpenCode host to start or sign
            // out of: disconnecting must touch the temporary vault alone.
            const nodeDir = dirname(process.execPath);
            const { server, stop } = await startFlowServer({ env: { FLOW_MODELS_URL: catalog.url, PATH: nodeDir, Path: nodeDir } });
            const configDir = join(server.workspace, '.flow-config');
            const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
                const response = await fetch(`${server.baseUrl}${path}`, {
                    method,
                    headers: { 'x-flow-studio-token': server.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                    body: body === undefined ? undefined : JSON.stringify(body)
                });
                return (await response.json()) as T;
            };
            await use({ ...server, configDir, api });
            await stop();
            await new Promise(done => catalog.server.close(done));
        },
        { scope: 'worker' }
    ]
});

async function openModels(page: Page, server: FlowServer, tab = 'providers') {
    await page.goto(server.studioUrl(`/models?tab=${tab}`));
    await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
    await expect(page.getByTestId('screen-models')).toBeVisible();
}

/** Every file under the Flow config folder, as text, to prove a secret never lands there in clear. */
function configText(dir: string): string {
    if (!existsSync(dir)) return '';
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => readFileSync(join(entry.parentPath, entry.name)).toString('latin1'))
        .join('\n');
}

async function expectNoAxeViolations(page: Page) {
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html).join(' | ')}`)).toEqual([]);
}

test.describe.configure({ mode: 'serial' });

test.describe('Models and runners, vault and connectors (W6)', () => {
    test('AC-W6-1: lists providers, stores an API key in the vault and creates a profile', async ({ page, modelsServer }, testInfo) => {
        await openModels(page, modelsServer);
        const panel = page.getByTestId('providers-panel');
        await expect(panel.getByTestId('provider-fakeai')).toBeVisible();
        await expect(panel.getByTestId('provider-acme')).toBeVisible();

        // Search is accent-insensitive and reaches models too.
        await panel.getByTestId('provider-search').fill('codigo');
        await expect(panel.getByTestId('provider-acme')).toBeVisible();
        await expect(panel.getByTestId('provider-fakeai')).toHaveCount(0);
        await expect(panel.getByTestId('model-acme-codigo')).toBeVisible();
        await panel.getByTestId('provider-search').fill('');

        await panel.getByTestId('provider-fakeai').click();
        await expect(panel.getByTestId('provider-status')).toHaveText('Not connected');
        await expect(panel.getByTestId('use-model-fake-mini')).toBeDisabled();

        await panel.getByTestId('provider-connect').click();
        const sheet = page.getByTestId('connect-sheet');
        await expect(sheet).toBeVisible();
        await expect(sheet.getByTestId('connect-api-key')).toHaveAttribute('type', 'password');
        await sheet.getByTestId('connect-api-key').fill(FAKE_API_KEY);
        await sheet.getByTestId('connect-submit').click();
        await expect(sheet).toBeHidden();
        await expect(panel.getByTestId('provider-status')).toHaveText('Connected');
        await expect(panel.getByTestId('providers-notice')).toContainText('FakeAI is connected');

        // The key is in the vault, encrypted: the server reports the provider connected and no file holds it in clear.
        const catalog = await modelsServer.api<{ connected: string[] }>('GET', '/api/providers');
        expect(catalog.connected).toContain('fakeai');
        expect(existsSync(join(modelsServer.configDir, 'credentials.key'))).toBe(true);
        expect(configText(modelsServer.configDir)).not.toContain(FAKE_API_KEY);
        expect(await page.content()).not.toContain(FAKE_API_KEY);

        await panel.getByTestId('use-model-fake-mini').click();
        await expect(panel.getByTestId('providers-notice')).toContainText('FakeAI · Fake Mini');
        await expect(panel.getByTestId('use-model-fake-mini')).toHaveText('Profile added');
        const { profiles } = await modelsServer.api<{ profiles: Array<{ id: string; providerId: string; modelId: string }> }>('GET', '/api/profiles');
        expect(profiles).toContainEqual(expect.objectContaining({ id: 'fakeai/fake-mini', providerId: 'fakeai', modelId: 'fakeai/fake-mini' }));

        await page.getByTestId('models-tab-profiles').click();
        await expect(page.getByTestId('profile-row-fakeai/fake-mini')).toBeVisible();
        await testInfo.attach('models-providers', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    });

    test('refreshes the catalog and disconnects with confirmation', async ({ page, modelsServer }) => {
        await openModels(page, modelsServer);
        const panel = page.getByTestId('providers-panel');
        await panel.getByTestId('providers-refresh').click();
        await expect(panel.getByTestId('provider-fakeai')).toBeVisible();
        await panel.getByTestId('provider-fakeai').click();
        await expect(panel.getByTestId('provider-status')).toHaveText('Connected');

        await panel.getByTestId('provider-disconnect').click();
        const confirm = page.getByTestId('disconnect-confirm');
        await expect(confirm).toBeVisible();
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirm).toBeHidden();
        await expect(panel.getByTestId('provider-status')).toHaveText('Connected');

        await panel.getByTestId('provider-disconnect').click();
        await page.getByTestId('disconnect-confirm').getByRole('button', { name: 'Disconnect' }).click();
        await expect(panel.getByTestId('provider-status')).toHaveText('Not connected');
        expect((await modelsServer.api<{ connected: string[] }>('GET', '/api/providers')).connected).not.toContain('fakeai');
    });

    test('edits profiles: presets, every field, edit and delete', async ({ page, modelsServer }) => {
        await openModels(page, modelsServer, 'profiles');
        const panel = page.getByTestId('profiles-panel');
        await expect(panel.getByTestId('profiles-table')).toBeVisible();

        for (const [preset, id] of [['codex', 'codex-default'], ['cybervinci', 'cybervinci-default'], ['opencode', 'opencode-default']]) {
            await panel.getByTestId(`preset-${preset}`).click();
            await expect(panel.getByTestId('profile-id')).toHaveValue(id);
            await expect(panel.getByTestId('profile-runner')).toHaveValue(preset);
            await expect(panel.getByTestId('profile-model')).toHaveValue('default');
        }

        await panel.getByTestId('preset-codex').click();
        await panel.getByTestId('profile-name').fill('Codex for reviews');
        await panel.getByTestId('profile-reasoning').selectOption('xhigh');
        await panel.getByTestId('profile-tier').selectOption('flex');
        await panel.getByTestId('profile-tags').fill('review, coding');
        await panel.getByTestId('profile-command').fill('node adapters/codex-runner.js');
        await panel.getByText('Costs, limits and capabilities').click();
        await panel.getByTestId('profile-contextWindow').fill('200000');
        await panel.getByTestId('profile-maxOutputTokens').fill('16000');
        await panel.getByTestId('profile-costPerMTokPrompt').fill('1.25');
        await panel.getByTestId('profile-costPerMTokOutput').fill('10');
        await panel.getByTestId('profile-save').click();
        await expect(panel.getByTestId('profiles-notice')).toContainText('saved');
        await expect(panel.getByTestId('profile-row-codex-default')).toContainText('Codex for reviews');

        const saved = (await modelsServer.api<{ profiles: Array<Record<string, unknown>> }>('GET', '/api/profiles')).profiles.find(item => item.id === 'codex-default');
        expect(saved).toMatchObject({
            name: 'Codex for reviews', providerId: 'codex', modelId: 'default', runnerId: 'codex', reasonDefault: 'xhigh', serviceTierDefault: 'flex',
            tags: ['review', 'coding'], command: 'node adapters/codex-runner.js', contextWindow: 200000, maxOutputTokens: 16000, costPerMTokPrompt: 1.25, costPerMTokOutput: 10
        });

        await panel.getByTestId('profile-row-codex-default').getByRole('button', { name: /^Edit/ }).click();
        await expect(panel.getByTestId('profile-name')).toHaveValue('Codex for reviews');
        await panel.getByTestId('profile-name').fill('Codex renamed');
        await panel.getByTestId('profile-save').click();
        await expect(panel.getByTestId('profile-row-codex-default')).toContainText('Codex renamed');

        // Required fields are checked before anything is sent.
        await panel.getByTestId('profile-id').fill('');
        await panel.getByTestId('profile-save').click();
        await expect(panel.getByTestId('profiles-notice')).toHaveText('Id, provider and model are required.');

        await panel.getByTestId('profile-row-codex-default').getByRole('button', { name: /^Delete/ }).click();
        await page.getByTestId('profile-delete-confirm').getByRole('button', { name: 'Delete' }).click();
        await expect(panel.getByTestId('profile-row-codex-default')).toHaveCount(0);
        expect((await modelsServer.api<{ profiles: Array<{ id: string }> }>('GET', '/api/profiles')).profiles.map(item => item.id)).not.toContain('codex-default');
    });

    test('saves Telegram and e-mail channel settings with secrets written to the vault only', async ({ page, modelsServer }, testInfo) => {
        await openModels(page, modelsServer, 'channels');
        const panel = page.getByTestId('channels-panel');
        await panel.getByTestId('channel-telegram').getByRole('switch').click();
        await expect(panel.getByTestId('telegram-bot-secret')).toHaveValue('telegram-bot-token');
        await panel.getByTestId('telegram-bot-token').fill(FAKE_BOT_TOKEN);
        await panel.getByTestId('telegram-chat-id').fill('123456789');

        await panel.getByTestId('channel-smtp').getByRole('switch', { name: 'Use e-mail' }).click();
        await panel.getByTestId('smtp-host').fill('smtp.example.invalid');
        await panel.getByTestId('smtp-port').fill('2525');
        await panel.getByTestId('smtp-from').fill('flow@example.invalid');
        await panel.getByTestId('channels-save').click();
        await expect(panel.getByTestId('channels-notice')).toHaveText('Channel settings saved.');
        await expect(panel.getByTestId('telegram-secret-state')).toHaveText('Stored in the vault');
        await expect(panel.getByTestId('telegram-bot-token')).toHaveValue('');

        const { channels } = await modelsServer.api<{ channels: Record<string, Record<string, unknown> | null> }>('GET', '/api/settings/channels');
        expect(channels.telegram).toMatchObject({ botSecret: 'telegram-bot-token', chatId: '123456789', botSecretPresent: true });
        expect(channels.smtp).toMatchObject({ host: 'smtp.example.invalid', port: 2525, from: 'flow@example.invalid', secure: false });
        const settings = readFileSync(join(modelsServer.workspace, '.flow-studio', 'settings.json'), 'utf8');
        expect(settings).not.toContain(FAKE_BOT_TOKEN);
        expect(configText(modelsServer.configDir)).not.toContain(FAKE_BOT_TOKEN);
        expect(JSON.stringify(await modelsServer.api('GET', '/api/secrets'))).not.toContain(FAKE_BOT_TOKEN);

        await page.reload();
        await expect(page.getByTestId('telegram-chat-id')).toHaveValue('123456789');
        await expect(page.getByTestId('smtp-port')).toHaveValue('2525');
        expect(await page.content()).not.toContain(FAKE_BOT_TOKEN);
        await testInfo.attach('models-channels', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });

        // Turning a channel off removes its section.
        await page.getByTestId('channel-smtp').getByRole('switch', { name: 'Use e-mail' }).click();
        await page.getByTestId('channels-save').click();
        await expect(page.getByTestId('channels-notice')).toHaveText('Channel settings saved.');
        expect((await modelsServer.api<{ channels: Record<string, unknown> }>('GET', '/api/settings/channels')).channels.smtp).toBeNull();
    });

    test('the vault writes secrets without reading them back and deletes them', async ({ page, modelsServer }, testInfo) => {
        await page.goto(modelsServer.studioUrl('/vault'));
        const panel = page.getByTestId('vault-panel');
        await expect(panel.getByTestId('secret-row-telegram-bot-token')).toBeVisible();

        await panel.getByTestId('vault-name').fill('bad name!');
        await panel.getByTestId('vault-value').fill(FAKE_SECRET_VALUE);
        await panel.getByTestId('vault-save').click();
        await expect(panel.getByText('Use only letters, digits')).toBeVisible();

        await panel.getByTestId('vault-name').fill('e2e-api-token');
        await panel.getByTestId('vault-save').click();
        await expect(panel.getByTestId('vault-notice')).toHaveText('"e2e-api-token" was saved in the vault.');
        await expect(panel.getByTestId('secret-row-e2e-api-token')).toContainText('Stored');
        await expect(panel.getByTestId('vault-value')).toHaveValue('');
        expect(await page.content()).not.toContain(FAKE_SECRET_VALUE);
        expect(configText(modelsServer.configDir)).not.toContain(FAKE_SECRET_VALUE);
        await testInfo.attach('vault', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });

        await panel.getByTestId('secret-row-e2e-api-token').getByRole('button', { name: /^Delete/ }).click();
        await page.getByTestId('secret-delete-confirm').getByRole('button', { name: 'Delete' }).click();
        await expect(panel.getByTestId('secret-row-e2e-api-token')).toHaveCount(0);
        const { secrets } = await modelsServer.api<{ secrets: Array<{ name: string }> }>('GET', '/api/secrets');
        expect(secrets.map(item => item.name)).not.toContain('e2e-api-token');
    });

    test('connectors show the exact command before adding one', async ({ page, modelsServer }, testInfo) => {
        const before = await modelsServer.api<{ catalog: Array<{ id: string; name?: string; commandLine: string; added: boolean }> }>('GET', '/api/connectors');
        const entry = before.catalog.find(item => !item.added);
        expect(entry).toBeDefined();
        if (!entry) return;

        await page.goto(modelsServer.studioUrl('/connectors'));
        const screen = page.getByTestId('screen-connectors');
        await expect(screen.getByTestId('connectors-installed-empty')).toBeVisible();
        const card = screen.getByTestId(`catalog-${entry.id}`);
        await expect(card).toContainText(entry.commandLine);

        await card.getByTestId(`add-${entry.id}`).click();
        const confirm = page.getByTestId('connector-confirm');
        await expect(confirm).toBeVisible();
        await expect(confirm.getByRole('region')).toHaveText(entry.commandLine);
        await confirm.getByRole('button', { name: 'Cancel' }).click();
        await expect(confirm).toBeHidden();
        expect((await modelsServer.api<{ servers: unknown[] }>('GET', '/api/connectors')).servers).toEqual([]);

        await card.getByTestId(`add-${entry.id}`).click();
        await page.getByTestId('connector-confirm-add').click();
        await expect(page.getByTestId('connector-confirm')).toBeHidden();
        await expect(screen.getByTestId('connectors-notice')).toContainText('was added');
        await expect(screen.getByTestId(`server-${entry.id}`)).toContainText(entry.commandLine);
        await expect(card).toContainText('Added');
        const after = await modelsServer.api<{ servers: Array<{ id: string; command: string }> }>('GET', '/api/connectors');
        expect(after.servers).toContainEqual(expect.objectContaining({ id: entry.id, command: entry.commandLine }));
        await testInfo.attach('connectors', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    });

    test('has no accessibility violations and renders in Portuguese', async ({ page, modelsServer }) => {
        for (const [path, id] of [['/models?theme=dark', 'models'], ['/models?tab=profiles&theme=light', 'models'], ['/models?tab=channels&theme=dark', 'models'], ['/vault?theme=light', 'vault'], ['/connectors?theme=dark', 'connectors']]) {
            await page.goto(modelsServer.studioUrl(path));
            await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
            await expect(page.getByTestId(`screen-${id}`)).toBeVisible();
            await expect(page.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
            await expectNoAxeViolations(page);
        }

        await page.goto(modelsServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
        await page.goto(modelsServer.studioUrl('/models'));
        await expect(page.getByTestId('models-tab-providers')).toHaveText('Provedores');
        await expect(page.getByTestId('models-tab-channels')).toHaveText('Canais');
        await page.goto(modelsServer.studioUrl('/connectors'));
        await expect(page.getByRole('heading', { name: 'Catálogo' })).toBeVisible();
        await page.goto(modelsServer.studioUrl('/vault'));
        await expect(page.getByRole('heading', { name: 'Salvar um segredo' })).toBeVisible();
    });
});
