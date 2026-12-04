/**
 * W4: the run view, the dialog renderer with its viewers, and the dialog page `/dialog/<runId>`.
 * AC-W4-1: during a simulated run the canvas shows done, running, needs-you and pending states; the Review dialog
 * renders its controls and viewers; answering resumes the run. Also PAR-13 to PAR-15 (cancel, replay, gate with
 * evidence and memory review, wait signal with countdown, tabs, compare, history).
 *
 * A local `node:http` server stands in for the web: the HTTP block's request is held until the test releases it,
 * which keeps one block visibly running.
 */
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, type FlowServer } from './fixtures';

// ---------- Fake web server ----------

interface FakeWeb {
    host: string;
    base: string;
    requests: string[];
    /** Lets every held request (and later ones) answer. */
    release(): void;
    /** Holds the next requests until `release()`. */
    hold(): void;
    close(): Promise<void>;
}

async function startFakeWeb(): Promise<FakeWeb> {
    let held: Array<() => void> = [];
    let holding = true;
    const requests: string[] = [];
    const server: Server = createServer((request, response) => {
        requests.push(request.url ?? '');
        const answer = () => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ items: [{ title: 'Fresh item' }] }));
        };
        if (holding && request.url?.startsWith('/slow')) held.push(answer);
        else answer();
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as AddressInfo).port;
    return {
        host: `127.0.0.1:${port}`,
        base: `http://127.0.0.1:${port}`,
        requests,
        release() {
            holding = false;
            const waiting = held;
            held = [];
            waiting.forEach(answer => answer());
        },
        hold() { holding = true; },
        close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()); })
    };
}

// ---------- Workspace material ----------

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

function wavSilence(samples = 800): Buffer {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + samples, 4);
    header.write('WAVEfmt ', 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(8000, 24);
    header.writeUInt32LE(8000, 28);
    header.writeUInt16LE(1, 32);
    header.writeUInt16LE(8, 34);
    header.write('data', 36);
    header.writeUInt32LE(samples, 40);
    return Buffer.concat([header, Buffer.alloc(samples, 128)]);
}

const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

function writeMedia(server: FlowServer, web: FakeWeb): void {
    const media = join(server.workspace, 'media');
    mkdirSync(media, { recursive: true });
    writeFileSync(join(media, 'cover.png'), PNG_1X1);
    writeFileSync(join(media, 'clip.mp4'), Buffer.alloc(2048, 7));
    writeFileSync(join(media, 'voice.wav'), wavSilence());
    writeFileSync(join(media, 'brief.pdf'), PDF);
    writeFileSync(join(media, 'page.html'), `<html><head><title>Report</title></head><body><p id="inside">Rendered report</p><script>document.body.setAttribute('data-ran', 'yes')</script><img src="${web.base}/beacon.png" alt=""></body></html>`);
}

const REVIEW_SURFACE = {
    components: [
        { id: 'root', component: 'Column', children: ['intro', 'card', 'divider', 'comment', 'notify', 'priority', 'publishAt', 'attachment'] },
        { id: 'intro', component: 'Text', text: 'Check the draft for {{topic}}.' },
        { id: 'card', component: 'Card', child: 'row' },
        { id: 'row', component: 'Row', children: ['decision', 'tags'] },
        {
            id: 'decision', component: 'ChoicePicker', label: 'Verdict', variant: 'mutuallyExclusive', value: { '@path': '/decision' },
            options: [{ label: 'Ship it', value: 'ship' }, { label: 'Hold', value: 'hold' }],
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/decision' } } }, message: 'Pick a verdict.' }]
        },
        {
            id: 'tags', component: 'ChoicePicker', label: 'Tags', variant: 'multipleSelection', value: { '@path': '/tags' },
            options: [{ label: 'AI', value: 'ai' }, { label: 'Tools', value: 'tools' }, { label: 'News', value: 'news' }],
            '@checks': [{ condition: { '@call': 'maxItems', args: { value: { '@path': '/tags' }, max: 2 } }, message: 'Pick at most two tags.' }]
        },
        { id: 'divider', component: 'Divider' },
        {
            id: 'comment', component: 'TextField', label: 'Comment', variant: 'longText', value: { '@path': '/comment' },
            '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/comment' } } }, message: 'Write a comment.' }]
        },
        { id: 'notify', component: 'CheckBox', label: 'Notify readers', value: { '@path': '/notify' } },
        { id: 'priority', component: 'Slider', label: 'Priority', min: 1, max: 5, steps: 4, value: { '@path': '/priority' } },
        { id: 'publishAt', component: 'DateTimeInput', label: 'Publish at', enableDate: true, enableTime: true, value: { '@path': '/publishAt' } },
        { id: 'attachment', component: 'FileInput', label: 'Attachment', value: { '@path': '/attachment' } }
    ],
    dataModel: { decision: [], tags: [], comment: '', notify: false, priority: 3, publishAt: '', attachment: '' }
};

const VIEWERS = [
    { kind: 'text', from: 'review.text', title: 'Plain notes' },
    { kind: 'markdown', from: 'review.markdown' },
    { kind: 'image', from: 'review.files.image' },
    { kind: 'video', from: 'review.files.video' },
    { kind: 'audio', from: 'review.files.audio' },
    { kind: 'table', from: 'review.rows' },
    { kind: 'chart', from: 'review.points', title: 'Items by source' },
    { kind: 'diff', from: 'review.diff' },
    { kind: 'pdf', from: 'review.files.pdf' },
    { kind: 'html', from: 'review.files.html' }
];

function reviewGraph(web: FakeWeb, id = 'review-flow') {
    return {
        format: 'flow',
        id,
        name: 'Review flow',
        start: 'start',
        permissions: { allow: ['tool:network'], networkHosts: [web.host] },
        budget: { maxSteps: 40, maxDurationMs: 120_000 },
        state: {
            initial: {
                topic: 'the weekly digest',
                review: {
                    text: 'Line one\nLine two',
                    markdown: '# Draft\n\nA **bold** claim with a [link](https://example.com).\n\n- first\n- second',
                    rows: [{ source: 'Blog', items: 3 }, { source: 'News', items: 5 }],
                    points: [{ group: 'Blog', value: 3 }, { group: 'News', value: 5 }],
                    diff: '--- a/draft.md\n+++ b/draft.md\n@@ -1,2 +1,2 @@\n-Old line\n+New line\n same line',
                    files: { image: 'media/cover.png', video: 'media/clip.mp4', audio: 'media/voice.wav', pdf: 'media/brief.pdf', html: 'media/page.html' }
                }
            }
        },
        nodes: [
            { id: 'start', type: 'input', label: 'Start', position: { x: 0, y: 0 } },
            { id: 'draft', type: 'transform', label: 'Draft', condition: '({ result: "draft ready" })', position: { x: 260, y: 0 } },
            { id: 'fetch', type: 'http', label: 'Fetch sources', http: { method: 'GET', url: `${web.base}/slow`, responseAs: 'json', outputPath: 'fetched' }, position: { x: 520, y: 0 } },
            {
                id: 'review', type: 'dialog', label: 'Review', position: { x: 780, y: 0 },
                dialog: {
                    title: 'Review {{topic}}', message: 'Approve, redo or discard.', show: VIEWERS, surface: REVIEW_SURFACE,
                    actions: [
                        { id: 'approve', label: 'Approve', style: 'primary', decision: 'continue' },
                        { id: 'redo', label: 'Redo', skipValidation: true, next: 'end' },
                        { id: 'discard', label: 'Discard', style: 'danger', decision: 'fail' }
                    ],
                    channels: ['app', 'studio'], timeoutMs: 3_600_000, onTimeout: 'redo', outputPath: 'review.answer'
                }
            },
            { id: 'end', type: 'end', label: 'End', position: { x: 1040, y: 0 } }
        ],
        edges: [
            { id: 'e1', from: 'start', to: 'draft' },
            { id: 'e2', from: 'draft', to: 'fetch' },
            { id: 'e3', from: 'fetch', to: 'review' },
            { id: 'e4', from: 'review', to: 'end' }
        ]
    };
}

// ---------- API helpers ----------

async function api<T>(server: FlowServer, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const response = await fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { 'x-flow-studio-token': server.token, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: await response.json() as T };
}

type Run = { id: string; status: string; result?: { finalContext?: Record<string, unknown> }; events: Array<{ kind: string }> };

async function startRun(server: FlowServer, graph: unknown, input: Record<string, unknown> = {}): Promise<string> {
    const { status, json } = await api<{ run: Run }>(server, 'POST', '/api/runs', { graph, input, simulate: true });
    expect(status).toBe(202);
    return json.run.id;
}

async function runOf(server: FlowServer, runId: string): Promise<Run> {
    return (await api<{ run: Run }>(server, 'GET', `/api/runs/${runId}`)).json.run;
}

async function waitForStatus(server: FlowServer, runId: string, statuses: string[]): Promise<Run> {
    const deadline = Date.now() + 20_000;
    for (;;) {
        const run = await runOf(server, runId);
        if (statuses.includes(run.status) || Date.now() > deadline) return run;
        await new Promise(done => setTimeout(done, 150));
    }
}

const node = (page: Page, id: string) => page.getByTestId(`node-${id}`);

async function axe(page: Page) {
    // jgenui 0.2.0 names its Slider on the root, not on the thumb (role slider); the thumb is left out until jgenui fixes it.
    const results = await new AxeBuilder({ page }).exclude('.react-flow__minimap').exclude('iframe').exclude('[data-jgenui] [data-slot="slider-thumb"]').analyze();
    return results.violations.map(violation => `${violation.id}: ${violation.nodes.map(item => item.target.join(' ')).join(', ')}`);
}

// ---------- Tests ----------

test.describe('run view', () => {
    let web: FakeWeb;

    test.beforeAll(async ({ flowServer }) => {
        web = await startFakeWeb();
        writeMedia(flowServer, web);
    });
    test.afterAll(async () => {
        await web.close();
    });
    test.beforeEach(() => web.hold());

    test('AC-W4-1: live states, the Review dialog with its controls and viewers, and answering resumes the run', async ({ page, flowServer }) => {
        const runId = await startRun(flowServer, reviewGraph(web));
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));

        // Done, running and pending while the HTTP block's request is held.
        await expect(node(page, 'fetch')).toHaveClass(/is-running/);
        await expect(node(page, 'start')).toHaveClass(/is-completed/);
        await expect(node(page, 'draft')).toHaveClass(/is-completed/);
        await expect(node(page, 'review')).toHaveClass(/is-pending/);
        await expect(node(page, 'end')).toHaveClass(/is-pending/);
        await expect(page.getByTestId('run-status')).toHaveText('Running');
        await expect(page.getByTestId('running-nodes')).toContainText('Fetch sources');
        await expect(page.locator('.react-flow__edge.animated[data-id="e2"], .react-flow__edge.animated[data-testid="rf__edge-e2"]')).toHaveCount(1);
        await expect(page.getByTestId('metric-steps')).toContainText('of 40');
        await expect(page.getByTestId('follow-toggle')).toHaveAttribute('aria-pressed', 'true');

        // Needs you: the run waits on the dialog.
        web.release();
        await expect(node(page, 'review')).toHaveClass(/is-waiting/);
        await expect(node(page, 'fetch')).toHaveClass(/is-completed/);
        await expect(node(page, 'end')).toHaveClass(/is-pending/);
        await expect(page.getByTestId('run-status')).toHaveText('Needs you');
        const card = page.getByTestId('review-card');
        await expect(card.getByRole('heading', { name: 'Review the weekly digest' })).toBeVisible();
        await expect(card.getByText('Check the draft for the weekly digest.')).toBeVisible();
        await expect(card.getByTestId('dialog-due')).toContainText(/Answer within (59m|1h)/);

        // The ten viewers.
        for (const viewer of VIEWERS) await expect(card.getByTestId(`viewer-${viewer.kind}`)).toBeVisible();
        await expect(card.getByTestId('viewer-text')).toContainText('Plain notes');
        await expect(card.getByTestId('viewer-markdown').locator('strong')).toHaveText('bold');
        await expect(card.getByTestId('viewer-markdown').getByRole('link', { name: 'link' })).toHaveAttribute('rel', /noopener/);
        await expect(card.getByTestId('viewer-table').locator('tbody tr')).toHaveCount(2);
        await expect(card.getByTestId('viewer-chart-canvas').locator('svg')).toBeVisible();
        await expect(card.getByTestId('viewer-diff').locator('.fs-diff--add')).toHaveText('+New line');
        await expect(card.getByTestId('viewer-diff').locator('.fs-diff--del')).toHaveText('-Old line');
        await expect.poll(() => card.getByTestId('viewer-image').locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
        await expect(card.getByTestId('viewer-video').locator('video')).toHaveAttribute('src', /\/dialog\/files\/3\?token=/);
        await expect(card.getByTestId('viewer-audio').locator('audio')).toHaveAttribute('src', /\/dialog\/files\/4\?token=/);
        await expect(card.getByTestId('viewer-pdf').locator('iframe')).toHaveAttribute('src', /\/dialog\/files\/8\?token=/);
        // Media are served with range requests.
        const ranged = await fetch(`${flowServer.baseUrl}/api/runs/${runId}/dialog/files/4`, { headers: { 'x-flow-studio-token': flowServer.token, range: 'bytes=0-9' } });
        expect(ranged.status).toBe(206);
        expect((await ranged.arrayBuffer()).byteLength).toBe(10);
        // HTML: sandboxed without scripts, with a policy that blocks the network.
        const frame = card.getByTestId('viewer-html-frame');
        await expect(frame).toHaveAttribute('sandbox', '');
        await expect(frame).toHaveAttribute('srcdoc', /Content-Security-Policy" content="default-src 'none'/);
        await expect(page.frameLocator('[data-testid="viewer-html-frame"]').locator('#inside')).toHaveText('Rendered report');
        await expect(page.frameLocator('[data-testid="viewer-html-frame"]').locator('body[data-ran]')).toHaveCount(0);
        expect(web.requests.filter(url => url.includes('beacon'))).toEqual([]);

        // The controls; actions that validate stay disabled while a check fails.
        const approve = card.getByRole('button', { name: 'Approve' });
        await expect(approve).toBeDisabled();
        await expect(card.getByRole('button', { name: 'Redo' })).toBeEnabled();
        await expect(card.getByRole('radio', { name: 'Ship it' })).toBeVisible();
        await expect(card.getByRole('checkbox', { name: 'Notify readers' })).toBeVisible();
        await expect(card.getByLabel('Priority', { exact: true })).toHaveAttribute('data-slot', 'slider');
        await expect(card.getByRole('spinbutton', { name: 'Priority: exact value' })).toHaveValue('3');
        await expect(card.getByLabel('Publish at')).toHaveAttribute('type', 'datetime-local');
        await expect(card.getByLabel('Attachment')).toBeVisible();
        await card.getByLabel('Comment').fill('Looks good');
        await card.getByLabel('Comment').fill('');
        await expect(card.getByText('Write a comment.')).toBeVisible();
        await card.getByLabel('Comment').fill('Looks good');
        await card.getByRole('radio', { name: 'Ship it' }).click();
        for (const tag of ['AI', 'Tools', 'News']) await card.getByRole('checkbox', { name: tag }).click();
        await expect(card.getByText('Pick at most two tags.')).toBeVisible();
        await expect(approve).toBeDisabled();
        await card.getByRole('checkbox', { name: 'News' }).click();
        await card.getByRole('checkbox', { name: 'Notify readers' }).check();
        await card.getByLabel('Attachment').fill('media/brief.pdf');
        await expect(approve).toBeEnabled();
        await approve.click();

        // Answering resumes the run.
        await expect(node(page, 'review')).toHaveClass(/is-completed/);
        await expect(node(page, 'end')).toHaveClass(/is-completed/);
        await expect(page.getByTestId('run-status')).toHaveText('Completed');
        const run = await runOf(flowServer, runId);
        expect(run.status).toBe('completed');
        const answer = (run.result?.finalContext?.review as Record<string, unknown>).answer as Record<string, unknown>;
        expect(answer).toMatchObject({ action: 'approve', channel: 'studio', data: { decision: ['ship'], tags: ['ai', 'tools'], comment: 'Looks good', notify: true, priority: 3, attachment: 'media/brief.pdf' } });
        await page.screenshot({ path: test.info().outputPath('run-view.png'), fullPage: true });
    });

    test('the dialog page answers with Enter, reports "already answered" and works in Portuguese', async ({ page, flowServer }) => {
        web.release();
        const first = await startRun(flowServer, reviewGraph(web));
        expect((await waitForStatus(flowServer, first, ['waiting'])).status).toBe('waiting');
        await page.goto(flowServer.studioUrl(`/dialog/${first}`));
        const view = page.getByTestId('dialog-view');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Review the weekly digest');
        await expect(page.locator('.fs-topbar, nav')).toHaveCount(0);
        await view.getByLabel('Comment').fill('From the app window');
        await view.getByRole('radio', { name: 'Hold' }).click();
        await view.getByLabel('Attachment').focus();
        await page.keyboard.press('Enter');
        await expect(view.getByTestId('dialog-outcome')).toHaveText('Answer sent: Approve.');
        await expect(page.getByTestId('dialog-page-status')).toHaveText('Answer sent. You can close this window.');
        const answered = await waitForStatus(flowServer, first, ['completed']);
        expect((answered.result?.finalContext?.review as Record<string, unknown>).answer).toMatchObject({ action: 'approve', channel: 'app', data: { decision: ['hold'] } });

        // Another channel answers first: the page says who did.
        const second = await startRun(flowServer, reviewGraph(web));
        await waitForStatus(flowServer, second, ['waiting']);
        await page.goto(flowServer.studioUrl(`/dialog/${second}`));
        await expect(view.getByRole('button', { name: 'Redo' })).toBeEnabled();
        const other = await api<{ ok: boolean }>(flowServer, 'POST', `/api/runs/${second}/answer`, { action: 'redo', data: {} });
        expect(other.status).toBe(202);
        await view.getByRole('button', { name: 'Redo' }).click();
        await expect(view.getByTestId('dialog-outcome')).toContainText(/already answered/i);
        await page.reload();
        await expect(page.getByTestId('dialog-page-status')).toContainText(/local user|answered|not waiting/i);

        // Portuguese.
        const third = await startRun(flowServer, reviewGraph(web));
        await waitForStatus(flowServer, third, ['waiting']);
        await page.evaluate(() => localStorage.setItem('flow-studio-locale', 'pt-BR'));
        await page.goto(flowServer.studioUrl(`/dialog/${third}`));
        await expect(view.getByTestId('viewer-table').locator('figcaption')).toHaveText('Tabela');
        await expect(view.getByText('Corrija os campos marcados para continuar.')).toBeVisible();
        await page.goto(flowServer.studioUrl(`/runs/${third}`));
        await expect(page.getByTestId('run-status')).toHaveText('Precisa de você');
        await expect(page.getByRole('tab', { name: 'Ao vivo' })).toHaveAttribute('aria-selected', 'true');
        await page.evaluate(() => localStorage.setItem('flow-studio-locale', 'en'));
        await api(flowServer, 'POST', `/api/runs/${third}/cancel`);
    });

    test('cancel, tabs, compare, checkpoints replay and history', async ({ page, flowServer }) => {
        const runId = await startRun(flowServer, reviewGraph(web, 'tabs-flow'));
        await page.goto(flowServer.studioUrl(`/runs/${runId}`));
        await expect(node(page, 'fetch')).toHaveClass(/is-running/);
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(page.getByTestId('run-status')).toHaveText('Cancelled');
        web.release();

        // A finished run to compare with and replay.
        const done = await startRun(flowServer, reviewGraph(web, 'tabs-flow'));
        await waitForStatus(flowServer, done, ['waiting']);
        expect((await api(flowServer, 'POST', `/api/runs/${done}/answer`, { action: 'redo', data: {} })).status).toBe(202);
        await waitForStatus(flowServer, done, ['completed']);
        await page.goto(flowServer.studioUrl(`/runs/${done}`));
        await expect(page.getByTestId('run-status')).toHaveText('Completed');

        // Keyboard navigation in the tabs.
        await page.getByRole('tab', { name: 'Live' }).focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByRole('tab', { name: 'Result' })).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByTestId('run-artifacts')).toContainText('evidence');
        await page.getByTestId('compare-select').selectOption(runId);
        await expect(page.getByTestId('run-comparison')).toContainText('Changed state keys');

        await page.getByRole('tab', { name: 'History' }).click();
        await expect(page.getByTestId('run-history').locator('li')).toHaveCount(2);
        await page.getByRole('tab', { name: 'Effects' }).click();
        await expect(page.getByRole('tabpanel')).toBeVisible();

        await page.getByRole('tab', { name: 'Checkpoints' }).click();
        const checkpoints = page.getByTestId('run-checkpoints');
        await expect(checkpoints.locator('li').first()).toBeVisible();
        await checkpoints.getByRole('button', { name: 'Replay from here' }).first().click();
        await expect(page).not.toHaveURL(new RegExp(`/runs/${done}\\b`));
        await expect(page.getByTestId('screen-run')).toContainText(`Replay of ${done.slice(0, 8)}`);
    });

    test('PAR-13 and PAR-15: gate decision with evidence and memory review, wait signal with countdown', async ({ page, flowServer }) => {
        const gateGraph = {
            format: 'flow', id: 'gate-flow', name: 'Gate flow', start: 'start', permissions: { allow: ['memory:write'] },
            state: { initial: { memory: { proposed: [{ id: 'tone', key: 'house-tone', revision: 1, scope: 'workflow', status: 'candidate', value: 'Short sentences.' }] } } },
            nodes: [
                { id: 'start', type: 'input', label: 'Start' },
                { id: 'approve', type: 'gate', label: 'Approve the plan', gate: { kind: 'human', prompt: 'Approve?', requireEvidence: true } },
                { id: 'remember', type: 'memory_write', label: 'Remember', memoryWrite: { scope: 'workflow', candidatesFrom: 'memory.proposed', policy: 'approved-only', onEmpty: 'skip', outputPath: 'memory.writes', idempotencyKey: 'remember:1' } },
                { id: 'end', type: 'end', label: 'End' }
            ],
            edges: [{ from: 'start', to: 'approve' }, { from: 'approve', to: 'remember' }, { from: 'remember', to: 'end' }]
        };
        const gateRun = await startRun(flowServer, gateGraph);
        await page.goto(flowServer.studioUrl(`/runs/${gateRun}`));
        const gate = page.getByTestId('gate-card');
        await expect(gate).toContainText('Approve the plan');
        await expect(node(page, 'approve')).toHaveClass(/is-waiting/);
        await expect(page.getByTestId('memory-review')).toContainText('house-tone');
        await expect(page.getByTestId('memory-review').getByLabel('Write to')).toHaveValue('remember');
        const proceed = gate.getByRole('button', { name: 'Continue' });
        await expect(proceed).toBeDisabled();
        await gate.getByLabel('Evidence (required)').fill('Checked the plan against the brief.');
        await expect(proceed).toBeEnabled();
        await page.getByTestId('memory-review').getByRole('checkbox').check();
        await proceed.click();
        const gated = await waitForStatus(flowServer, gateRun, ['completed', 'failed']);
        expect(gated.status, JSON.stringify((gated as unknown as { error?: string }).error)).toBe('completed');
        await expect(page.getByTestId('run-status')).toHaveText('Completed');
        const writes = (gated.result?.finalContext?.memory as Record<string, unknown>).writes as Record<string, unknown>;
        expect(JSON.stringify(writes)).toContain('tone');

        const waitGraph = {
            format: 'flow', id: 'wait-flow', name: 'Wait flow', start: 'start',
            nodes: [
                { id: 'start', type: 'input', label: 'Start' },
                { id: 'hold', type: 'wait', label: 'Wait for go', wait: { kind: 'event', eventName: 'go', timeoutMs: 600_000, onTimeout: 'fail' } },
                { id: 'end', type: 'end', label: 'End' }
            ],
            edges: [{ from: 'start', to: 'hold' }, { from: 'hold', to: 'end' }]
        };
        const waitRun = await startRun(flowServer, waitGraph);
        await page.goto(flowServer.studioUrl(`/runs/${waitRun}`));
        const wait = page.getByTestId('wait-card');
        await expect(wait).toContainText('Expected event: go');
        await expect(page.getByTestId('wait-countdown')).toContainText(/left/);
        const before = await page.getByTestId('wait-countdown').textContent();
        await expect.poll(() => page.getByTestId('wait-countdown').textContent(), { timeout: 4000 }).not.toBe(before);
        await expect(wait.getByLabel('Event')).toHaveValue('go');
        await wait.getByRole('button', { name: 'Send signal' }).click();
        await expect(page.getByTestId('run-status')).toHaveText('Completed');
    });

    test('axe: run view and dialog page, dark and light', async ({ page, flowServer }) => {
        web.release();
        const runId = await startRun(flowServer, reviewGraph(web, 'axe-flow'));
        await waitForStatus(flowServer, runId, ['waiting']);
        for (const theme of ['dark', 'light']) {
            await page.goto(`${flowServer.studioUrl(`/runs/${runId}`)}&theme=${theme}`);
            await expect(page.getByTestId('review-card').getByTestId('viewer-chart-canvas')).toBeVisible();
            expect(await axe(page)).toEqual([]);
            await page.goto(`${flowServer.studioUrl(`/dialog/${runId}`)}&theme=${theme}`);
            await expect(page.getByTestId('dialog-view')).toBeVisible();
            expect(await axe(page)).toEqual([]);
        }
        await page.goto(flowServer.studioUrl(`/dialog/${runId}`));
        await page.screenshot({ path: test.info().outputPath('dialog-page.png'), fullPage: true });
        await api(flowServer, 'POST', `/api/runs/${runId}/cancel`);
    });
});
