import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { t } from '@cybervinci/flow-shared';
import type { FlowRouteHandler } from '../types';
import { PACK_TRAILER_MAGIC, PACK_TRAILER_SIZE } from './assemble';

/** How long `Test here` lets the packed app's `--self-test` run. */
const SELF_TEST_TIMEOUT_MS = 180_000;

/** True when the file is an `.exe` written by `flow pack` (it ends with the package trailer). Reads only the trailer. */
async function isPackedApp(file: string): Promise<boolean> {
    if (!/\.exe$/i.test(file)) return false;
    let handle: fs.FileHandle | undefined;
    try {
        handle = await fs.open(file, 'r');
        const { size } = await handle.stat();
        if (size < PACK_TRAILER_SIZE) return false;
        const trailer = Buffer.alloc(8);
        await handle.read(trailer, 0, 8, size - PACK_TRAILER_SIZE);
        return trailer.toString('ascii') === PACK_TRAILER_MAGIC;
    } catch {
        return false;
    } finally {
        await handle?.close();
    }
}

/** Runs the packed app's own `--self-test` (simulated run, dialogs answered by its hooks) and reads its JSON report. */
async function selfTest(file: string): Promise<Record<string, unknown>> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-pack-test-'));
    const report = path.join(dir, 'self-test.json');
    try {
        const exitCode = await new Promise<number | null>((resolve, reject) => {
            const child = spawn(file, ['--self-test'], {
                env: { ...process.env, FLOW_HOST_SELF_TEST_OUT: report, FLOW_HOST_TOAST: '0' },
                windowsHide: true,
                stdio: 'ignore',
                timeout: SELF_TEST_TIMEOUT_MS
            });
            child.once('error', reject);
            child.once('exit', code => resolve(code));
        });
        const parsed = await fs.readFile(report, 'utf8').then(text => JSON.parse(text) as Record<string, unknown>, () => undefined);
        return parsed ?? { ok: false, exitCode };
    } finally {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

/**
 * The Pack wizard's result actions on a produced app: `POST /api/pack/reveal` opens its folder in the Explorer
 * (`FLOW_PACK_REVEAL=0` only answers the folder, for tests) and `POST /api/pack/self-test` runs its `--self-test`.
 * Both accept only an `.exe` that `flow pack` wrote.
 */
export const packAppActionsRoute: FlowRouteHandler = async ({ method, pathname, body, sendJson }) => {
    if (method !== 'POST' || (pathname !== '/api/pack/reveal' && pathname !== '/api/pack/self-test')) return false;
    const request = (await body()) || {};
    const file = typeof request.file === 'string' && request.file.trim() ? path.resolve(request.file) : '';
    if (!file || !(await isPackedApp(file))) {
        sendJson(400, { ok: false, error: t('pack.notAPackage', { file: file || String(request.file ?? '') }) });
        return true;
    }
    if (pathname === '/api/pack/reveal') {
        const folder = path.dirname(file);
        const opened = process.platform === 'win32' && process.env.FLOW_PACK_REVEAL !== '0';
        if (opened) spawn('explorer.exe', [`/select,${file}`], { detached: true, stdio: 'ignore', windowsHide: false }).on('error', () => undefined).unref();
        sendJson(200, { ok: true, folder, opened });
        return true;
    }
    try {
        sendJson(200, { ok: true, report: await selfTest(file) });
    } catch (error) {
        sendJson(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};
