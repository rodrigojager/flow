'use strict';

// The `documents` feature (D1): the readers, the PDF and Word writers, the sheet conversions, the file roots, the
// Documents block in a real run, `flow documents`, and pdf.js and mammoth loaded only on first use.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { FLOW_GRAPH_FORMAT, runFlowStudioGraph, setLocale, t: message } = require('../../flow-studio-shared/lib');
const { createBlockServices, createFeatureContext } = require('../lib/features/index');
const { FlowDocumentsService, imageInfo, markdownToBlocks } = require('../lib/features/documents/index');

setLocale('en');

const FIXTURES = path.join(__dirname, 'fixtures', 'documents');
const CLI_ENTRY = path.join(__dirname, '..', 'lib', 'index.js');
const LIB = path.join(__dirname, '..', 'lib');
const signal = new AbortController().signal;

/** A workspace holding a copy of the fixtures under `docs/`. */
async function workspace(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-documents-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.cp(FIXTURES, path.join(root, 'docs'), { recursive: true });
    return { root, roots: { workspaceRoot: root, graph: [root] } };
}

/** A tiny valid PNG (2x1, RGB) built by hand. */
function tinyPng() {
    const crcTable = Array.from({ length: 256 }, (_unused, n) => {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = bytes => {
        let c = 0xffffffff;
        for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
        return Buffer.concat([length, body, sum]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(2, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 2;
    const pixels = zlib.deflateSync(Buffer.from([0, 255, 0, 0, 0, 0, 255]));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

test('reads each fixture: the PDF pages and the no-text warning, the Word table, both sheets, the CSV rows, md and html', async t => {
    const { roots } = await workspace(t);
    const service = new FlowDocumentsService();

    const pdf = await service.read({ path: 'docs/invoice.pdf', roots }, signal);
    assert.equal(pdf.format, 'pdf');
    assert.equal(pdf.path, 'docs/invoice.pdf');
    assert.equal(pdf.pages.length, 2);
    assert.match(pdf.pages[0].text, /Invoice INV-2026-0042/);
    assert.match(pdf.pages[0].text, /Total: 1234\.50/);
    assert.equal(pdf.pages[1].text, '');
    assert.deepEqual(pdf.warnings, [message('blocks.documents.noTextLayer', { page: 2 })]);
    assert.match(pdf.text, /Customer: Example Supplies Ltd/);

    const word = await service.read({ path: 'docs/report.docx', roots }, signal);
    assert.equal(word.format, 'docx');
    assert.deepEqual(word.tables, [[['Region', 'Revenue'], ['North', '1200'], ['South', '950']]]);
    assert.match(word.text, /Quarterly report/);
    assert.match(word.text, /Sales grew in every region/);
    assert.match(word.text, /North\t1200/);
    assert.deepEqual(word.warnings, []);

    const excel = await service.read({ path: 'docs/sales.xlsx', roots }, signal);
    assert.deepEqual(excel.sheets.map(sheet => sheet.name), ['Q1', 'Q2']);
    assert.deepEqual(excel.sheets[0].columns, ['Product', 'Units', 'Price']);
    assert.deepEqual(excel.sheets[0].rows, [{ Product: 'Paper', Units: 10, Price: 4.5 }, { Product: 'Pens', Units: 25, Price: 1.2 }, { Product: 'Folders', Units: 8, Price: 2.75 }]);
    assert.deepEqual(excel.sheets[1].rows, [{ Product: 'Paper', Units: 14, Price: 4.5 }, { Product: 'Stapler', Units: 3, Price: 12 }]);
    const oneSheet = await service.read({ path: 'docs/sales.xlsx', sheet: 'Q2', roots }, signal);
    assert.deepEqual(oneSheet.sheets.map(sheet => sheet.name), ['Q2']);
    await assert.rejects(service.read({ path: 'docs/sales.xlsx', sheet: 'Q9', roots }, signal), new RegExp(message('documents.sheetMissing', { sheet: 'Q9' })));

    const csv = await service.read({ path: 'docs/rows.csv', roots }, signal);
    assert.deepEqual(csv.columns, ['name', 'city', 'note']);
    assert.equal(csv.rows.length, 3);
    assert.deepEqual(csv.rows[0], { name: 'Ana', city: 'São Paulo', note: 'likes "quotes", commas' });
    assert.match(csv.rows[1].note, /^two\r?\nlines$/);
    assert.deepEqual(csv.rows[2], { name: 'Carla', city: 'Porto Alegre', note: '' });

    const markdown = await service.read({ path: 'docs/notes.md', roots }, signal);
    assert.equal(markdown.format, 'md');
    assert.match(markdown.text, /^# Meeting notes/);
    const html = await service.read({ path: 'docs/page.html', roots }, signal);
    assert.equal(html.format, 'html');
    assert.match(html.text, /Service status/);
    assert.match(html.text, /operational/);
    assert.doesNotMatch(html.text, /hidden|color: red/);
});

test('converts notes.md and page.html to PDF and to Word, and the text reads back', async t => {
    const { roots } = await workspace(t);
    const service = new FlowDocumentsService();
    const expectations = {
        'docs/notes.md': ['Meeting notes', 'new plan', 'Ship the ação module first', 'Bruno', 'Release', 'npm run build', 'Next meeting on Friday.'],
        'docs/page.html': ['Service status', 'operational', 'API: up', 'Uptime', '99.5%', 'Last checked today.']
    };
    for (const [source, phrases] of Object.entries(expectations)) {
        for (const to of ['pdf', 'docx']) {
            const written = await service.convert({ path: source, to, roots }, signal);
            assert.equal(written.format, to);
            assert.equal(written.path, source.replace(/\.(md|html)$/, `.${to}`));
            const stat = await fs.stat(path.join(roots.workspaceRoot, written.path));
            assert.equal(written.bytes, stat.size);
            const back = await service.read({ path: written.path, roots }, signal);
            const text = back.text.replace(/\s+/g, ' ');
            for (const phrase of phrases) assert.ok(text.includes(phrase), `${source} -> ${to} keeps "${phrase}": ${text}`);
            assert.doesNotMatch(text, /hidden/);
            if (to === 'docx' && source.endsWith('.md')) assert.deepEqual(back.tables, [[['Owner', 'Task'], ['Ana', 'Budget'], ['Bruno', 'Release']]]);
            if (to === 'pdf') assert.deepEqual(back.warnings, []);
        }
    }
    const targeted = await service.convert({ path: 'docs/notes.md', to: 'pdf', target: 'out/nested/notes-copy.pdf', roots }, signal);
    assert.equal(targeted.path, 'out/nested/notes-copy.pdf');
});

test('a long Markdown document breaks pages, and a local PNG is embedded in PDF and Word', async t => {
    const { root, roots } = await workspace(t);
    await fs.writeFile(path.join(root, 'docs', 'dot.png'), tinyPng());
    assert.deepEqual(imageInfo(tinyPng()), { type: 'png', width: 2, height: 1 });
    const rows = Array.from({ length: 120 }, (_unused, index) => `| item ${index + 1} | ${'word '.repeat(12)} |`).join('\n');
    await fs.writeFile(path.join(root, 'docs', 'long.md'), `# Long\n\n![a dot](dot.png)\n\n| Name | Text |\n| --- | --- |\n${rows}\n\nThe end.\n`);
    const blocks = markdownToBlocks(await fs.readFile(path.join(root, 'docs', 'long.md'), 'utf8'));
    assert.deepEqual(blocks.map(block => block.kind), ['heading', 'image', 'table', 'paragraph']);
    const service = new FlowDocumentsService();
    await service.convert({ path: 'docs/long.md', to: 'pdf', roots }, signal);
    const back = await service.read({ path: 'docs/long.pdf', roots }, signal);
    assert.ok(back.pages.length >= 3, `pages: ${back.pages.length}`);
    assert.match(back.pages[back.pages.length - 1].text, /The end\./);
    assert.ok(back.pages.slice(1).every(page => /Name/.test(page.text)), 'the header row repeats on each page');
    const pdfBytes = await fs.readFile(path.join(root, 'docs', 'long.pdf'));
    assert.match(pdfBytes.toString('latin1'), /\/Subtype\s*\/Image/);
    await service.convert({ path: 'docs/long.md', to: 'docx', roots }, signal);
    const docxBytes = await fs.readFile(path.join(root, 'docs', 'long.docx'));
    assert.ok(docxBytes.includes(Buffer.from('word/media/')), 'the Word file holds the image');
});

test('converts sales.xlsx to CSV and that CSV back to Excel with the same rows', async t => {
    const { roots } = await workspace(t);
    const service = new FlowDocumentsService();
    const csv = await service.convert({ path: 'docs/sales.xlsx', to: 'csv', roots }, signal);
    assert.equal(csv.path, 'docs/sales.csv');
    const csvText = await fs.readFile(path.join(roots.workspaceRoot, csv.path), 'utf8');
    assert.equal(csvText, 'Product,Units,Price\r\nPaper,10,4.5\r\nPens,25,1.2\r\nFolders,8,2.75\r\n');
    const q2 = await service.convert({ path: 'docs/sales.xlsx', to: 'csv', sheet: 'Q2', target: 'docs/q2.csv', roots }, signal);
    assert.match(await fs.readFile(path.join(roots.workspaceRoot, q2.path), 'utf8'), /Stapler,3,12/);

    const back = await service.convert({ path: 'docs/sales.csv', to: 'xlsx', target: 'docs/sales-again.xlsx', roots }, signal);
    assert.equal(back.format, 'xlsx');
    const original = await service.read({ path: 'docs/sales.xlsx', sheet: 'Q1', roots }, signal);
    const again = await service.read({ path: back.path, roots }, signal);
    assert.deepEqual(again.sheets[0].columns, original.sheets[0].columns);
    assert.deepEqual(again.sheets[0].rows, original.sheets[0].rows);
    assert.equal(again.sheets[0].name, 'sales');
});

test('paths outside the roots, unknown formats and unsupported pairs are refused', async t => {
    const { root, roots } = await workspace(t);
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-documents-outside-'));
    t.after(() => fs.rm(outside, { recursive: true, force: true }));
    await fs.copyFile(path.join(FIXTURES, 'notes.md'), path.join(outside, 'notes.md'));
    const service = new FlowDocumentsService();
    const refused = new RegExp(message('fileRoots.outside', { path: '.*' }).replace(/[()]/g, '\\$&'));
    await assert.rejects(service.read({ path: path.join(outside, 'notes.md'), roots }, signal), refused);
    await assert.rejects(service.read({ path: '../outside.md', roots }, signal));
    await assert.rejects(service.convert({ path: 'docs/notes.md', to: 'pdf', target: path.join(outside, 'notes.pdf'), roots }, signal), refused);
    await assert.rejects(service.convert({ path: path.join(outside, 'notes.md'), to: 'pdf', roots }, signal), refused);
    const narrowed = { ...roots, node: [path.join(root, 'docs', 'missing-sub')] };
    await assert.rejects(service.read({ path: 'docs/notes.md', roots: narrowed }, signal));
    await assert.rejects(service.convert({ path: 'docs/report.docx', to: 'pdf', roots }, signal), new RegExp(message('blocks.documents.pairUnsupported', { from: 'docx', to: 'pdf' }).split(':')[0]));
    await fs.writeFile(path.join(root, 'docs', 'data.json'), '{}');
    await assert.rejects(service.read({ path: 'docs/data.json', roots }, signal), /is not a document Flow reads/);
});

function documentsGraph(documents, permissions) {
    return {
        format: FLOW_GRAPH_FORMAT, id: 'documents-run', name: 'Documents run', start: 'doc',
        nodes: [
            { id: 'doc', type: 'documents', label: 'Documents', documents, next: 'end' },
            { id: 'end', type: 'end', label: 'End' }
        ],
        edges: [],
        permissions: permissions || { allow: ['*'] },
        budget: { maxSteps: 10, maxDurationMs: 60_000 }
    };
}

test('the Documents block reads into the state and converts once as a write effect with an artifact', async t => {
    const { root } = await workspace(t);
    const services = createBlockServices(createFeatureContext(root, {}));
    const read = await runFlowStudioGraph({
        graph: documentsGraph({ operation: 'read', path: 'docs/{{file}}', outputPath: 'document' }),
        input: { file: 'invoice.pdf' }, workspaceRoot: root, services
    });
    assert.equal(read.status, 'completed', read.error);
    assert.equal(read.finalContext.document.pages.length, 2);
    assert.equal(read.finalContext.document.path, 'docs/invoice.pdf');

    const converted = await runFlowStudioGraph({
        graph: documentsGraph({ operation: 'convert', path: 'docs/notes.md', to: 'docx', target: 'out/notes.docx', outputPath: 'written' }),
        input: {}, workspaceRoot: root, services
    });
    assert.equal(converted.status, 'completed', converted.error);
    const written = converted.finalContext.written;
    assert.deepEqual(Object.keys(written).sort(), ['bytes', 'format', 'path']);
    assert.equal(written.path, 'out/notes.docx');
    const artifact = converted.artifacts.find(item => item.nodeId === 'doc' && item.kind === 'file');
    assert.equal(artifact.uri, path.join(root, 'out', 'notes.docx'));

    const outside = await runFlowStudioGraph({
        graph: documentsGraph({ operation: 'read', path: '../elsewhere/notes.md', outputPath: 'document' }),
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

test('flow documents read <fixture> --json prints one object; convert writes; a bad call exits 1', async t => {
    const { root } = await workspace(t);
    const read = await flow(['documents', 'read', 'docs/invoice.pdf', '--json', '--workspace', root], root);
    assert.equal(read.code, 0, read.stderr);
    const answer = JSON.parse(read.stdout);
    assert.equal(answer.ok, true);
    assert.equal(answer.document.format, 'pdf');
    assert.equal(answer.document.pages.length, 2);
    assert.equal(answer.document.warnings.length, 1);

    const convert = await flow(['documents', 'convert', 'docs/rows.csv', '--to', 'xlsx', '--json', '--workspace', root], root);
    assert.equal(convert.code, 0, convert.stderr);
    assert.deepEqual(JSON.parse(convert.stdout).written.path, 'docs/rows.xlsx');

    const bad = await flow(['documents', 'convert', 'docs/rows.csv', '--json', '--workspace', root], root);
    assert.equal(bad.code, 1);
    assert.equal(JSON.parse(bad.stdout).ok, false);
    const outside = await flow(['documents', 'read', path.join(FIXTURES, 'notes.md'), '--json', '--workspace', root], root);
    assert.equal(outside.code, 1);
    assert.match(JSON.parse(outside.stdout).error, /outside the allowed file roots/);
});

test('pdf.js and mammoth load only on the first read', async t => {
    const { root } = await workspace(t);
    const script = [
        `const { loadedHeavyModules } = require(${JSON.stringify(path.join(LIB, 'heavy-modules.js'))});`,
        `const { FlowDocumentsService } = require(${JSON.stringify(path.join(LIB, 'features', 'documents', 'index.js'))});`,
        `const roots = { workspaceRoot: ${JSON.stringify(root)}, graph: [${JSON.stringify(root)}] };`,
        'const signal = new AbortController().signal;',
        '(async () => {',
        '  const service = new FlowDocumentsService();',
        '  const before = loadedHeavyModules();',
        '  await service.read({ path: "docs/invoice.pdf", roots }, signal);',
        '  const afterPdf = loadedHeavyModules();',
        '  await service.read({ path: "docs/report.docx", roots }, signal);',
        '  const afterWord = loadedHeavyModules();',
        '  process.stdout.write("\\nLOADED " + JSON.stringify({ before, afterPdf, afterWord }) + "\\n");',
        '})().catch(error => { console.error(error); process.exitCode = 1; });'
    ].join('\n');
    const output = execFileSync(process.execPath, ['-e', script], { cwd: root, encoding: 'utf8', windowsHide: true });
    const line = output.split(/\r?\n/).find(text => text.startsWith('LOADED '));
    assert.ok(line, output);
    const { before, afterPdf, afterWord } = JSON.parse(line.slice('LOADED '.length));
    assert.deepEqual(before, []);
    assert.ok(afterPdf.includes('pdfjs-dist') && !afterPdf.includes('mammoth'), JSON.stringify(afterPdf));
    assert.ok(afterWord.includes('mammoth'), JSON.stringify(afterWord));
    assert.equal(output.split(/\r?\n/).filter(text => text.trim()).length, 1, `pdf.js printed nothing on standard output: ${output}`);
});
