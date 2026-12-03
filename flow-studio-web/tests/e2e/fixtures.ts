/**
 * Playwright fixtures: one `flow serve --simulate` per worker, on a temporary workspace, serving this package's
 * build (`dist/`, found by the CLI next to the repository). Build first: `npm run build` here and the CLI's `tsc -b`.
 *
 * - `flowServer`: `{ baseUrl, token, workspace, studioUrl(path) }`; `studioUrl` adds the session token query.
 * - Pages open with the browser locale of Playwright's `locale` option (`en-US` in playwright.config.ts).
 */
import { test as base, expect } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PACKAGE_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const CLI_ENTRY = resolve(PACKAGE_ROOT, '../flow-studio-cli/lib/index.js');

export interface FlowServer {
    baseUrl: string;
    token: string;
    workspace: string;
    /** An absolute URL of the Studio with the session token. */
    studioUrl(path?: string): string;
}

async function reservePort(): Promise<number> {
    const probe = createServer();
    await new Promise<void>((done, fail) => {
        probe.once('error', fail);
        probe.listen(0, HOST, done);
    });
    const address = probe.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    await new Promise(done => probe.close(done));
    return port;
}

async function stopChild(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(done => setTimeout(done, 3000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

export interface FlowServerOptions {
    /** Extra environment for `flow serve` (fake provider catalog, ...); it wins over the isolation defaults. */
    env?: Record<string, string>;
}

export async function startFlowServer(options: FlowServerOptions = {}): Promise<{ server: FlowServer; stop(): Promise<void> }> {
    if (!existsSync(CLI_ENTRY)) throw new Error(`Flow CLI is not built (${CLI_ENTRY}); run tsc -b flow-studio-cli/tsconfig.json from the repository root.`);
    if (!existsSync(join(PACKAGE_ROOT, 'dist', 'index.html'))) throw new Error('The Studio is not built; run npm run build in flow-studio-web.');
    const workspace = mkdtempSync(join(tmpdir(), 'flow-studio-e2e-'));
    const graphPath = join(workspace, 'flow.graph.json');
    const port = await reservePort();
    // A fake session token for this test server only.
    const token = `e2e-${process.pid}-${Date.now()}`;
    // Isolation: the vault and catalog cache live in the temporary workspace, the provider catalog never reaches the
    // network (an unreachable URL falls back to the bundled snapshot) and no CyberVinci/OpenCode host is started.
    const isolation = { FLOW_CONFIG_DIR: join(workspace, '.flow-config'), FLOW_MODELS_URL: `http://${HOST}:9/models.json` };
    const child = spawn(process.execPath, [CLI_ENTRY, 'serve', graphPath, '--host', HOST, '--port', String(port), '--workspace', workspace, '--token', token, '--simulate', '--provider-host', 'flow'], {
        cwd: workspace,
        env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_NOTIFY_TOAST: '0', ...isolation, ...options.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });
    let output = '';
    child.stdout?.on('data', chunk => { output += String(chunk); });
    child.stderr?.on('data', chunk => { output += String(chunk); });
    const baseUrl = `http://${HOST}:${port}`;
    const server: FlowServer = {
        baseUrl,
        token,
        workspace,
        studioUrl(path = '/') {
            const url = new URL(path, baseUrl);
            url.searchParams.set('token', token);
            return url.toString();
        }
    };
    const stop = async () => {
        await stopChild(child);
        rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    };
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`flow serve exited with ${child.exitCode}: ${output}`);
        try {
            const health = await fetch(`${baseUrl}/api/health`, { headers: { 'x-flow-studio-token': token }, signal: AbortSignal.timeout(1000) });
            if (health.status === 200) return { server, stop };
        } catch {
            // Not listening yet.
        }
        await new Promise(done => setTimeout(done, 100));
    }
    await stop();
    throw new Error(`flow serve did not become ready: ${output}`);
}

export const test = base.extend<object, { flowServer: FlowServer }>({
    flowServer: [
        async ({}, use) => {
            const { server, stop } = await startFlowServer();
            await use(server);
            await stop();
        },
        { scope: 'worker' }
    ]
});

export { expect };
