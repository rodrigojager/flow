import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './fixtures';

/** Every screen route of PLAN-studio.md, with the path that opens it and its English and Portuguese titles. */
const SCREENS = [
    { id: 'home', path: '/', en: 'Flows', pt: 'Fluxos', nav: true },
    { id: 'runs', path: '/runs', en: 'Runs', pt: 'Execuções', nav: true },
    { id: 'run', path: '/runs/sample-run', en: 'Run sample-run', pt: 'Execução sample-run', nav: false },
    { id: 'inbox', path: '/inbox', en: 'Needs you', pt: 'Precisa de você', nav: true },
    { id: 'triggers', path: '/schedules', en: 'Schedules', pt: 'Agendamentos', nav: true },
    { id: 'templates', path: '/templates', en: 'Templates', pt: 'Templates', nav: true },
    { id: 'connectors', path: '/connectors', en: 'Connectors', pt: 'Conectores', nav: true },
    { id: 'models', path: '/models', en: 'Models and runners', pt: 'Modelos e executores', nav: true },
    { id: 'vault', path: '/vault', en: 'Vault', pt: 'Cofre', nav: true },
    { id: 'pack', path: '/pack', en: 'Packaged apps', pt: 'Apps empacotados', nav: true },
    { id: 'settings', path: '/settings', en: 'Settings', pt: 'Configurações', nav: true },
    { id: 'editor', path: '/editor', en: 'Editor', pt: 'Editor', nav: false },
    { id: 'dialog', path: '/dialog/sample-run', en: 'Dialog of run sample-run', pt: 'Diálogo da execução sample-run', nav: false }
] as const;

test.describe('Studio shell', () => {
    test('loads with the session token and reaches the API', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
        await expect(page.getByTestId('screen-home')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    });

    test('reports an invalid session without the token', async ({ page, flowServer }) => {
        await page.goto(`${flowServer.baseUrl}/`);
        await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'unauthorized');
    });

    test('the API keeps refusing requests without the token header', async ({ request, flowServer }) => {
        expect((await request.get(`${flowServer.baseUrl}/api/health`)).status()).toBe(401);
        expect((await request.get(`${flowServer.baseUrl}/api/health`, { headers: { 'x-flow-studio-token': flowServer.token } })).status()).toBe(200);
    });

    for (const screen of SCREENS) {
        test(`renders the ${screen.id} screen at ${screen.path}`, async ({ page, flowServer }) => {
            await page.goto(flowServer.studioUrl(screen.path));
            const view = page.getByTestId(`screen-${screen.id}`);
            await expect(view).toBeVisible();
            await expect(view.getByRole('heading', { level: 1 })).toHaveText(screen.en);
        });
    }

    test('navigates between screens without reloading and keeps the token', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
        await page.evaluate(() => { (window as unknown as { marker: boolean }).marker = true; });
        for (const screen of SCREENS.filter(item => item.nav)) {
            await page.getByTestId(`nav-${screen.id}`).click();
            await expect(page.getByTestId(`screen-${screen.id}`)).toBeVisible();
            await expect(page.getByTestId(`nav-${screen.id}`)).toHaveAttribute('aria-current', 'page');
            expect(new URL(page.url()).searchParams.get('token')).toBe(flowServer.token);
        }
        expect(await page.evaluate(() => (window as unknown as { marker?: boolean }).marker)).toBe(true);
        await page.goBack();
        await expect(page.getByTestId('screen-pack')).toBeVisible();
    });

    test('switches between English and Portuguese and remembers the choice', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
        await expect(page.getByTestId('screen-settings').getByRole('heading', { level: 1 })).toHaveText('Configurações');
        await expect(page.getByTestId('nav-home')).toHaveText('Fluxos');
        await expect(page.getByTestId('connection')).toHaveText('Conectado');

        for (const screen of SCREENS) {
            await page.goto(flowServer.studioUrl(screen.path));
            await expect(page.getByTestId(`screen-${screen.id}`).getByRole('heading', { level: 1 })).toHaveText(screen.pt);
        }

        await page.goto(flowServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'English' }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page.getByTestId('nav-home')).toHaveText('Flows');
        await page.reload();
        await expect(page.getByTestId('nav-home')).toHaveText('Flows');
    });

    test('shows a not-found screen for unknown paths', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/no-such-screen'));
        await expect(page.getByTestId('screen-not-found')).toBeVisible();
    });

    test('applies ?theme= and the flow-studio-theme message of the host IDE', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/?theme=light'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        await page.evaluate(() => window.postMessage({ type: 'flow-studio-theme', theme: 'dark', tokens: { '--bg': 'rgb(1, 2, 3)' } }, '*'));
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(1, 2, 3)');
    });

    test('no longer serves the previous Studio', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/legacy'));
        await expect(page.getByTestId('screen-not-found')).toBeVisible();
        await expect(page.getByTestId('nav-legacy')).toHaveCount(0);
        for (const asset of ['/studio.js', '/legacy/studio.js', '/vendor/reactflow.js']) {
            expect((await page.request.get(`${flowServer.baseUrl}${asset}`)).status(), asset).not.toBe(200);
        }
    });

    test('has no accessibility violations on the shell', async ({ page, flowServer }) => {
        for (const [path, id] of [['/?theme=dark', 'home'], ['/?theme=light', 'home'], ['/settings?theme=dark', 'settings'], ['/settings?theme=light', 'settings']]) {
            await page.goto(flowServer.studioUrl(path));
            await expect(page.getByTestId('connection')).toHaveAttribute('data-state', 'connected');
            await expect(page.getByTestId(`screen-${id}`)).toBeVisible();
            const results = await new AxeBuilder({ page }).analyze();
            expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => `${node.html} ${node.failureSummary ?? ''}`).join(' | ')}`)).toEqual([]);
        }
    });

    test('collapses the navigation on narrow windows', async ({ page, flowServer }) => {
        await page.setViewportSize({ width: 520, height: 800 });
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.getByTestId('screen-home')).toBeVisible();
        const nav = await page.getByRole('navigation', { name: 'Main navigation' }).boundingBox();
        expect(nav?.width).toBeLessThanOrEqual(60);
        await page.screenshot({ path: test.info().outputPath('shell-narrow.png') });
    });
});

test.describe('Studio shell in Portuguese', () => {
    test.use({ locale: 'pt-BR' });

    test('follows the browser language when nothing was chosen', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/'));
        await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
        await expect(page.getByTestId('nav-home')).toHaveText('Fluxos');
        await page.screenshot({ path: test.info().outputPath('shell-home-pt-BR.png') });
    });
});
