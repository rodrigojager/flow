'use strict';

/**
 * End-to-end proof of Flow 2.2 (AC-X2-1): a real daemon on a fake clock and a real `flow serve` share one workspace.
 * The flow of `fixtures/invoice-flow/flow.graph.json` has a folder trigger on `inbox/`. Dropping the documents fixture
 * `invoice.pdf` there starts a run in the daemon: Documents reads the PDF, Extract asks a fake OpenAI-compatible
 * provider and gets one field under the threshold, so the run waits for a review. The review is found in the server's
 * `GET /api/inbox` and answered through `POST /api/runs/<id>/answer`; the server resumes the run: Generate document
 * writes `invoices.xlsx`, Database inserts the invoice into `invoices.sqlite` (`changesData` with `tool:write`), and an
 * agent step on the same provider calls `show_panel` (`ui:generate`), which shows a generated panel. The Excel rows,
 * the SQLite rows and the `panel.shown` event with `generated: true` are read back.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const path = require('node:path');
const { test } = require('node:test');
const {
    PACKAGE_ROOT,
    childEnv,
    daemonStatus,
    runCli,
    setClock,
    startDaemon,
    tempDir,
    until,
    writeDaemonSettingsFile
} = require('./helpers/daemon');
const { startCliServer, cliRequest, stopCliServer } = require('./helpers/cli-server');
const { fakeProviderCatalog } = require('./helpers/fake-providers');

const { setLocale } = require(require.resolve('flow-studio-shared', { paths: [PACKAGE_ROOT] }));
const { FlowStandaloneProviderService } = require('../lib/standalone-provider');
const { readDocument } = require('../lib/features/documents/index');

setLocale('en');

const FIXTURE_GRAPH = path.join(__dirname, 'fixtures', 'invoice-flow', 'flow.graph.json');
const INVOICE_PDF = path.join(__dirname, 'fixtures', 'documents', 'invoice.pdf');
const T0 = '2026-12-03T09:00:00.000Z';
const at = seconds => new Date(Date.parse(T0) + seconds * 1000).toISOString();

const EXTRACTION = { fields: { number: { value: 'INV-7', confidence: 0.96 }, total: { value: 1250, confidence: 0.42 }, currency: { value: 'BRL', confidence: 0.9 } } };
const PANEL = {
    title: 'Stored invoice',
    surface: {
        components: [
            { id: 'root', component: 'DashboardGrid', children: ['total', 'rows'] },
            { id: 'total', component: 'KpiCard', label: 'Total', data: 'totals', field: 'total', span: 4 },
            { id: 'rows', component: 'DataTable', title: 'Invoices', data: 'rows', columns: ['number', 'total'] }
        ]
    },
    data: { totals: [{ total: 1250.75 }], rows: [{ number: 'INV-7', total: 1250.75 }] }
};
const FINAL = JSON.stringify({ output: { answer: 'shown' }, summary: 'panel shown' });

/**
 * A fake OpenAI-compatible Chat Completions server for both model turns of the flow: a request without tools is
 * Extract's turn and gets the extraction; a request offering tools gets one `show_panel` call, and once it carries the
 * tool result, the final answer. It also serves the provider catalog naming `compat`.
 */
async function startFakeCompat() {
    const requests = [];
    const server = http.createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        response.setHeader('content-type', 'application/json');
        if ((request.url || '').startsWith('/catalog')) return response.end(JSON.stringify(fakeProviderCatalog()));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        requests.push(body);
        const reply = content => ({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 30, completion_tokens: 9 } });
        if (!Array.isArray(body.tools) || body.tools.length === 0) {
            return response.end(JSON.stringify(reply(JSON.stringify({ output: { extraction: EXTRACTION }, summary: 'extracted' }))));
        }
        if ((body.messages || []).some(message => message.role === 'tool')) return response.end(JSON.stringify(reply(FINAL)));
        response.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-panel-1', type: 'function', function: { name: 'show_panel', arguments: JSON.stringify(PANEL) } }] } }],
            usage: { prompt_tokens: 10, completion_tokens: 3 }
        }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

test('a dropped invoice is read, extracted, reviewed in the inbox, written to Excel and SQLite, and shown as a generated panel', { timeout: 300_000 }, async t => {
    const configDir = await tempDir(t, 'flow-x2-config-');
    const workspace = await tempDir(t, 'flow-x2-ws-');
    const fake = await startFakeCompat();
    t.after(() => fake.close());
    const catalogUrl = `${fake.base}/catalog`;
    const providers = new FlowStandaloneProviderService({ configRoot: configDir, catalogUrl });
    await providers.setApiKey('compat', 'fake-key-compat', { baseURL: `${fake.base}/compat` });

    // The workspace: the flow, an empty inbox/ and invoices.sqlite with its table.
    await fs.copyFile(FIXTURE_GRAPH, path.join(workspace, 'flow.graph.json'));
    await fs.mkdir(path.join(workspace, 'inbox'));
    const { DatabaseSync } = require('node:sqlite');
    const created = new DatabaseSync(path.join(workspace, 'invoices.sqlite'));
    created.exec('create table invoices (id integer primary key, number text, total real, currency text)');
    created.close();

    const env = childEnv(configDir, { FLOW_MODELS_URL: catalogUrl });
    await writeDaemonSettingsFile(configDir);
    const registered = await runCli(['daemon', 'register', workspace], { cwd: workspace, env });
    assert.equal(registered.code, 0, registered.stderr);
    const clockFile = path.join(configDir, 'clock.txt');
    await setClock(clockFile, T0);
    const daemon = await startDaemon(t, { cwd: workspace, configDir, clockFile, env: { FLOW_MODELS_URL: catalogUrl } });
    await until(`tick at ${T0}`, async () => (await daemonStatus(daemon)).lastTickAt === T0);
    const server = await startCliServer({ workspace, graphPath: path.join(workspace, 'flow.graph.json'), env: { FLOW_LOCALE: 'en', FLOW_CONFIG_DIR: configDir, FLOW_MODELS_URL: catalogUrl } });
    t.after(() => stopCliServer(server));

    // Drop the invoice; three seconds later by the test clock the folder trigger starts one run in the daemon.
    const pdf = await fs.readFile(INVOICE_PDF);
    await fs.writeFile(path.join(workspace, 'inbox', 'invoice.pdf'), pdf);
    await until('invoice.pdf pending', async () => (await daemonStatus(daemon)).modules.folder.pending.some(item => item.relativePath === 'invoice.pdf' && item.size === pdf.length));
    await setClock(clockFile, at(3));
    const fired = await until('the folder trigger ran', async () => {
        const current = await daemonStatus(daemon);
        const history = current.triggers.find(item => item.triggerId === 'invoices')?.history || [];
        return current.lastTickAt === at(3) && history.length ? history : undefined;
    });
    assert.deepEqual(fired.map(entry => entry.decision), ['ran'], JSON.stringify(fired));
    const runId = fired[0].runId;

    const runOf = async () => {
        const { status, body } = await cliRequest(server, `/api/runs/${runId}`);
        assert.equal(status, 200, JSON.stringify(body));
        assert.notEqual(body.run.status, 'failed', body.run.error);
        return body.run;
    };
    const waiting = await until('the run waits for the review', async () => {
        const run = await runOf();
        return run.status === 'waiting' ? run : undefined;
    }, 60_000);
    assert.equal(waiting.input.event.name, 'invoice.pdf');
    assert.equal(fake.requests.length, 1, 'one model turn for Extract');
    assert.ok(!fake.requests[0].tools, 'Extract offers no tools');

    // The review of the one uncertain field waits in the server's inbox and is answered through the server.
    const inbox = await cliRequest(server, '/api/inbox');
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    const item = inbox.body.items.find(entry => entry.runId === runId);
    assert.ok(item, JSON.stringify(inbox.body));
    assert.equal(item.title, 'Check the fields extracted by "Invoice fields"');
    const open = await cliRequest(server, `/api/runs/${runId}/dialog`);
    assert.equal(open.status, 200, JSON.stringify(open.body));
    const surface = open.body.dialog.recipe.surface;
    assert.deepEqual(surface.components.filter(component => component.value).map(component => component.value['@path']), ['/total']);
    const answered = await cliRequest(server, `/api/runs/${runId}/answer`, { method: 'POST', body: { action: 'save', data: { ...surface.dataModel, total: '1250.75' } } });
    assert.equal(answered.status, 202, JSON.stringify(answered.body));

    const done = await until('the run completes', async () => {
        const run = await runOf();
        return run.status === 'completed' ? run : undefined;
    }, 60_000);
    assert.deepEqual(done.result.finalContext.invoice.fields, { number: 'INV-7', total: 1250.75, currency: 'BRL' });
    assert.deepEqual(done.result.finalContext.invoice.corrected, ['total']);
    assert.equal(done.result.finalContext.answer, 'shown');

    // Excel: one sheet with the reviewed invoice.
    const workbook = await readDocument(path.join(workspace, 'invoices.xlsx'), { signal: AbortSignal.timeout(30_000) });
    assert.deepEqual(workbook.sheets.map(sheet => sheet.name), ['Invoices']);
    assert.deepEqual(workbook.sheets[0].rows, [{ Number: 'INV-7', Total: 1250.75, Currency: 'BRL' }]);

    // SQLite: the inserted row, recorded as a write effect.
    const database = new DatabaseSync(path.join(workspace, 'invoices.sqlite'), { readOnly: true });
    const rows = database.prepare('select number, total, currency from invoices').all().map(row => ({ ...row }));
    database.close();
    assert.deepEqual(rows, [{ number: 'INV-7', total: 1250.75, currency: 'BRL' }]);
    const effects = done.events.filter(event => event.kind === 'effect.completed').map(event => event.nodeId);
    assert.ok(effects.includes('excel') && effects.includes('store'), JSON.stringify(effects));

    // The agent's show_panel call showed a generated panel.
    const toolTurns = fake.requests.filter(request => Array.isArray(request.tools) && request.tools.length);
    assert.deepEqual(toolTurns[0].tools.map(tool => tool.function.name), ['show_panel']);
    const shown = done.events.filter(event => event.kind === 'panel.shown');
    assert.equal(shown.length, 1, JSON.stringify(shown));
    assert.equal(shown[0].nodeId, 'panel');
    assert.equal(shown[0].detail.generated, true);
    assert.equal(shown[0].detail.useId, 'call-panel-1');
    assert.equal(shown[0].detail.title, 'Stored invoice');
});
