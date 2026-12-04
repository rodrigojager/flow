'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { FLOW_GRAPH_FORMAT, fileRootsOf, resolveInsideFileRoots, setLocale, workspaceRelative } = require('../lib');

function workspace() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-file-roots-')));
    fs.mkdirSync(path.join(root, 'inbox'), { recursive: true });
    fs.mkdirSync(path.join(root, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(root, 'inbox', 'invoice.txt'), 'invoice');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'notes');
    return root;
}

function graph(fileRoots) {
    return { format: FLOW_GRAPH_FORMAT, id: 'g', name: 'g', start: 'n', nodes: [], edges: [], ...(fileRoots ? { permissions: { fileRoots } } : {}) };
}

test('without graph roots the workspace is the root, and node roots narrow it', () => {
    const node = { id: 'n', type: 'documents', label: 'n', permissions: { fileRoots: ['inbox'] } };
    assert.deepEqual(fileRootsOf(graph(), { id: 'n', type: 'documents', label: 'n' }, 'W'), { workspaceRoot: 'W', graph: ['W'] });
    assert.deepEqual(fileRootsOf(graph(['data']), node, 'W'), { workspaceRoot: 'W', graph: ['data'], node: ['inbox'] });
});

test('a read inside the workspace is accepted and returned as a workspace-relative path', async (t) => {
    const root = workspace();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const roots = fileRootsOf(graph(), { id: 'n', type: 'documents', label: 'n' }, root);
    const resolved = await resolveInsideFileRoots('inbox/invoice.txt', roots, 'read');
    assert.equal(resolved, path.join(root, 'inbox', 'invoice.txt'));
    assert.equal(workspaceRelative(resolved, roots), 'inbox/invoice.txt');
});

test('".." and an absolute path outside the roots are refused', async (t) => {
    const root = workspace();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flow-file-roots-outside-')));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });
    setLocale('en');
    const roots = fileRootsOf(graph(), { id: 'n', type: 'documents', label: 'n' }, root);
    const relativeOutside = path.relative(root, path.join(outside, 'secret.txt'));
    assert.ok(relativeOutside.startsWith('..'));
    await assert.rejects(resolveInsideFileRoots(relativeOutside, roots, 'read'), /outside the allowed file roots/);
    await assert.rejects(resolveInsideFileRoots(path.join(outside, 'secret.txt'), roots, 'read'), /outside the allowed file roots/);
    await assert.rejects(resolveInsideFileRoots(path.join(outside, 'new.txt'), roots, 'write'), /outside the allowed file roots/);
});

test('a node root narrows the graph roots', async (t) => {
    const root = workspace();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const node = { id: 'n', type: 'documents', label: 'n', permissions: { fileRoots: ['inbox'] } };
    const roots = fileRootsOf(graph(['.']), node, root);
    assert.equal(await resolveInsideFileRoots('inbox/invoice.txt', roots, 'read'), path.join(root, 'inbox', 'invoice.txt'));
    await assert.rejects(resolveInsideFileRoots('notes.txt', roots, 'read'), /outside the allowed file roots/);
});

test('a write to a missing file inside a root is accepted', async (t) => {
    const root = workspace();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const roots = fileRootsOf(graph(), { id: 'n', type: 'generate_document', label: 'n' }, root);
    assert.equal(await resolveInsideFileRoots('reports/2026/invoices.xlsx', roots, 'write'), path.join(root, 'reports', '2026', 'invoices.xlsx'));
    await assert.rejects(resolveInsideFileRoots('reports/missing.txt', roots, 'read'), { code: 'ENOENT' });
});

test('no root at all is refused', async () => {
    setLocale('en');
    await assert.rejects(resolveInsideFileRoots('a.txt', {}, 'read'), /No file root allows this path/);
});
