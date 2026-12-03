// Builds a packaged app for the host checks: a copy of the host template with a payload, the manifest and the
// trailer appended (the layout `flow pack` writes; see flow-studio-host/src-tauri/src/package.rs).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const MAGIC = Buffer.from('FLOWPAK1', 'ascii');

/**
 * @param {object} spec
 * @param {string} spec.template  host template executable
 * @param {string} spec.out       app executable to write
 * @param {{ id: string, name: string, version?: string }} spec.app
 * @param {'embedded'|'shared'} spec.mode
 * @param {'installer'|'portable'} spec.output
 * @param {Array<{ path: string, data: Buffer|string, gzip?: boolean }>} spec.files  paths under runtime/ or workspace/
 * @param {string} spec.entry     runtime entry, relative to runtime/
 * @param {string} spec.graph     graph path, relative to workspace/
 */
export function buildApp({ template, out, app, mode, output, files, entry, graph, options = {}, secrets = [], runtimeVersion = '1.74.0', minVersion = runtimeVersion }) {
    const chunks = [];
    const entries = [];
    let offset = 0;
    for (const file of files) {
        const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
        const stored = file.gzip ? gzipSync(data) : data;
        entries.push({ path: file.path, offset, length: stored.length, size: data.length, compression: file.gzip ? 'gzip' : 'none', sha256: createHash('sha256').update(data).digest('hex') });
        chunks.push(stored);
        offset += stored.length;
    }
    const manifest = Buffer.from(JSON.stringify({
        format: 1,
        app: { version: '1.0.0', publisher: 'Flow checks', ...app },
        flowVersion: runtimeVersion,
        output,
        runtime: { mode, version: runtimeVersion, minVersion, entry },
        graph,
        options,
        secrets,
        files: entries
    }));
    const trailer = Buffer.alloc(32);
    MAGIC.copy(trailer, 0);
    trailer.writeBigUInt64LE(BigInt(manifest.length), 8);
    trailer.writeBigUInt64LE(BigInt(offset), 16);
    writeFileSync(out, Buffer.concat([readFileSync(template), ...chunks, manifest, trailer]));
    return out;
}
