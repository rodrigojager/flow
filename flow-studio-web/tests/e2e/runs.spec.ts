/**
 * The Runs screen (W1): AC-W1-1 the table, chips with counts, "Load more", each filter and the search narrowing rows
 * through the server, and the empty state; AC-W1-2 Open, Replay, Cancel after the in-page confirmation and "Needs you";
 * AC-W1-3 the parts in the mock's order, in English and in Portuguese.
 * Run records are written by hand into the served workspace's `.flow-studio/runs` folder, in the store's own shape.
 */
import type { Page } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, startFlowServer, test, type FlowServer } from './fixtures';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function graph(id: string, name: string) {
    return {
        format: 'flow', id, name, start: 'start',
        nodes: [
            { id: 'start', type: 'input', label: 'Start', next: 'work' },
            { id: 'work', type: 'transform', label: 'Work', next: 'more' },
            { id: 'more', type: 'transform', label: 'More', next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: []
    };
}

const FLOWS = { news: graph('news', 'News monitor'), pdf: graph('pdf-notes', 'PDF study notes'), bulk: graph('bulk', 'Bulk flow') };

interface Seed {
    id: string;
    flow: keyof typeof FLOWS;
    status: 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
    ago: number;
    trigger?: Record<string, unknown>;
    error?: string;
    visited?: string[];
}

function runRecord(seed: Seed, now: number) {
    const createdAt = new Date(now - seed.ago).toISOString();
    const updatedAt = new Date(now - seed.ago + 30_000).toISOString();
    return {
        format: 'flow-run',
        id: seed.id,
        graph: FLOWS[seed.flow],
        input: {},
        status: seed.status,
        createdAt,
        updatedAt,
        ...(seed.trigger ? { trigger: seed.trigger } : {}),
        events: [{ kind: 'run.started', at: createdAt, message: 'started' }],
        checkpoints: [],
        effects: [],
        ...(seed.error ? { error: seed.error } : {}),
        result: {
            runId: seed.id, graphId: FLOWS[seed.flow].id, status: seed.status, startedAt: createdAt,
            ...(seed.status === 'running' || seed.status === 'waiting' ? {} : { finishedAt: updatedAt }),
            visited: seed.visited ?? ['start', 'work'], artifacts: [], finalContext: {}, events: [], checkpoints: [], effects: [],
            usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0125, durationMs: 30_000 }
        }
    };
}

function runsFolder(server: FlowServer): string {
    return join(server.workspace, '.flow-studio', 'runs');
}

function writeRun(server: FlowServer, seed: Seed, now = Date.now()) {
    mkdirSync(runsFolder(server), { recursive: true });
    writeFileSync(join(runsFolder(server), `${seed.id}.json`), JSON.stringify(runRecord(seed, now)));
    // A summary written for an earlier version of the record would win over the new record.
    rmSync(join(runsFolder(server), 'summaries', `${seed.id}.json`), { force: true });
}

function writeFlows(server: FlowServer) {
    for (const flow of Object.values(FLOWS)) {
        const file = { ...flow, nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'end' }, { id: 'end', type: 'end', label: 'End' }] };
        writeFileSync(join(server.workspace, `${flow.id}.graph.json`), JSON.stringify(file, null, 2));
    }
}

/** 60 runs: one per status in the last minutes or days, and 56 completed bulk runs older than 10 days. */
const SEEDS: Seed[] = [
    { id: 'run-running-0001', flow: 'news', status: 'running', ago: 1 * MINUTE, trigger: { kind: 'api' } },
    { id: 'run-waiting-0001', flow: 'news', status: 'waiting', ago: 2 * MINUTE, trigger: { kind: 'schedule', triggerId: 'hourly-headlines', scheduledFor: new Date().toISOString() } },
    { id: 'run-failed-00001', flow: 'pdf', status: 'failed', ago: 3 * MINUTE, error: 'Could not read page 14 of the PDF\n    at read (pdf.ts:12)' },
    { id: 'run-cancel-00001', flow: 'pdf', status: 'cancelled', ago: 3 * DAY },
    ...Array.from({ length: 56 }, (_, index): Seed => ({
        id: `run-bulk-${String(index).padStart(4, '0')}`, flow: 'bulk', status: 'completed', ago: 10 * DAY + index * MINUTE,
        visited: ['start', 'work', 'more', 'end']
    }))
];

async function openRuns(page: Page, server: FlowServer, query = '') {
    await page.goto(server.studioUrl(`/runs${query}`));
    await expect(page.getByTestId('screen-runs')).toBeVisible();
    await expect(page.getByTestId('runs-table').or(page.getByTestId('runs-empty'))).toBeVisible();
}

const rows = (page: Page) => page.getByTestId('runs-table').locator('tbody tr[data-status]');
const chip = (page: Page, name: RegExp) => page.getByTestId('runs-status-chips').getByRole('button', { name });

test.describe('Runs screen with seeded runs', () => {
    let server: FlowServer;
    let stopServer: () => Promise<void>;

    test.beforeAll(async () => {
        const started = await startFlowServer();
        server = started.server;
        stopServer = started.stop;
        writeFlows(server);
        const now = Date.now();
        for (const seed of SEEDS) writeRun(server, seed, now);
    });

    test.afterAll(async () => {
        await stopServer?.();
    });

    test('AC-W1-1: table, counts, chips, Load more', async ({ page }) => {
        await openRuns(page, server);
        await expect(page.getByTestId('runs-summary')).toHaveText('Every run of this workspace, newest first: 1 running, 1 waiting for you, 3 today.');
        await expect(chip(page, /^All\s*60$/)).toHaveAttribute('aria-pressed', 'true');
        await expect(chip(page, /^Running\s*1$/)).toBeVisible();
        await expect(chip(page, /^Waiting\s*1$/)).toBeVisible();
        await expect(chip(page, /^Completed\s*56$/)).toBeVisible();
        await expect(chip(page, /^Failed\s*1$/)).toBeVisible();
        await expect(chip(page, /^Cancelled\s*1$/)).toBeVisible();

        await expect(rows(page)).toHaveCount(50);
        await expect(rows(page).first()).toHaveAttribute('data-testid', 'run-row-run-running-0001');
        await expect(page.getByTestId('runs-shown')).toHaveText('Showing 50 of 60 runs');

        const failed = page.getByTestId('run-row-run-failed-00001');
        await expect(failed).toContainText('PDF study notes');
        await expect(failed.getByTestId('run-error')).toHaveText('Could not read page 14 of the PDF');
        await expect(failed).toContainText('US$ 0.013');
        await expect(failed).toContainText('2/4');
        await expect(failed).toContainText('30s');
        await expect(failed).toContainText('Manual');
        await expect(failed.locator('time')).toHaveText(/^\d+ minutes ago$/);
        await expect(failed.locator('time')).toHaveAttribute('title', /\d/);
        await expect(page.getByTestId('run-row-run-waiting-0001')).toContainText('hourly-headlines');
        await expect(page.getByTestId('run-row-run-running-0001')).toContainText('API call');

        await page.getByTestId('runs-load-more').click();
        await expect(rows(page)).toHaveCount(60);
        await expect(page.getByTestId('runs-shown')).toHaveText('Showing 60 of 60 runs');
        await expect(page.getByTestId('runs-load-more')).toHaveCount(0);
    });

    test('AC-W1-1: each filter and the search narrow the rows through the server and stay in the address', async ({ page }) => {
        const requests: string[] = [];
        page.on('request', request => { if (request.url().includes('/api/run-summaries')) requests.push(request.url()); });
        await openRuns(page, server);

        await chip(page, /^Failed/).click();
        await expect(page).toHaveURL(/status=failed/);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page).first()).toHaveAttribute('data-testid', 'run-row-run-failed-00001');
        expect(requests.some(url => url.includes('status=failed'))).toBe(true);
        await chip(page, /^All/).click();
        await expect(rows(page)).toHaveCount(50);

        await page.getByTestId('runs-flow').selectOption({ label: 'News monitor' });
        await expect(page).toHaveURL(/flow=news/);
        await expect(rows(page)).toHaveCount(2);
        await expect(chip(page, /^All\s*2$/)).toBeVisible();
        await page.getByTestId('runs-flow').selectOption('');

        await page.getByTestId('runs-origin').selectOption('schedule');
        await expect(page).toHaveURL(/origin=schedule/);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page).first()).toHaveAttribute('data-testid', 'run-row-run-waiting-0001');
        await page.getByTestId('runs-origin').selectOption('');

        await page.getByTestId('runs-period').selectOption('today');
        await expect(page).toHaveURL(/period=today/);
        await expect(rows(page)).toHaveCount(3);
        expect(requests.some(url => url.includes('from='))).toBe(true);
        await page.getByTestId('runs-period').selectOption('7d');
        await expect(rows(page)).toHaveCount(4);
        await page.getByTestId('runs-period').selectOption('all');

        await page.getByTestId('runs-search').fill('pdf study');
        await expect(page).toHaveURL(/q=pdf\+study/);
        await expect(rows(page)).toHaveCount(2);
        await page.getByTestId('runs-search').fill('run-failed');
        await expect(rows(page)).toHaveCount(1);
        expect(requests.some(url => url.includes('q=run-failed'))).toBe(true);

        // A reload keeps the filters.
        await page.reload();
        await expect(page.getByTestId('runs-search')).toHaveValue('run-failed');
        await expect(rows(page)).toHaveCount(1);

        // A filter with no result offers to clear the filters.
        await openRuns(page, server, '?status=cancelled&origin=api');
        await expect(chip(page, /^Cancelled/)).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('runs-no-result')).toContainText('No run matches these filters.');
        await page.getByTestId('runs-no-result').getByRole('button', { name: 'Clear filters' }).click();
        await expect(page).not.toHaveURL(/status=/);
        await expect(rows(page)).toHaveCount(50);
    });

    test('running and waiting rows refresh by themselves', async ({ page }) => {
        const seed: Seed = { id: 'run-refresh-0001', flow: 'news', status: 'running', ago: 30_000 };
        writeRun(server, seed);
        await openRuns(page, server);
        const row = page.getByTestId('run-row-run-refresh-0001');
        await expect(row).toHaveAttribute('data-status', 'running');
        writeRun(server, { ...seed, status: 'completed', visited: ['start', 'work', 'more', 'end'] });
        await expect(row).toHaveAttribute('data-status', 'completed', { timeout: 12_000 });
        await expect(row).toContainText('4/4');
        rmSync(join(runsFolder(server), `${seed.id}.json`), { force: true });
    });

    test('a run started by a trigger shows its kind, name and event, and every origin is a filter', async ({ page }) => {
        const seed: Seed = { id: 'run-webhook-0001', flow: 'news', status: 'completed', ago: 30_000, trigger: { kind: 'webhook', triggerId: 'push-hook', summary: 'POST /hooks/ws/news/push-hook', test: true } };
        writeRun(server, seed);
        try {
            await openRuns(page, server);
            const options = await page.getByTestId('runs-origin').locator('option').evaluateAll(items => items.map(item => (item as HTMLOptionElement).value));
            expect(options).toEqual(['', 'manual', 'api', 'failure', 'schedule', 'webhook', 'folder', 'run', 'email', 'git', 'logon', 'telegram']);

            await page.getByTestId('runs-origin').selectOption('webhook');
            await expect(page).toHaveURL(/origin=webhook/);
            await expect(rows(page)).toHaveCount(1);
            const origin = page.getByTestId('run-row-run-webhook-0001').locator('[data-origin="webhook"]');
            await expect(origin).toContainText('Webhook push-hook');
            await expect(origin).toContainText('Test');
            await expect(origin.getByTestId('run-origin-event')).toHaveText('POST /hooks/ws/news/push-hook');
            await expect(page.getByTestId('run-row-run-waiting-0001')).toHaveCount(0);
        } finally {
            rmSync(join(runsFolder(server), `${seed.id}.json`), { force: true });
        }
    });

    test('AC-W1-3: the parts in the mock order, in English and in Portuguese', async ({ page }) => {
        const order = async () => page.getByTestId('screen-runs').evaluate(screen => {
            const ids = ['runs-summary', 'runs-filters', 'runs-search', 'runs-flow', 'runs-origin', 'runs-period', 'runs-status-chips', 'runs-table', 'runs-shown'];
            const nodes = ids.map(id => screen.querySelector(`[data-testid="${id}"]`));
            const sorted = [...nodes].sort((a, b) => (a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
            return { present: nodes.every(Boolean), ordered: sorted.every((node, index) => node === nodes[index]) };
        });
        const headers = () => page.getByTestId('runs-table').locator('thead th').allInnerTexts();

        await openRuns(page, server);
        expect(await order()).toEqual({ present: true, ordered: true });
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Runs');
        expect((await headers()).slice(0, 7).map(text => text.trim().toUpperCase())).toEqual(['STATUS', 'FLOW', 'STARTED', 'DURATION', 'STEPS', 'COST', 'ORIGIN']);
        await expect(page.getByTestId('runs-filters')).toContainText('Origin');

        await page.goto(server.studioUrl('/settings'));
        await page.getByTestId('locale-switch').getByRole('radio', { name: 'Português (Brasil)' }).click();
        await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
        await openRuns(page, server);
        expect(await order()).toEqual({ present: true, ordered: true });
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Execuções');
        await expect(page.getByTestId('runs-summary')).toContainText('1 em execução, 1 esperando por você');
        expect((await headers()).slice(0, 7).map(text => text.trim().toUpperCase())).toEqual(['STATUS', 'FLOW', 'INÍCIO', 'DURAÇÃO', 'ETAPAS', 'CUSTO', 'ORIGEM']);
        await expect(chip(page, /^Todas\s*\d+$/)).toBeVisible();
        await expect(page.getByTestId('run-row-run-failed-00001').locator('time')).toHaveText(/^há \d+ minutos$/);
        await expect(page.getByTestId('runs-shown')).toContainText('Mostrando 50 de');
    });
});

test.describe('Runs screen on a fresh server', () => {
    test('AC-W1-1: no runs yet, with links to Flows and Templates', async ({ page }) => {
        const { server, stop } = await startFlowServer();
        try {
            await openRuns(page, server);
            const empty = page.getByTestId('runs-empty');
            await expect(empty).toContainText('No runs yet');
            await empty.getByRole('button', { name: 'Browse templates' }).click();
            await expect(page).toHaveURL(/\/templates/);
            await openRuns(page, server);
            await page.getByTestId('runs-empty').getByRole('button', { name: 'Go to Flows' }).click();
            await expect(page.getByTestId('screen-home')).toBeVisible();
        } finally {
            await stop();
        }
    });
});

async function api<T>(server: FlowServer, method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return await response.json() as T;
}

async function waitForStatus(server: FlowServer, runId: string, statuses: string[]): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const { run } = await api<{ run: { status: string } }>(server, 'GET', `/api/runs/${encodeURIComponent(runId)}`);
        if (statuses.includes(run.status)) return;
        await new Promise(done => setTimeout(done, 100));
    }
    throw new Error(`run ${runId} did not reach ${statuses.join(' or ')}`);
}

test.describe('Runs screen actions', () => {
    test('AC-W1-2: Open, Replay, Cancel after confirmation, Needs you', async ({ page, flowServer }) => {
        test.setTimeout(60_000);
        writeFlows(flowServer);

        // Open and Replay a finished run.
        const { run: finished } = await api<{ run: { id: string } }>(flowServer, 'POST', '/api/runs', { graph: { ...FLOWS.news, nodes: [{ id: 'start', type: 'input', label: 'Start', next: 'end' }, { id: 'end', type: 'end', label: 'End' }] }, simulate: true });
        await waitForStatus(flowServer, finished.id, ['completed']);
        await openRuns(page, flowServer, `?q=${finished.id}`);
        await page.getByRole('button', { name: `Open run ${finished.id}` }).click();
        await expect(page).toHaveURL(new RegExp(`/runs/${finished.id}`));
        await expect(page.getByTestId('screen-run')).toBeVisible();

        await openRuns(page, flowServer, `?q=${finished.id}`);
        await page.getByRole('button', { name: `Replay run ${finished.id}` }).click();
        await expect(page).toHaveURL(/\/runs\/[^/?]+/);
        await expect(page.getByTestId('screen-run')).toBeVisible();
        const replayId = decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
        expect(replayId).not.toBe(finished.id);
        await waitForStatus(flowServer, replayId, ['completed', 'failed', 'waiting']);

        // "Needs you" of a waiting run.
        writeRun(flowServer, { id: 'run-waiting-act01', flow: 'news', status: 'waiting', ago: MINUTE });
        await openRuns(page, flowServer, '?status=waiting');
        await page.getByRole('button', { name: 'Answer what run run-waiting-act01 waits for' }).click();
        await expect(page).toHaveURL(/\/inbox\?run=run-waiting-act01/);

        // Cancel a running run: its HTTP block waits on a local server that never answers.
        const held: ServerResponse[] = [];
        const slow: Server = createServer((_request, response) => { held.push(response); });
        await new Promise<void>(done => slow.listen(0, '127.0.0.1', done));
        const port = (slow.address() as AddressInfo).port;
        try {
            const { run: running } = await api<{ run: { id: string } }>(flowServer, 'POST', '/api/runs', {
                graph: {
                    format: 'flow', id: 'runs-cancel', name: 'Slow flow', start: 'start',
                    permissions: { allow: ['tool:network'], networkHosts: [`127.0.0.1:${port}`] },
                    nodes: [
                        { id: 'start', type: 'input', label: 'Start' },
                        { id: 'fetch', type: 'http', label: 'Fetch', http: { method: 'GET', url: `http://127.0.0.1:${port}/slow`, responseAs: 'json', outputPath: 'fetched' } },
                        { id: 'end', type: 'end', label: 'End' }
                    ],
                    edges: [{ from: 'start', to: 'fetch' }, { from: 'fetch', to: 'end' }]
                }
            });
            await openRuns(page, flowServer, `?q=${running.id}`);
            const row = page.getByTestId(`run-row-${running.id}`);
            await expect(row).toHaveAttribute('data-status', 'running');
            await row.getByRole('button', { name: `Cancel run ${running.id}` }).click();
            const confirm = row.getByTestId('runs-confirm-cancel');
            await expect(confirm).toContainText('Cancel this run?');
            await confirm.getByRole('button', { name: 'Keep running' }).click();
            await expect(confirm).toHaveCount(0);
            await row.getByRole('button', { name: `Cancel run ${running.id}` }).click();
            await row.getByTestId('runs-confirm-cancel').getByRole('button', { name: 'Cancel run' }).click();
            await waitForStatus(flowServer, running.id, ['cancelled']);
            await expect(row).toHaveAttribute('data-status', 'cancelled', { timeout: 12_000 });
        } finally {
            held.forEach(response => response.destroy());
            slow.closeAllConnections();
            await new Promise(done => slow.close(done));
        }
    });
});
