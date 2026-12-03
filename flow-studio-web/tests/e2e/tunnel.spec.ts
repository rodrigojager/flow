/**
 * "Receive from the internet" (slice K2): the card with neither way (the two ways explained, the sign-up link), then
 * with a fake ngrok agent first on the PATH of `flow serve` and of the daemon: the agent and its version, turning the
 * tunnel on, the copy buttons of the public address and of the webhook address, and the card in pt-BR.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CLI_ROOT = resolve(HERE, '../../../flow-studio-cli');
const CLI_ENTRY = join(CLI_ROOT, 'lib', 'index.js');
const FAKE_NGROK = join(CLI_ROOT, 'test', 'helpers', 'fake-ngrok.js');
const { installFakeAgent, FAKE_VERSION } = createRequire(import.meta.url)(FAKE_NGROK) as { installFakeAgent(dir: string): Promise<string>; FAKE_VERSION: string };

const HOOK_TOKEN = 'k2-e2e-hook-token';
const GRAPH_FILE = 'hooks.graph.json';
const GRAPH = {
    format: 'flow', id: 'hooks', name: 'Hooks', start: 'entry',
    nodes: [{ id: 'entry', type: 'input', label: 'Entry', next: 'end' }, { id: 'end', type: 'end', label: 'End' }],
    edges: [], budget: { maxSteps: 20, maxDurationMs: 10_000 },
    triggers: [{ id: 'hook-1', kind: 'webhook', enabled: true, overlap: 'queue', mode: 'simulate', webhook: { secret: 'HOOK_TOKEN', check: 'token' } }]
};

interface Setup {
    server: FlowServer;
    env: NodeJS.ProcessEnv;
    stop(): Promise<void>;
}

/** An environment where only the given folders hold an agent: Node, the system folder, empty install folders. */
function isolatedEnv(scratch: string, agentDir?: string): Record<string, string> {
    const empty = join(scratch, 'empty');
    mkdirSync(empty, { recursive: true });
    const system = process.env.SystemRoot ? [join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin'];
    const pathValue = [...(agentDir ? [agentDir] : []), dirname(process.execPath), ...system].join(delimiter);
    // Windows matches variable names without case: both spellings carry the same PATH.
    return { PATH: pathValue, Path: pathValue, LOCALAPPDATA: empty, USERPROFILE: empty, ProgramData: empty, FLOW_TEST_HOOKS: '1', FLOW_TEST_NGROK_SDK: FAKE_NGROK, K2_HOOK: HOOK_TOKEN };
}

async function setup(withAgent: boolean): Promise<Setup> {
    const scratch = mkdtempSync(join(tmpdir(), 'flow-tunnel-e2e-'));
    const agentDir = withAgent ? join(scratch, 'agent') : undefined;
    if (agentDir) await installFakeAgent(agentDir);
    const extra = isolatedEnv(scratch, agentDir);
    const { server, stop: stopServer } = await startFlowServer({ env: extra });
    const env = { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_NOTIFY_TOAST: '0', FLOW_CONFIG_DIR: join(server.workspace, '.flow-config'), ...extra };
    writeFileSync(join(server.workspace, GRAPH_FILE), JSON.stringify(GRAPH, null, 2));
    const cli = (args: string[]) => execFileSync(process.execPath, [CLI_ENTRY, ...args], { cwd: server.workspace, env, encoding: 'utf8', windowsHide: true });
    cli(['secrets', 'set', 'HOOK_TOKEN', '--value-env', 'K2_HOOK']);
    cli(['daemon', 'register', server.workspace]);
    mkdirSync(join(server.workspace, '.flow-config'), { recursive: true });
    writeFileSync(join(server.workspace, '.flow-config', 'daemon-settings.json'), JSON.stringify({ webhookPort: 0, tunnel: { enabled: false } }));
    let daemon: ChildProcess | undefined;
    if (withAgent) {
        daemon = spawn(process.execPath, [CLI_ENTRY, 'daemon', 'run'], { cwd: server.workspace, env, stdio: 'ignore', windowsHide: true });
        await expect.poll(() => {
            try {
                const status = JSON.parse(cli(['daemon', 'status', '--json'])) as { running?: boolean };
                return status.running === true;
            } catch {
                return false;
            }
        }, { timeout: 20_000 }).toBe(true);
    }
    return {
        server,
        env,
        async stop() {
            if (daemon && daemon.exitCode === null) {
                const exited = once(daemon, 'exit').catch(() => undefined);
                try {
                    const info = JSON.parse(readFileSync(join(server.workspace, '.flow-config', 'daemon-control.json'), 'utf8')) as { endpoint: string; token: string };
                    await fetch(`${info.endpoint}/stop`, { method: 'POST', headers: { 'x-flow-daemon-token': info.token } });
                } catch {
                    daemon.kill();
                }
                await Promise.race([exited, new Promise(done => setTimeout(done, 5000))]);
                if (daemon.exitCode === null) daemon.kill();
            }
            await stopServer();
            rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    };
}

test.describe.configure({ mode: 'serial' });

test.describe('Receive from the internet', () => {
    test('with neither way, the card explains both and links to the sign-up page', async ({ page }) => {
        const context = await setup(false);
        try {
            await page.goto(context.server.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}`));
            const card = page.getByTestId('internet-card');
            await expect(card).toBeVisible();
            await expect(card.getByRole('heading', { level: 2 })).toHaveText('Receive from the internet');
            await expect(page.getByTestId('tunnel-agent')).toHaveAttribute('data-found', 'false');
            await expect(page.getByTestId('tunnel-token-state')).toHaveText('Not in the vault');
            await expect(page.getByTestId('tunnel-neither')).toBeVisible();
            await expect(page.getByTestId('tunnel-signup')).toHaveAttribute('href', 'https://dashboard.ngrok.com/signup');
            await expect(page.getByTestId('tunnel-token')).toBeVisible();
            await expect(page.getByTestId('tunnel-switch')).toHaveCount(0);
            await expect(page.getByTestId('tunnel-free-plan')).toBeVisible();
        } finally {
            await context.stop();
        }
    });

    test.describe('with the agent', () => {
        test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

        test('the card finds the agent, opens the tunnel, copies the addresses and speaks pt-BR', async ({ page }) => {
            test.setTimeout(90_000);
            const context = await setup(true);
            try {
                const triggersUrl = context.server.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}`);
                await page.goto(triggersUrl);
                const card = page.getByTestId('internet-card');
                await expect(page.getByTestId('tunnel-agent')).toHaveText(`Installed, version ${FAKE_VERSION}`);
                await expect(page.getByTestId('tunnel-neither')).toHaveCount(0);
                await expect(page.getByTestId('tunnel-state')).toHaveText('Off');

                await card.getByRole('switch', { name: 'Public address' }).click();
                await expect(page.getByTestId('tunnel-state')).toHaveText('On', { timeout: 30_000 });
                const publicUrl = (await page.getByTestId('tunnel-public-url').textContent()) ?? '';
                expect(publicUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

                await page.getByTestId('tunnel-public-url-copy').click();
                await expect(page.getByTestId('tunnel-public-url-copy')).toHaveText('Copied');
                expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(publicUrl);

                await page.getByTestId('tunnel-webhook-url-hook-1-copy').click();
                const hookUrl = await page.evaluate(() => navigator.clipboard.readText());
                expect(hookUrl.startsWith(`${publicUrl}/hooks/`)).toBe(true);
                expect(hookUrl.endsWith('/hooks/hook-1')).toBe(true);
                await expect(page.getByTestId('tunnel-webhook-url-hook-1')).toHaveText(hookUrl);
                // The copied address reaches the webhook through the tunnel.
                const answer = await fetch(hookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Flow-Token': HOOK_TOKEN }, body: '{}' });
                expect(answer.status).toBe(202);

                await page.goto(context.server.studioUrl('/settings'));
                await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
                await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
                await page.goto(triggersUrl);
                await expect(card.getByRole('heading', { level: 2 })).toHaveText('Receber da internet');
                await expect(page.getByTestId('tunnel-state')).toHaveText('Ligado');
                await expect(page.getByTestId('tunnel-agent')).toHaveText(`Instalado, versão ${FAKE_VERSION}`);
                await expect(page.getByTestId('tunnel-public-url-copy')).toHaveText('Copiar');

                await card.getByRole('switch', { name: 'Endereço público' }).click();
                await expect(page.getByTestId('tunnel-state')).toHaveText('Desligado', { timeout: 30_000 });
            } finally {
                await context.stop();
            }
        });
    });
});
