import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type FlowServer } from './fixtures';

const CLI_ENTRY = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../flow-studio-cli/lib/index.js');

/** An Entry → End graph without triggers, so the test creates the schedule through the Studio. */
const REPORT = {
    format: 'flow',
    id: 'weekday-report',
    name: 'Weekday report',
    start: 'start',
    nodes: [
        { id: 'start', type: 'input', label: 'Start', next: 'end' },
        { id: 'end', type: 'end', label: 'End' }
    ],
    edges: [],
    budget: { maxSteps: 20, maxDurationMs: 10_000 }
};
const GRAPH_FILE = 'weekday-report.graph.json';

/** A second flow for the triggers of every kind (its run trigger waits for the weekday report). */
const KINDS_GRAPH = { ...REPORT, id: 'kinds-flow', name: 'Kinds flow' };
const KINDS_FILE = 'kinds-flow.graph.json';

interface KindCase {
    kind: string;
    /** The kind's name in the Runs origin cell. */
    label: string;
    /** Fills the required fields of a new trigger of the kind. */
    fill(page: Page): Promise<void>;
    /** Changes one field of the kind. */
    edit(page: Page): Promise<void>;
    /** What the edit writes into the graph file. */
    edited: Record<string, unknown>;
}

const KIND_CASES: KindCase[] = [
    {
        kind: 'schedule', label: 'Schedule',
        fill: async page => { await page.getByTestId('trigger-tz').selectOption('UTC'); },
        edit: async page => { await page.getByTestId('trigger-every').fill('3'); },
        edited: { schedule: { every: '3h', tz: 'UTC' }, catchUp: 'once' }
    },
    {
        kind: 'webhook', label: 'Webhook',
        fill: async page => { await page.getByTestId('webhook-secret').fill('HOOK_TOKEN'); },
        edit: async page => { await page.getByTestId('webhook-methods').getByRole('button', { name: 'PUT' }).click(); },
        edited: { webhook: { secret: 'HOOK_TOKEN', check: 'token', methods: ['POST', 'PUT'] } }
    },
    {
        kind: 'folder', label: 'Folder',
        fill: async page => { await page.getByTestId('folder-path').fill('inbox'); },
        edit: async page => { await page.getByTestId('folder-pattern').fill('*.txt'); },
        edited: { folder: { path: 'inbox', pattern: '*.txt' } }
    },
    {
        kind: 'run', label: 'Run finished',
        fill: async page => { await page.getByTestId('run-graph').fill('weekday-report'); },
        edit: async page => { await page.getByTestId('run-statuses').getByRole('button', { name: 'Failed' }).click(); },
        edited: { run: { graph: 'weekday-report', statuses: ['completed', 'failed'] } }
    },
    {
        kind: 'email', label: 'E-mail',
        fill: async page => {
            await page.getByTestId('email-host').fill('imap.example.com');
            await page.getByTestId('email-user').fill('me@example.com');
            await page.getByTestId('email-password-secret').fill('MAIL_PASSWORD');
        },
        edit: async page => { await page.getByTestId('email-subject').fill('report'); },
        edited: { email: { host: 'imap.example.com', port: 993, secure: true, user: 'me@example.com', passwordSecret: 'MAIL_PASSWORD', subject: 'report' } }
    },
    {
        kind: 'git', label: 'Git',
        fill: async page => { await page.getByTestId('git-repository').fill('.'); },
        edit: async page => { await page.getByTestId('git-branch').fill('release'); },
        edited: { git: { repository: '.', branch: 'release' } }
    },
    {
        kind: 'logon', label: 'Logon',
        fill: async page => { await expect(page.getByTestId('logon-help')).toBeVisible(); },
        edit: async () => undefined,
        edited: {}
    },
    {
        kind: 'telegram', label: 'Telegram',
        fill: async () => undefined,
        edit: async page => { await page.getByTestId('telegram-command').fill('kinds_report'); },
        edited: { telegram: { command: 'kinds_report' } }
    }
];

/** The environment `flow serve` of the fixture runs with, so the CLI and the daemon see the same config directory. */
function cliEnv(server: FlowServer): NodeJS.ProcessEnv {
    return { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en', FLOW_NOTIFY_TOAST: '0', FLOW_CONFIG_DIR: join(server.workspace, '.flow-config') };
}

/** `flow daemon status --json`, the source of truth the daemon card must reflect. */
function daemonStatus(server: FlowServer): { running: boolean; paused: boolean; pid?: number; autostart: string | null } {
    const output = execFileSync(process.execPath, [CLI_ENTRY, 'daemon', 'status', '--json'], { cwd: server.workspace, env: cliEnv(server), encoding: 'utf8', windowsHide: true });
    return JSON.parse(output);
}

async function apiSchedule(server: FlowServer): Promise<{ triggers: Array<{ graph: string; triggerId: string; cron: string | null; nextRuns: string[] }> }> {
    const response = await fetch(`${server.baseUrl}/api/schedule`, { headers: { 'x-flow-studio-token': server.token } });
    return response.json() as Promise<{ triggers: Array<{ graph: string; triggerId: string; cron: string | null; nextRuns: string[] }> }>;
}

async function stopDaemon(server: FlowServer, child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) return;
    const exited = once(child, 'exit').catch(() => undefined);
    try {
        const info = JSON.parse(readFileSync(join(server.workspace, '.flow-config', 'daemon-control.json'), 'utf8')) as { endpoint: string; token: string };
        await fetch(`${info.endpoint}/stop`, { method: 'POST', headers: { 'x-flow-daemon-token': info.token } });
    } catch {
        // Falls back to killing the process below.
    }
    await Promise.race([exited, new Promise(done => setTimeout(done, 5000))]);
    if (child.exitCode === null) child.kill();
}

test.describe.configure({ mode: 'serial' });

test.describe('Triggers', () => {
    test('creating a schedule shows the generated cron and the next three runs from the server', async ({ page, flowServer }) => {
        writeFileSync(join(flowServer.workspace, GRAPH_FILE), JSON.stringify(REPORT, null, 2));
        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}`));
        const view = page.getByTestId('screen-triggers');
        await expect(view.getByRole('heading', { level: 1 })).toHaveText('Triggers');
        await expect(page.getByTestId('trigger-flow')).toHaveValue(GRAPH_FILE);
        await expect(page.getByTestId('no-triggers')).toBeVisible();

        await page.getByTestId('trigger-add').click();
        await expect(page.getByTestId('trigger-kind-picker')).toBeVisible();
        await page.getByTestId('trigger-kind-schedule').click();
        const form = page.getByTestId('schedule-form');
        await expect(form.getByRole('heading', { name: 'New schedule' })).toBeVisible();
        await expect(page.getByTestId('preview-empty')).toBeVisible();
        await page.getByTestId('trigger-id').fill('weekdays');
        await page.getByTestId('trigger-frequency').getByRole('radio', { name: 'Hours' }).click();
        await page.getByTestId('trigger-every').fill('2');
        await form.getByRole('switch', { name: 'Only inside a time window' }).click();
        await page.getByTestId('trigger-from').fill('06:00');
        await page.getByTestId('trigger-to').fill('18:00');
        for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) await page.getByTestId('trigger-days').getByRole('button', { name: day }).click();
        await page.getByTestId('trigger-tz').selectOption('UTC');
        await page.getByTestId('trigger-mode').getByRole('radio', { name: 'Simulated' }).click();
        await page.getByTestId('trigger-overlap').getByRole('radio', { name: 'Queue' }).click();
        await page.getByTestId('trigger-catchup').getByRole('radio', { name: 'Ignore' }).click();
        await page.getByTestId('trigger-max-steps').fill('10');
        await page.getByTestId('trigger-notify').getByRole('button', { name: 'Failure' }).click();
        await page.getByTestId('trigger-save').click();

        await expect(page.getByTestId('triggers-notice')).toHaveText('Saved the trigger "weekdays".');
        await expect(page.getByTestId('trigger-item-weekdays')).toBeVisible();
        await expect(page.getByTestId('generated-cron')).toHaveText('0 6-17/2 * * 1,2,3,4,5');
        const next = page.getByTestId('next-run');
        await expect(next).toHaveCount(3);

        // The three times are the server's, not computed in the browser.
        const listing = (await apiSchedule(flowServer)).triggers.find(item => item.graph === GRAPH_FILE && item.triggerId === 'weekdays');
        expect(listing?.cron).toBe('0 6-17/2 * * 1,2,3,4,5');
        const shown = await next.evaluateAll(items => items.map(item => item.getAttribute('data-time')));
        expect(shown).toEqual(listing?.nextRuns.slice(0, 3));
        for (const time of shown) {
            const date = new Date(String(time));
            expect(date.getUTCDay()).toBeGreaterThanOrEqual(1);
            expect(date.getUTCDay()).toBeLessThanOrEqual(5);
            expect([6, 8, 10, 12, 14, 16]).toContain(date.getUTCHours());
        }

        // The graph file holds exactly the trigger the form described.
        const saved = JSON.parse(readFileSync(join(flowServer.workspace, GRAPH_FILE), 'utf8'));
        expect(saved.triggers).toEqual([{
            id: 'weekdays',
            kind: 'schedule',
            enabled: true,
            schedule: { every: '2h', window: { from: '06:00', to: '18:00' }, days: [1, 2, 3, 4, 5], tz: 'UTC' },
            overlap: 'queue',
            catchUp: 'ignore',
            mode: 'simulate',
            budget: { maxSteps: 10 },
            notifyOn: ['failure']
        }]);

        // An edit marks the preview stale until it is saved; a disabled schedule has no next runs.
        await form.getByRole('switch', { name: 'Enabled' }).click();
        await expect(page.getByTestId('preview-stale')).toBeVisible();
        await page.getByTestId('trigger-save').click();
        await expect(page.getByTestId('next-runs-none')).toHaveText('This schedule is disabled.');
        await form.getByRole('switch', { name: 'Enabled' }).click();
        await page.getByTestId('trigger-save').click();
        await expect(page.getByTestId('next-run')).toHaveCount(3);

        const axe = await new AxeBuilder({ page }).include('[data-testid="screen-triggers"]').exclude('.react-flow').analyze();
        expect(axe.violations.map(violation => violation.id)).toEqual([]);
    });

    test('a schedule the server refuses shows the validator messages and is not saved', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}&trigger=weekdays`));
        await expect(page.getByTestId('trigger-id')).toHaveValue('weekdays');
        await page.getByTestId('trigger-every').fill('99');
        await page.getByTestId('trigger-save').click();
        await expect(page.getByTestId('schedule-errors')).toBeVisible();
        const saved = JSON.parse(readFileSync(join(flowServer.workspace, GRAPH_FILE), 'utf8'));
        expect(saved.triggers[0].schedule.every).toBe('2h');
    });

    test('the daemon card reflects flow daemon status, stopped and running', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}&trigger=weekdays`));
        const card = page.getByTestId('daemon-card');

        // Stopped: the card and the CLI agree on running, paused and start with Windows.
        let status = daemonStatus(flowServer);
        expect(status.running).toBe(false);
        await expect(card).toHaveAttribute('data-state', 'stopped');
        await expect(card).toHaveAttribute('data-paused', String(status.paused));
        await expect(page.getByTestId('daemon-autostart')).toHaveAttribute('data-autostart', String(status.autostart !== null));
        await expect(page.getByTestId('daemon-start-hint')).toBeVisible();

        // Pause all without a daemon persists the flag the daemon reads.
        await page.getByTestId('daemon-pause').click();
        await expect(card).toHaveAttribute('data-paused', 'true');
        expect(daemonStatus(flowServer).paused).toBe(true);
        await page.getByTestId('daemon-resume').click();
        await expect(card).toHaveAttribute('data-paused', 'false');
        expect(daemonStatus(flowServer).paused).toBe(false);

        // Running: start the daemon on the same config directory.
        const daemon = spawn(process.execPath, [CLI_ENTRY, 'daemon', 'run'], { cwd: flowServer.workspace, env: cliEnv(flowServer), stdio: 'ignore', windowsHide: true });
        try {
            await expect.poll(() => daemonStatus(flowServer).running, { timeout: 15_000 }).toBe(true);
            status = daemonStatus(flowServer);
            await page.getByTestId('daemon-refresh').click();
            await expect(card).toHaveAttribute('data-state', 'running');
            await expect(page.getByTestId('daemon-status')).toHaveText(`Running (PID ${status.pid})`);
            await expect(page.getByTestId('daemon-since')).not.toHaveText('-');
            // One part per trigger kind plus the tunnel, each with its label.
            await expect(page.getByTestId('daemon-modules').locator('li')).toHaveCount(9);
            await expect(page.getByTestId('daemon-module-webhook')).toContainText('Webhooks');
            await expect(page.getByTestId('daemon-module-tunnel')).toContainText('Internet tunnel');

            await page.getByTestId('daemon-pause').click();
            await expect(card).toHaveAttribute('data-paused', 'true');
            expect(daemonStatus(flowServer)).toMatchObject({ running: true, paused: true });
            await page.getByTestId('daemon-resume').click();
            await expect(card).toHaveAttribute('data-paused', 'false');
            expect(daemonStatus(flowServer)).toMatchObject({ running: true, paused: false });

            // Run now goes through the daemon and lands in the trigger history.
            await page.getByTestId('trigger-run-now').click();
            await expect(page.getByTestId('triggers-notice')).toContainText('The background service started run');
            await page.getByTestId('daemon-refresh').click();
            const row = page.getByTestId('history-row').first();
            await expect(row).toHaveAttribute('data-decision', 'run-now');
            await expect(row).toContainText('Weekday report');
            await page.getByTestId('daemon-log').locator('summary').click();
            await expect(page.getByTestId('daemon-log')).toContainText('daemon started');
        } finally {
            await stopDaemon(flowServer, daemon);
        }
        await expect.poll(() => daemonStatus(flowServer).running, { timeout: 15_000 }).toBe(false);
        await page.getByTestId('daemon-refresh').click();
        await expect(card).toHaveAttribute('data-state', 'stopped');
    });

    test('shows the screen in Portuguese', async ({ page, flowServer }) => {
        await page.goto(flowServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(GRAPH_FILE)}&trigger=weekdays`));
        await expect(page.getByTestId('screen-triggers').getByRole('heading', { level: 1 })).toHaveText('Gatilhos');
        await expect(page.getByTestId('trigger-save')).toHaveText('Salvar gatilho');
        await expect(page.getByTestId('nav-triggers')).toContainText('Gatilhos');
        await expect(page.getByTestId('daemon-card').getByRole('heading', { name: 'Serviço em segundo plano' })).toBeVisible();
        await page.goto(flowServer.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'English' }).click();
    });

    test('one trigger of each kind: create, edit, disable, enable, test, see the Test run in Runs, delete', async ({ page, flowServer }) => {
        test.setTimeout(240_000);
        writeFileSync(join(flowServer.workspace, KINDS_FILE), JSON.stringify(KINDS_GRAPH, null, 2));
        const savedTrigger = (id: string) => (JSON.parse(readFileSync(join(flowServer.workspace, KINDS_FILE), 'utf8')).triggers ?? []).find((item: { id: string }) => item.id === id);
        const notice = page.getByTestId('triggers-notice');
        const form = page.getByTestId('schedule-form');
        const runs = new Map<string, string>();

        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(KINDS_FILE)}`));
        await expect(page.getByTestId('no-triggers')).toBeVisible();

        for (const kind of KIND_CASES) {
            const id = `${kind.kind}-1`;
            // Create: the kind picker, the kind's form, its required fields.
            await page.getByTestId('trigger-add').click();
            await page.getByTestId(`trigger-kind-${kind.kind}`).click();
            await expect(form).toHaveAttribute('data-kind', kind.kind);
            await expect(page.getByTestId('trigger-id')).toHaveValue(id);
            await expect(page.getByTestId('trigger-overlap').getByRole('radio', { checked: true })).toHaveText(kind.kind === 'schedule' ? 'Skip' : 'Queue');
            await expect(page.getByTestId('trigger-run-now')).toHaveCount(0);
            await kind.fill(page);
            await page.getByTestId('trigger-save').click();
            await expect(notice).toHaveText(`Saved the trigger "${id}".`);
            await expect(page.getByTestId(`trigger-item-${id}`)).toHaveAttribute('data-kind', kind.kind);
            expect(savedTrigger(id)).toMatchObject({ id, kind: kind.kind, enabled: true, overlap: kind.kind === 'schedule' ? 'skip' : 'queue' });
            if (kind.kind === 'webhook') await expect(page.getByTestId('webhook-address')).toContainText('/hooks/');

            // Edit: the shared mode and one field of the kind.
            await page.getByTestId('trigger-mode').getByRole('radio', { name: 'Simulated' }).click();
            await kind.edit(page);
            await page.getByTestId('trigger-save').click();
            await expect(notice).toHaveText(`Saved the trigger "${id}".`);
            expect(savedTrigger(id)).toMatchObject({ mode: 'simulate', ...kind.edited });

            // Disable, then enable again.
            await form.getByRole('switch', { name: 'Enabled' }).click();
            await page.getByTestId('trigger-save').click();
            await expect(page.getByTestId(`trigger-item-${id}`)).toContainText('Off');
            expect(savedTrigger(id).enabled).toBe(false);
            await form.getByRole('switch', { name: 'Enabled' }).click();
            await page.getByTestId('trigger-save').click();
            await expect(page.getByTestId(`trigger-item-${id}`)).toContainText('On');
            expect(savedTrigger(id).enabled).toBe(true);

            // Test: a Test run with a sample event of the kind; Run now is for schedules only.
            await expect(page.getByTestId('trigger-run-now')).toHaveCount(kind.kind === 'schedule' ? 1 : 0);
            await page.getByTestId('trigger-test').click();
            await expect(notice).toContainText('Started the test run');
            const runId = /test run (\S+) with/.exec(await notice.innerText())?.[1];
            expect(runId, kind.kind).toBeTruthy();
            runs.set(kind.kind, runId!);
        }

        // The editor's inspector links a trigger of an event kind to its form here.
        await page.goto(flowServer.studioUrl(`/editor?path=${encodeURIComponent(KINDS_FILE)}`));
        await page.getByTestId('trigger-webhook-1').click();
        const inspector = page.getByTestId('trigger-inspector');
        await expect(inspector).toHaveAttribute('data-kind', 'webhook');
        await inspector.getByTestId('trigger-open-tab').click();
        await expect(page.getByTestId('screen-triggers')).toBeVisible();
        await expect(page.getByTestId('trigger-flow')).toHaveValue(KINDS_FILE);
        await expect(page.getByTestId('trigger-id')).toHaveValue('webhook-1');

        // Each Test run is in Runs with its kind and trigger, under its origin filter.
        for (const kind of KIND_CASES) {
            const runId = runs.get(kind.kind)!;
            await page.goto(flowServer.studioUrl(`/runs?origin=${kind.kind}&q=${encodeURIComponent(runId)}`));
            const row = page.getByTestId(`run-row-${runId}`);
            await expect(row).toBeVisible({ timeout: 15_000 });
            const origin = row.locator(`[data-origin="${kind.kind}"]`);
            await expect(origin).toContainText(`${kind.label} ${kind.kind}-1`);
            await expect(origin).toHaveAttribute('data-test', 'true');
        }

        // Delete every trigger.
        await page.goto(flowServer.studioUrl(`/schedules?graph=${encodeURIComponent(KINDS_FILE)}`));
        for (const kind of KIND_CASES) {
            const id = `${kind.kind}-1`;
            await page.getByTestId(`trigger-item-${id}`).click();
            await expect(page.getByTestId('trigger-id')).toHaveValue(id);
            await page.getByTestId('trigger-remove').click();
            await expect(notice).toHaveText(`Removed the trigger "${id}".`);
            await expect(page.getByTestId(`trigger-item-${id}`)).toHaveCount(0);
            expect(savedTrigger(id)).toBeUndefined();
        }
        await expect(page.getByTestId('no-triggers')).toBeVisible();
    });
});
