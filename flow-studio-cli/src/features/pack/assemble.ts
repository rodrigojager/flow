import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { t } from '@cybervinci/flow-shared';
import { isSea } from '../../sea';
import type { FlowPackFile, FlowPackManifest, FlowPackManifestFile } from './manifest';

const execFileAsync = promisify(execFile);
const gzipAsync = promisify(gzip);

/** Node's SEA sentinel, assembled at run time: the literal must occur only once in a SEA executable, and this module is part of the runtime bundle. */
const SEA_FUSE = ['NODE', 'SEA', 'FUSE', 'fce680ab2cc467b6e072b8b5df1996b2'].join('_');

/** Trailer the host reads from the end of its file (`flow-studio-host/src-tauri/src/package.rs`). */
export const PACK_TRAILER_MAGIC = 'FLOWPAK1';
export const PACK_TRAILER_SIZE = 32;

/** Written by `scripts/build-runtime.mjs` into `lib/runtime/runtime.json`. */
export interface FlowRuntimeBundleInfo {
    version: string;
    buildId: string;
    /** Extracted at first start, relative to `files/`. */
    files: string[];
    /** Read in place with `sea.getAsset(key)`; value relative to the runtime folder. */
    seaAssets: Record<string, string>;
}

export interface FlowRuntimeBundle {
    dir: string;
    info: FlowRuntimeBundleInfo;
}

function firstExisting(candidates: Array<string | undefined>): string | undefined {
    return candidates.find((candidate): candidate is string => Boolean(candidate) && existsSync(candidate as string));
}

/** The runtime bundle built with the CLI (`lib/runtime`), or the folder named by `FLOW_PACK_RUNTIME_DIR`. */
export async function locateRuntimeBundle(): Promise<FlowRuntimeBundle> {
    const candidates = [process.env.FLOW_PACK_RUNTIME_DIR?.trim(), path.resolve(__dirname, '..', '..', 'runtime')];
    const dir = firstExisting(candidates.map(candidate => candidate && path.join(candidate, 'runtime.json')));
    if (!dir) throw new Error(t('pack.runtimeMissing', { paths: candidates.filter(Boolean).join(', ') }));
    const info = JSON.parse(await fs.readFile(dir, 'utf8')) as FlowRuntimeBundleInfo;
    return { dir: path.dirname(dir), info };
}

/**
 * The prebuilt host template: `FLOW_PACK_HOST_TEMPLATE`, the Cargo release build when running from the repository,
 * then the copy vendored into the CLI package (`lib/host/flow-host.exe`).
 */
export function locateHostTemplate(): string {
    const candidates = [
        process.env.FLOW_PACK_HOST_TEMPLATE?.trim(),
        path.resolve(__dirname, '..', '..', '..', '..', 'flow-studio-host', 'src-tauri', 'target', 'release', 'flow-host.exe'),
        path.resolve(__dirname, '..', '..', 'host', 'flow-host.exe')
    ];
    const found = firstExisting(candidates);
    if (!found) throw new Error(t('pack.hostMissing', { paths: candidates.filter(Boolean).join(', ') }));
    return found;
}


/** `node --build-sea` exists from Node 25.5; older versions write a blob that postject injects into a copy of node. */
function supportsBuildSea(version = process.versions.node): boolean {
    const [major, minor] = version.split('.').map(Number);
    return major > 25 || (major === 25 && minor >= 5);
}

/**
 * Assembles the runtime executable at pack time: a Node single executable application made from the running Node
 * executable, with the runtime bundle as its main script and the Studio, templates and chart files as assets.
 */
export async function buildRuntimeExecutable(bundle: FlowRuntimeBundle, outFile: string, workDir: string): Promise<void> {
    if (isSea()) throw new Error(t('pack.runtimeFromSea'));
    const assets: Record<string, string> = { 'runtime.json': path.join(bundle.dir, 'runtime.json') };
    for (const key of bundle.info.files) assets[key] = path.join(bundle.dir, 'files', ...key.split('/'));
    for (const [key, relative] of Object.entries(bundle.info.seaAssets)) assets[key] = path.join(bundle.dir, relative);
    const config = {
        main: path.join(bundle.dir, 'sea-main.cjs'),
        mainFormat: 'commonjs',
        disableExperimentalSEAWarning: true,
        useCodeCache: true,
        assets
    };
    const configFile = path.join(workDir, 'sea-config.json');
    if (supportsBuildSea()) {
        await fs.writeFile(configFile, JSON.stringify({ ...config, output: outFile }));
        await execFileAsync(process.execPath, ['--build-sea', configFile], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
        return;
    }
    const blob = path.join(workDir, 'sea-prep.blob');
    await fs.writeFile(configFile, JSON.stringify({ ...config, output: blob }));
    await execFileAsync(process.execPath, ['--experimental-sea-config', configFile], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    await fs.copyFile(process.execPath, outFile);
    const { inject } = require('postject') as { inject(file: string, resource: string, data: Buffer, options: Record<string, unknown>): Promise<void> };
    await inject(outFile, 'NODE_SEA_BLOB', await fs.readFile(blob), { sentinelFuse: SEA_FUSE });
}

export interface FlowHostResourceInfo {
    productName: string;
    fileDescription: string;
    companyName: string;
    version: string;
    originalFilename: string;
}

/** Writes the icon (every icon group of the template) and the version information into a copy of the host bytes. */
export async function setHostResources(host: Buffer, ico: Buffer, info: FlowHostResourceInfo): Promise<Buffer> {
    const ResEdit = await (require('resedit/cjs') as typeof import('resedit/cjs')).load();
    const exe = ResEdit.NtExecutable.from(host, { ignoreCert: true });
    const resource = ResEdit.NtExecutableResource.from(exe);
    const icons = ResEdit.Data.IconFile.from(ico).icons.map(item => item.data);
    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(resource.entries);
    const targets = groups.length ? groups.map(group => ({ id: group.id, lang: group.lang })) : [{ id: 1, lang: 1033 }];
    for (const target of targets) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resource.entries, target.id, target.lang, icons);

    const versionInfo = ResEdit.Resource.VersionInfo.fromEntries(resource.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
    const [major, minor, patch] = info.version.split(/[.-]/).map(part => Number(part) || 0);
    versionInfo.setFileVersion(major, minor, patch, 0);
    versionInfo.setProductVersion(major, minor, patch, 0);
    const languages = versionInfo.getAllLanguagesForStringValues();
    const strings = {
        ProductName: info.productName,
        FileDescription: info.fileDescription,
        CompanyName: info.companyName,
        FileVersion: info.version,
        ProductVersion: info.version,
        OriginalFilename: info.originalFilename,
        InternalName: info.productName
    };
    for (const language of languages.length ? languages : [{ lang: 1033, codepage: 1200 }]) versionInfo.setStringValues(language, strings);
    versionInfo.outputToResourceEntries(resource.entries);
    resource.outputResource(exe);
    return Buffer.from(exe.generate());
}

export interface FlowPackWriteResult {
    manifest: FlowPackManifest;
    size: number;
    hostSize: number;
    /** Stored bytes of each payload file, by payload path. */
    stored: Record<string, number>;
}

/**
 * Writes the app: the host bytes, the payload (files back to back, gzip when asked), the manifest JSON and the
 * 32-byte trailer (`FLOWPAK1`, manifest length, payload length, all little-endian u64). Written to a temporary file
 * first, then renamed over `outFile`.
 */
export async function writePackage(outFile: string, host: Buffer, files: FlowPackFile[], manifest: Omit<FlowPackManifest, 'files'>): Promise<FlowPackWriteResult> {
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    const temporary = `${outFile}.${process.pid}.partial`;
    const handle = await fs.open(temporary, 'w');
    const entries: FlowPackManifestFile[] = [];
    const stored: Record<string, number> = {};
    let offset = 0;
    try {
        await handle.write(host);
        for (const file of files) {
            const data = file.data ?? await fs.readFile(file.source as string);
            const body = file.gzip ? await gzipAsync(data, { level: 6 }) : data;
            await handle.write(body);
            entries.push({ path: file.path, offset, length: body.length, size: data.length, compression: file.gzip ? 'gzip' : 'none', sha256: createHash('sha256').update(data).digest('hex') });
            stored[file.path] = body.length;
            offset += body.length;
        }
        const complete: FlowPackManifest = { ...manifest, files: entries };
        const manifestBytes = Buffer.from(JSON.stringify(complete), 'utf8');
        const trailer = Buffer.alloc(PACK_TRAILER_SIZE);
        trailer.write(PACK_TRAILER_MAGIC, 0, 'ascii');
        trailer.writeBigUInt64LE(BigInt(manifestBytes.length), 8);
        trailer.writeBigUInt64LE(BigInt(offset), 16);
        await handle.write(manifestBytes);
        await handle.write(trailer);
        await handle.close();
        await fs.rm(outFile, { force: true });
        await fs.rename(temporary, outFile);
        return { manifest: complete, size: host.length + offset + manifestBytes.length + PACK_TRAILER_SIZE, hostSize: host.length, stored };
    } catch (error) {
        await handle.close().catch(() => undefined);
        await fs.rm(temporary, { force: true });
        throw error;
    }
}

/** Reads the manifest and the host part back from a packed app (the layout `writePackage` produces). */
export async function readPackage(file: string): Promise<{ manifest: FlowPackManifest; host: Buffer; payloadStart: number }> {
    const bytes = await fs.readFile(file);
    const trailer = bytes.subarray(bytes.length - PACK_TRAILER_SIZE);
    if (trailer.subarray(0, 8).toString('ascii') !== PACK_TRAILER_MAGIC) throw new Error(t('pack.notAPackage', { file }));
    const manifestLength = Number(trailer.readBigUInt64LE(8));
    const payloadLength = Number(trailer.readBigUInt64LE(16));
    const manifestStart = bytes.length - PACK_TRAILER_SIZE - manifestLength;
    const payloadStart = manifestStart - payloadLength;
    return {
        manifest: JSON.parse(bytes.subarray(manifestStart, manifestStart + manifestLength).toString('utf8')) as FlowPackManifest,
        host: bytes.subarray(0, payloadStart),
        payloadStart
    };
}
