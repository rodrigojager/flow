'use strict';

// The `knowledge` feature (D4): indexing a folder of a Markdown, a PDF and a Word file into one SQLite file, asking
// it by words (file first with page or position), the refresh of changed and removed files on ask, search by meaning
// through an OpenAI-compatible and a Google embeddings API, the refusal of other protocols, the Knowledge block in a
// real run and `flow knowledge`.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { FLOW_GRAPH_FORMAT, runFlowStudioGraph, setLocale, t: message } = require('../../flow-studio-shared/lib');
const { createBlockServices, createFeatureContext } = require('../lib/features/index');
const { FlowKnowledgeService, fuseRanks, globPattern, splitWords } = require('../lib/features/knowledge/index');
const { FlowStandaloneProviderService } = require('../lib/standalone-provider');
const { startFakeEmbeddings, fakeEmbeddingsCatalog } = require('./helpers/fake-embeddings');

setLocale('en');

const FIXTURES = path.join(__dirname, 'fixtures', 'knowledge');
const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const signal = new AbortController().signal;

/** A workspace holding a copy of the fixtures under `docs/`. */
async function workspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-knowledge-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.cp(FIXTURES, path.join(root, 'docs'), { recursive: true });
    return { root, roots: { workspaceRoot: root, graph: [root] } };
}

/** A provider service whose catalog names the fake embeddings providers, each connected to the fake server. */
async function embeddingProviders(t) {
    const configRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-knowledge-providers-'));
    const fake = await startFakeEmbeddings();
    t.after(async () => { await fake.close(); await fs.rm(configRoot, { recursive: true, force: true }); });
    const catalog = fakeEmbeddingsCatalog();
    const fetcher = async () => new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } });
    const providers = new FlowStandaloneProviderService({ configRoot, fetcher });
    for (const id of Object.keys(catalog)) await providers.setApiKey(id, `fake-key-${id}`, { baseURL: `${fake.base}/${id}` });
    return { fake, providers };
}

test('passages, globs and rank fusion', () => {
    const words = Array.from({ length: 1700 }, (_unused, index) => `w${index}`).join(' ');
    const passages = splitWords(words);
    assert.equal(passages.length, 3);
    assert.equal(passages[0].split(' ').length, 800);
    assert.equal(passages[1].split(' ')[0], 'w700', 'the next passage repeats the last 100 words');
    assert.equal(splitWords('a\tb\nc d').length, 1);
    assert.equal(splitWords('a\tb\nc d')[0], 'a\tb\nc d', 'line breaks and tabs survive');
    assert.ok(globPattern('*.md').test('notes.md'));
    assert.ok(!globPattern('*.md').test('sub/notes.md'));
    assert.ok(globPattern('**/*.{md,pdf}').test('a/b/manual.pdf'));
    assert.ok(globPattern('**/*.{md,pdf}').test('notes.md'));
    const fused = fuseRanks([[1, 2, 3], [3, 4]], 10);
    assert.deepEqual(fused.map(entry => entry.passage), [3, 1, 2, 4]);
    assert.equal(fused[0].score, 1 / 63 + 1 / 61);
});

test('indexes the fixtures into one SQLite file, answers by words with the file first, refreshes changes and removals on ask', async t => {
    const { root, roots } = await workspace(t);
    const service = new FlowKnowledgeService({ workspaceRoot: root });

    const indexed = await service.index({ index: 'office', folder: 'docs', patterns: [], roots }, signal);
    assert.deepEqual({ ...indexed }, { index: 'office', folder: 'docs', files: 3, passages: 4, added: 3, changed: 0, removed: 0, embeddings: false });
    const files = await fs.readdir(path.join(root, '.flow-studio', 'knowledge'));
    assert.deepEqual(files.filter(file => file.endsWith('.sqlite')), ['office.sqlite'], 'one SQLite file per index');

    const again = await service.index({ index: 'office', folder: 'docs', patterns: [], roots }, signal);
    assert.deepEqual([again.added, again.changed, again.removed, again.passages], [0, 0, 0, 4], 'indexing again changes nothing');

    const toner = await service.ask({ index: 'office', question: 'How often is the toner cartridge replaced?', limit: 5, roots }, signal);
    assert.equal(toner.mode, 'words');
    assert.deepEqual(toner.refreshed, { added: 0, changed: 0, removed: 0 });
    assert.equal(toner.passages[0].file, 'docs/manual.pdf');
    assert.equal(toner.passages[0].page, 2, 'the answer is on the second page');
    assert.match(toner.passages[0].text, /every six months/);
    assert.ok(toner.passages[0].score > 0);

    const receipts = await service.ask({ index: 'office', question: 'receipts for reimbursement', limit: 5, roots }, signal);
    assert.equal(receipts.passages[0].file, 'docs/policy.docx');
    assert.equal(receipts.passages[0].page, undefined);
    assert.equal(receipts.passages[0].position, 0);
    assert.match(receipts.passages[0].text, /Hotel night\t180/, 'the Word table is in the passage');

    await fs.appendFile(path.join(root, 'docs', 'handbook.md'), '\nThe cafeteria serves pancakes on Fridays.\n');
    const pancakes = await service.ask({ index: 'office', question: 'pancakes', limit: 3, roots }, signal);
    assert.deepEqual(pancakes.refreshed, { added: 0, changed: 1, removed: 0 });
    assert.equal(pancakes.passages.length, 1);
    assert.equal(pancakes.passages[0].file, 'docs/handbook.md');
    assert.match(pancakes.passages[0].text, /pancakes on Fridays/);

    await fs.rm(path.join(root, 'docs', 'policy.docx'));
    await fs.writeFile(path.join(root, 'docs', 'faq.md'), 'Questions about parking go to the front desk.\n');
    const gone = await service.ask({ index: 'office', question: 'reimbursement receipts', limit: 5, roots }, signal);
    assert.deepEqual(gone.refreshed, { added: 1, changed: 0, removed: 1 });
    assert.ok(!gone.passages.some(passage => passage.file === 'docs/policy.docx'), 'the removed file is gone');

    const patterned = await service.index({ index: 'pdfs', folder: 'docs', patterns: ['*.pdf'], roots }, signal);
    assert.deepEqual([patterned.files, patterned.passages], [1, 2]);

    await assert.rejects(service.ask({ index: 'missing', question: 'x', limit: 5, roots }, signal), { message: message('knowledge.indexMissing', { index: 'missing' }) });
    await assert.rejects(service.index({ index: 'Bad Name', folder: 'docs', patterns: [], roots }, signal), { message: message('knowledge.indexInvalid', { index: 'Bad Name' }) });
    await assert.rejects(service.index({ index: 'out', folder: os.tmpdir(), patterns: [], roots }, signal), /outside the allowed file roots/);
});

test('with an OpenAI-compatible embeddings provider a passage sharing no word with the question ranks by meaning', async t => {
    const { root, roots } = await workspace(t);
    const { fake, providers } = await embeddingProviders(t);
    const service = new FlowKnowledgeService({ workspaceRoot: root, providers });

    const words = await service.index({ index: 'words', folder: 'docs', patterns: [], roots }, signal);
    assert.equal(words.embeddings, false);
    const byWords = await service.ask({ index: 'words', question: 'automobile', limit: 5, roots }, signal);
    assert.deepEqual(byWords.passages, [], 'no passage has the word');

    const indexed = await service.index({ index: 'meaning', folder: 'docs', patterns: [], embeddings: { providerId: 'compat', modelId: 'embed' }, roots }, signal);
    assert.equal(indexed.embeddings, true);
    assert.equal(indexed.warnings, undefined);
    assert.equal(fake.requests.compat[0].body.model, 'embed');
    assert.equal(fake.requests.compat[0].authorization, 'Bearer fake-key-compat');
    const embedded = fake.requests.compat.reduce((sum, request) => sum + request.body.input.length, 0);
    assert.equal(embedded, 4, 'one vector per passage');

    const answer = await service.ask({ index: 'meaning', question: 'automobile', limit: 5, roots }, signal);
    assert.equal(answer.mode, 'words+meaning');
    assert.equal(answer.passages[0].file, 'docs/handbook.md');
    assert.match(answer.passages[0].text, /cars in the north garage/);
    assert.ok(!/automobile/i.test(answer.passages[0].text));
    assert.equal(fake.requests.compat.at(-1).body.input[0], 'automobile', 'the question is embedded too');

    // The model is kept in the index: a changed file gets its vectors on ask.
    await fs.appendFile(path.join(root, 'docs', 'handbook.md'), '\nA refund is paid within a week.\n');
    const refund = await service.ask({ index: 'meaning', question: 'payment', limit: 1, roots }, signal);
    assert.deepEqual(refund.refreshed, { added: 0, changed: 1, removed: 0 });
    assert.equal(refund.mode, 'words+meaning');
});

test('Google batchEmbedContents gives vectors too; a protocol without embeddings keeps the index words-only with a warning', async t => {
    const { root, roots } = await workspace(t);
    const { fake, providers } = await embeddingProviders(t);
    const service = new FlowKnowledgeService({ workspaceRoot: root, providers });

    const google = await service.index({ index: 'google', folder: 'docs', patterns: [], embeddings: { providerId: 'google', modelId: 'embed' }, roots }, signal);
    assert.equal(google.embeddings, true);
    assert.equal(fake.requests.google[0].apiKey, 'fake-key-google');
    assert.equal(fake.requests.google[0].body.requests[0].model, 'models/embed');
    const answer = await service.ask({ index: 'google', question: 'vehicles', limit: 5, roots }, signal);
    assert.equal(answer.mode, 'words+meaning');
    assert.equal(answer.passages[0].file, 'docs/handbook.md');

    const refused = await service.index({ index: 'other', folder: 'docs', patterns: [], embeddings: { providerId: 'anthropic', modelId: 'embed' }, roots }, signal);
    assert.equal(refused.embeddings, false);
    assert.deepEqual(refused.warnings, [message('knowledge.embeddingsUnsupported', { provider: 'anthropic', index: 'other' })]);
    assert.equal(refused.passages, 4);
    assert.equal((await service.ask({ index: 'other', question: 'toner', limit: 5, roots }, signal)).mode, 'words');
});

function knowledgeGraph(nodes) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'knowledge-run', name: 'Knowledge run', start: nodes[0].id,
        nodes: [...nodes, { id: 'end', type: 'end', label: 'End' }],
        edges: [],
        permissions: { allow: ['*'] },
        budget: { maxSteps: 10, maxDurationMs: 60_000 }
    };
}

test('the Knowledge block indexes and asks in a real run, inside the file roots', async t => {
    const { root } = await workspace(t);
    const services = createBlockServices(createFeatureContext(root, {}));
    assert.ok(services.knowledge, 'the feature gives the knowledge service');
    const result = await runFlowStudioGraph({
        graph: knowledgeGraph([
            { id: 'index', type: 'knowledge', label: 'Index', knowledge: { operation: 'index', index: 'office', folder: 'docs', outputPath: 'indexed' }, next: 'ask' },
            { id: 'ask', type: 'knowledge', label: 'Ask', knowledge: { operation: 'ask', index: 'office', question: 'What is the {{what}}?', limit: 2, outputPath: 'passages' }, next: 'end' }
        ]),
        input: { what: 'calibration code' }, workspaceRoot: root, services
    });
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finalContext.indexed.files, 3);
    assert.equal(result.finalContext.passages.question, 'What is the calibration code?');
    assert.equal(result.finalContext.passages.passages.length, 2);
    assert.equal(result.finalContext.passages.passages[0].file, 'docs/manual.pdf');
    assert.match(result.finalContext.passages.passages[0].text, /ZEBRA-42/);

    const outside = await runFlowStudioGraph({
        graph: knowledgeGraph([{ id: 'index', type: 'knowledge', label: 'Index', knowledge: { operation: 'index', index: 'x', folder: '..', outputPath: 'indexed' }, next: 'end' }]),
        input: {}, workspaceRoot: root, services
    });
    assert.equal(outside.status, 'failed');
});

async function flow(args, cwd) {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd, env: { ...process.env, FORCE_COLOR: '0', FLOW_LOCALE: 'en' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const [code] = await once(child, 'exit');
    return { code, stdout, stderr };
}

test('flow knowledge index and ask print one JSON object; a bad call exits 1', async t => {
    const { root } = await workspace(t);
    const indexed = await flow(['knowledge', 'index', 'office', '--folder', 'docs', '--pattern', '*.md', '--pattern', '*.pdf', '--json', '--workspace', root], root);
    assert.equal(indexed.code, 0, indexed.stderr);
    const result = JSON.parse(indexed.stdout);
    assert.equal(result.ok, true);
    assert.deepEqual([result.result.files, result.result.passages], [2, 3]);

    const asked = await flow(['knowledge', 'ask', 'office', 'toner', 'cartridge', '--limit', '1', '--json', '--workspace', root], root);
    assert.equal(asked.code, 0, asked.stderr);
    const answer = JSON.parse(asked.stdout).answer;
    assert.equal(answer.question, 'toner cartridge');
    assert.deepEqual(answer.passages.map(passage => [passage.file, passage.page]), [['docs/manual.pdf', 2]]);

    const text = await flow(['knowledge', 'ask', 'office', 'toner', '--workspace', root], root);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /1\. docs\/manual\.pdf \(page 2,/);

    const bad = await flow(['knowledge', 'ask', 'office', 'x', '--limit', '99', '--json', '--workspace', root], root);
    assert.equal(bad.code, 1);
    assert.equal(JSON.parse(bad.stdout).ok, false);
    const missing = await flow(['knowledge', 'ask', 'nothing', 'x', '--json', '--workspace', root], root);
    assert.equal(missing.code, 1);
    assert.equal(JSON.parse(missing.stdout).error, message('knowledge.indexMissing', { index: 'nothing' }));
});
