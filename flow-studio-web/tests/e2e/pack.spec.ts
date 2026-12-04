import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

const CLI_ENTRY = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../flow-studio-cli/lib/index.js');
const requireFromHere = createRequire(import.meta.url);

const GRAPH_FILE = 'field-notes.graph.json';
/** Entry with an optional file field (the context menu needs one), an agent on the codex runner, End; one schedule. */
const FIELD_NOTES = {
    format: 'flow',
    id: 'field-notes',
    name: 'Field notes',
    start: 'start',
    nodes: [
        { id: 'start', type: 'input', label: 'Start', next: 'draft', input: { schema: { type: 'object', properties: { file: { type: 'string', title: 'File', 'x-flow-widget': 'file' } } } } },
        { id: 'draft', type: 'agent', label: 'Draft', prompt: 'Summarize the notes.', runner: { runnerId: 'codex', providerId: 'codex' }, next: 'end' },
        { id: 'end', type: 'end', label: 'End' }
    ],
    edges: [],
    triggers: [{ id: 'mornings', kind: 'schedule', enabled: true, schedule: { every: '1h', tz: 'UTC' }, overlap: 'skip', catchUp: 'ignore', mode: 'simulate' }],
    permissions: { allow: ['runner:invoke'] },
    budget: { maxSteps: 20, maxDurationMs: 30_000 }
};
/** A provider reached by API key (fake; never called: the server runs simulated). */
const API_PROFILE = { id: 'fast-api', name: 'Fast API', providerId: 'openrouter', modelId: 'openrouter/fake-model' };
/** The flow after "Switch to the API profile": what runs on another computer (codex is not there). */
const FIELD_NOTES_PORTABLE = {
    ...FIELD_NOTES,
    modelProfiles: [API_PROFILE],
    nodes: FIELD_NOTES.nodes.map(node => {
        if (node.id !== 'draft') return node;
        const { runner: _runner, ...rest } = node;
        return { ...rest, provider: { providerId: API_PROFILE.providerId, modelId: API_PROFILE.modelId, profileId: API_PROFILE.id } };
    })
};

const MALICIOUS_SVG = [
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" onload="alert(1)">',
    '<script>alert(2)</script>',
    '<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>',
    '<rect width="24" height="24" rx="5" fill="#0EA5E9" onclick="alert(3)"/>',
    '<image xlink:href="https://evil.example/i.png" width="4" height="4"/>',
    '<circle cx="12" cy="12" r="6" fill="#FFFFFF"/>',
    '</svg>'
].join('');

let server: FlowServer;
let stopServer: () => Promise<void>;
let localData: string;

/** `flow serve` with its own LOCALAPPDATA (the packed app's self-test unpacks its runtime there) and no Explorer. */
test.beforeAll(async () => {
    localData = mkdtempSync(join(tmpdir(), 'flow-pack-e2e-local-'));
    const started = await startFlowServer({ env: { LOCALAPPDATA: localData, APPDATA: join(localData, 'roaming'), FLOW_PACK_REVEAL: '0' } });
    server = started.server;
    stopServer = started.stop;
    writeFileSync(join(server.workspace, GRAPH_FILE), JSON.stringify(FIELD_NOTES, null, 2));
    const saved = await fetch(`${server.baseUrl}/api/profiles`, {
        method: 'POST',
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: JSON.stringify({ profiles: [API_PROFILE] })
    });
    expect(saved.status).toBe(200);
});

test.afterAll(async () => {
    await stopServer?.();
    rmSync(localData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test.describe.configure({ mode: 'serial' });

async function openWizard(page: Page): Promise<void> {
    await page.goto(server.studioUrl(`/pack?graph=${encodeURIComponent(GRAPH_FILE)}`));
    await expect(page.getByTestId('screen-pack').getByRole('heading', { level: 1 })).toHaveText('Packaged apps');
    await expect(page.getByTestId('pack-flow')).toHaveValue(GRAPH_FILE);
    await expect(page.getByTestId('pack-name')).toHaveValue('Field notes');
    await expect(page.getByTestId('pack-cli')).toContainText('flow pack field-notes.graph.json');
}

async function iconSrc(page: Page, testId: string): Promise<string> {
    return decodeURIComponent((await page.getByTestId(testId).getAttribute('src')) ?? '');
}

/** The CLI equivalent shown by the wizard, as arguments (double quotes group words). */
function commandArgs(command: string): string[] {
    return [...command.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(match => (match[1] !== undefined ? match[1].replace(/\\"/g, '"') : match[2]));
}

/** `flow pack` run by the CLI with the wizard's command, as a dry run. */
function cliDryRun(command: string): { files: string[]; manifest: Record<string, any>; secrets: unknown[]; command: string } {
    const args = commandArgs(command);
    expect(args.slice(0, 2)).toEqual(['flow', 'pack']);
    const output = execFileSync(process.execPath, [CLI_ENTRY, ...args.slice(1), '--dry-run', '--json'], {
        cwd: server.workspace,
        env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: join(server.workspace, '.flow-config') },
        encoding: 'utf8',
        windowsHide: true
    });
    return JSON.parse(output);
}

/** Manifest and host part of a packed app (`FLOWPAK1` trailer: manifest length, payload length). */
function readPackage(file: string): { manifest: Record<string, any>; host: Buffer } {
    const bytes = readFileSync(file);
    const trailer = bytes.subarray(bytes.length - 32);
    expect(trailer.subarray(0, 8).toString('ascii')).toBe('FLOWPAK1');
    const manifestLength = Number(trailer.readBigUInt64LE(8));
    const payloadLength = Number(trailer.readBigUInt64LE(16));
    const manifestStart = bytes.length - 32 - manifestLength;
    return { manifest: JSON.parse(bytes.subarray(manifestStart, manifestStart + manifestLength).toString('utf8')), host: bytes.subarray(0, manifestStart - payloadLength) };
}

/** Pixel sizes of every icon group in the host's resources (resedit, as in the CLI's own pack test). */
async function iconGroupSizes(host: Buffer): Promise<number[][]> {
    const ResEdit = await requireFromHere('resedit/cjs').load();
    const exe = ResEdit.NtExecutable.from(host, { ignoreCert: true });
    const resource = ResEdit.NtExecutableResource.from(exe);
    return ResEdit.Resource.IconGroupEntry.fromEntries(resource.entries)
        .map((group: { icons: Array<{ width: number }> }) => group.icons.map(icon => icon.width || 256).sort((a, b) => a - b));
}

/** Generate in the wizard, then check the produced app against `flow pack` given the command the wizard showed. */
async function generateAndCompare(page: Page): Promise<{ file: string; manifest: Record<string, any> }> {
    const command = (await page.getByTestId('pack-cli').textContent())?.trim() ?? '';
    await page.getByTestId('pack-generate').click();
    await expect(page.getByTestId('pack-progress')).toContainText('Building the app');
    await expect(page.getByTestId('pack-result')).toBeVisible({ timeout: 300_000 });
    const file = (await page.getByTestId('pack-result-file').textContent())?.trim() ?? '';
    expect(existsSync(file)).toBe(true);

    const { manifest, host } = readPackage(file);
    const cli = cliDryRun(command);
    expect(cli.command).toBe(command);
    expect(manifest.files.map((entry: { path: string }) => entry.path).sort()).toEqual([...cli.files].sort());
    for (const key of ['app', 'output', 'graph', 'options', 'secrets'] as const) expect(manifest[key]).toEqual(cli.manifest[key]);
    expect(manifest.runtime.mode).toBe(cli.manifest.runtime.mode);
    const groups = await iconGroupSizes(host);
    expect(groups.length).toBeGreaterThan(0);
    for (const sizes of groups) expect(sizes).toEqual([16, 24, 32, 48, 256]);
    return { file, manifest };
}

test.describe('Pack wizard', () => {
    test('the live preview follows the name, icon, color and shape, and shows the CLI equivalent', async ({ page }) => {
        await openWizard(page);
        await page.getByTestId('pack-name').fill('Morning Digest');
        for (const id of ['preview-shortcut-name', 'preview-tray-name', 'preview-toast-name']) await expect(page.getByTestId(id)).toHaveText('Morning Digest');

        const initial = await iconSrc(page, 'preview-shortcut-icon');
        await page.getByTestId('pack-icon-grid').getByRole('button', { name: 'rss', exact: true }).click();
        await expect.poll(() => iconSrc(page, 'preview-shortcut-icon')).not.toBe(initial);
        await page.getByTestId('pack-colors').getByRole('button', { name: 'Color 3' }).click();
        await expect.poll(() => iconSrc(page, 'preview-shortcut-icon')).toContain('#22C55E');
        await page.getByTestId('pack-shape').getByRole('radio', { name: 'Circle' }).click();
        await expect.poll(() => iconSrc(page, 'preview-shortcut-icon')).toContain('<circle cx="128" cy="128" r="128"');

        // Every size and every place of the preview shows the same icon.
        const chosen = await iconSrc(page, 'preview-shortcut-icon');
        for (const size of [16, 24, 32, 48, 256]) expect(await iconSrc(page, `pack-size-${size}`)).toBe(chosen);
        await expect(page.getByTestId('preview-tray-icon').locator('img')).toHaveAttribute('src', (await page.getByTestId('preview-shortcut-icon').getAttribute('src'))!);

        const cli = page.getByTestId('pack-cli');
        await expect(cli).toContainText('flow pack field-notes.graph.json --name "Morning Digest" --icon rss --color 3 --shape circle');
        await expect(cli).toContainText('--autostart');
        await expect(cli).toContainText('--installer --runtime shared --out dist');

        // The icon drawn by the preview is the icon `flow pack` renders into the app.
        const dryRun = await fetch(`${server.baseUrl}/api/pack`, {
            method: 'POST',
            headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
            body: JSON.stringify({ graph: GRAPH_FILE, name: 'Morning Digest', icon: 'rss', color: 3, shape: 'circle', dryRun: true })
        }).then(response => response.json() as Promise<{ iconSvg: string }>);
        expect(chosen).toBe(`data:image/svg+xml;charset=utf-8,${dryRun.iconSvg}`);

        // Pause schedule toggles the tray menu and the tray icon.
        await expect(page.getByTestId('preview-tray-status')).toContainText('Schedule active');
        await page.getByTestId('preview-pause').click();
        await expect(page.getByTestId('preview-tray-status')).toHaveText('Schedule paused');
        await expect(page.getByTestId('preview-pause')).toHaveText('Resume schedule');
        await expect(page.getByTestId('preview-paused-dot')).toBeVisible();
        await page.getByTestId('preview-pause').click();
        await expect(page.getByTestId('preview-tray-status')).toContainText('Schedule active');
        await expect(page.getByTestId('preview-paused-dot')).toHaveCount(0);

        await page.setViewportSize({ width: 1600, height: 900 });
        await page.screenshot({ path: test.info().outputPath('pack-wizard.png') });
        await test.info().attach('pack-wizard', { path: test.info().outputPath('pack-wizard.png'), contentType: 'image/png' });

        const axe = await new AxeBuilder({ page }).analyze();
        expect(axe.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html).join(' | ')}`)).toEqual([]);
    });

    test('an uploaded SVG is previewed only as the server sanitized it; a file that is not SVG is refused', async ({ page }) => {
        await openWizard(page);
        await page.getByTestId('pack-icon-source').getByRole('radio', { name: 'Upload SVG' }).click();
        await page.getByTestId('pack-icon-file').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(MALICIOUS_SVG) });
        await expect(page.getByTestId('pack-icon-uploaded')).toHaveText('Uploaded: logo.svg');
        await expect.poll(() => iconSrc(page, 'preview-shortcut-icon'), { timeout: 10_000 }).toContain('<svg');
        const shown = await iconSrc(page, 'preview-shortcut-icon');
        for (const unsafe of ['script', 'onload', 'onclick', 'foreignObject', 'evil.example']) expect(shown).not.toContain(unsafe);
        expect(shown).toContain('#0EA5E9');
        await expect(page.getByTestId('pack-cli')).toContainText('--icon icon.svg');

        await page.getByTestId('pack-icon-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('just text, not an image') });
        await expect(page.getByTestId('pack-check-error')).toContainText('not an SVG image');
        await expect(page.getByTestId('preview-shortcut-icon')).not.toHaveAttribute('src', /.+/);
    });

    test('what goes along, the Windows options and the runtime modes with their sizes', async ({ page }) => {
        await openWizard(page);
        // The Home screen step (G6) follows Name and icon; without a home screen the app keeps opening the Studio.
        await page.getByTestId('pack-next').click();
        await expect(page.getByTestId('pack-step-home')).toBeVisible();
        await page.getByTestId('pack-next').click();
        const cargo = page.getByTestId('pack-step-cargo');
        await expect(cargo.getByTestId('pack-report-item').filter({ hasText: 'The node draft uses codex' })).toBeVisible();
        await expect(cargo.getByTestId('pack-report')).toContainText('1 item needs attention');
        await expect(cargo).toContainText('field-notes.graph.json · 3 blocks · 1 schedule');

        // "Switch to the API profile" rewrites the node and the report clears.
        await page.getByTestId('pack-profile-draft').selectOption('fast-api');
        await page.getByTestId('pack-switch-draft').click();
        await expect(page.getByTestId('pack-action')).toContainText('draft now uses the profile Fast API');
        await expect(cargo.getByTestId('pack-report')).toContainText('runs on any Windows computer');
        await expect(cargo.getByTestId('pack-report-item')).toHaveCount(0);
        const saved = JSON.parse(readFileSync(join(server.workspace, GRAPH_FILE), 'utf8'));
        const draft = saved.nodes.find((node: { id: string }) => node.id === 'draft');
        expect(draft.provider).toEqual({ providerId: 'openrouter', modelId: 'openrouter/fake-model', profileId: 'fast-api' });
        expect(draft.runner).toBeUndefined();
        await page.getByTestId('pack-data').getByRole('radio', { name: 'Take the items' }).click();
        await expect(page.getByTestId('pack-cli')).toContainText('--data copy');

        await page.getByTestId('pack-next').click();
        const windows = page.getByTestId('pack-step-windows');
        await expect(windows.getByTestId('pack-schedule')).toContainText('1 schedule goes along');
        await windows.getByRole('switch', { name: 'Tray icon' }).click();
        await expect(page.getByTestId('preview-tray-menu')).toHaveCount(0);
        await expect(page.getByTestId('preview-tray-icon')).toHaveCount(0);
        await expect(page.getByTestId('pack-cli')).toContainText('--no-tray');
        await windows.getByRole('switch', { name: 'Tray icon' }).click();
        await expect(page.getByTestId('preview-tray-menu')).toBeVisible();
        await windows.getByRole('switch', { name: 'Windows notifications' }).click();
        await expect(page.getByTestId('preview-toast')).toHaveCount(0);
        await expect(page.getByTestId('preview-notify-check')).toHaveCount(0);
        await windows.getByRole('switch', { name: 'Windows notifications' }).click();
        await windows.getByRole('switch', { name: 'Start with Windows' }).click();
        await expect(page.getByTestId('preview-autostart-check')).toHaveCount(0);
        await expect(page.getByTestId('pack-cli')).not.toContainText('--autostart');
        await windows.getByRole('switch', { name: 'Start with Windows' }).click();

        await expect(page.getByTestId('preview-context')).toHaveCount(0);
        await windows.getByRole('switch', { name: 'Explorer context menu' }).click();
        await page.getByTestId('pack-extensions').fill('.md, txt');
        await expect(page.getByTestId('preview-context-entry')).toHaveText('Send to Field notes');
        await expect(page.getByTestId('preview-context')).toContainText('quarterly-report.md');
        await expect(page.getByTestId('pack-cli')).toContainText('--context-menu .md,.txt');
        await windows.getByTestId('pack-panel').getByRole('radio', { name: 'Follow only' }).click();
        await expect(page.getByTestId('preview-panel')).toHaveText('Open panel');
        await expect(page.getByTestId('pack-cli')).toContainText('--panel follow');

        await page.getByTestId('pack-next').click();
        const generate = page.getByTestId('pack-step-generate');
        await expect(generate.getByTestId('pack-output-installer')).toHaveAttribute('aria-checked', 'true');
        await expect(generate.getByTestId('pack-runtime-embedded')).toContainText('About 105 to 120 MB');
        await expect(generate.getByTestId('pack-runtime-shared')).toContainText('about 5 to 10 MB');
        await expect(generate.getByTestId('pack-runtime-shared')).toHaveAttribute('aria-checked', 'true');
        await expect(page.getByTestId('preview-toast-actions')).toBeVisible();
        await generate.getByTestId('pack-runtime-embedded').click();
        await expect(page.getByTestId('pack-cli')).toContainText('--installer --runtime embedded');
        await generate.getByTestId('pack-output-portable').click();
        await expect(generate.getByTestId('pack-runtime-shared')).toBeDisabled();
        await expect(generate.getByTestId('pack-runtime-embedded')).toHaveAttribute('aria-checked', 'true');
        await expect(generate.getByTestId('pack-portable-embedded')).toBeVisible();
        await expect(page.getByTestId('pack-cli')).toContainText('--portable --out dist');
        await expect(page.getByTestId('pack-cli')).not.toContainText('--runtime');
        await expect(page.getByTestId('preview-toast-actions')).toHaveCount(0);

        await page.screenshot({ path: test.info().outputPath('pack-generate.png'), fullPage: true });
        await test.info().attach('pack-generate', { path: test.info().outputPath('pack-generate.png'), contentType: 'image/png' });

        const axe = await new AxeBuilder({ page }).analyze();
        expect(axe.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.html).join(' | ')}`)).toEqual([]);
    });

    test('Generate produces the same portable app and installer as flow pack, then opens the folder and self-tests', async ({ page }) => {
        test.setTimeout(900_000);
        writeFileSync(join(server.workspace, GRAPH_FILE), JSON.stringify(FIELD_NOTES_PORTABLE, null, 2));
        await openWizard(page);
        await page.getByTestId('pack-name').fill('News Monitor');
        await page.getByTestId('pack-icon-grid').getByRole('button', { name: 'newspaper', exact: true }).click();
        await page.getByTestId('pack-colors').getByRole('button', { name: 'Color 2' }).click();
        await page.getByTestId('pack-step-tab-generate').click();

        await page.getByTestId('pack-output-portable').click();
        await expect(page.getByTestId('pack-cli')).toContainText('--name "News Monitor" --icon newspaper --color 2 --shape rounded --autostart --portable --out dist');
        const portable = await generateAndCompare(page);
        expect(portable.file).toBe(join(server.workspace, 'dist', 'News Monitor.exe'));
        expect(portable.manifest.runtime.mode).toBe('embedded');
        expect(statSync(portable.file).size).toBeGreaterThan(50 * 1024 * 1024);

        await page.getByTestId('pack-open-folder').click();
        await expect(page.getByTestId('pack-action')).toHaveText(`The app is in ${join(server.workspace, 'dist')}.`);
        await page.getByTestId('pack-test-here').click();
        await expect(page.getByTestId('pack-action')).toContainText('Running the app');
        await expect(page.getByTestId('pack-action')).toContainText('Self-test passed', { timeout: 240_000 });

        await page.getByTestId('pack-output-installer').click();
        await page.getByTestId('pack-runtime-shared').click();
        await expect(page.getByTestId('pack-cli')).toContainText('--installer --runtime shared --out dist');
        const installer = await generateAndCompare(page);
        expect(installer.file).toBe(join(server.workspace, 'dist', 'News Monitor Setup.exe'));
        expect(installer.manifest.runtime.mode).toBe('shared');
        await expect(page.getByTestId('pack-result')).toContainText('compressed engine for the first install');
    });
});
