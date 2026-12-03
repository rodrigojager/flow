import { unzipSync, zipSync } from 'fflate';
import { FlowTemplateError, addTemplate, checkTemplateContent, manifestBytes, readTemplate, safeEntryName, templateError, TEMPLATE_MANIFEST_ENTRY, type FlowTemplate } from './library';

/** Limits of a package read (ADR-0012): number of entries and uncompressed bytes in total. */
export const TEMPLATE_MAX_ENTRIES = 500;
export const TEMPLATE_MAX_BYTES = 20 * 1024 * 1024;
export const TEMPLATE_LINK_TIMEOUT_MS = 30_000;
export const TEMPLATE_PACKAGE_SUFFIX = '.flow-template.zip';
const MAX_REDIRECTS = 5;
const MEGABYTES = TEMPLATE_MAX_BYTES / (1024 * 1024);

/** The zip of a template: `template.json` and every entry of its library folder (or of the shipped template). */
export async function writeTemplatePackage(id: string): Promise<Uint8Array> {
    const template = await readTemplate(id);
    const files: Record<string, Uint8Array> = { [TEMPLATE_MANIFEST_ENTRY]: manifestBytes(template.manifest) };
    for (const [name, data] of template.entries) files[name] = data;
    return zipSync(files, { level: 6 });
}

/**
 * Reads and checks a package without writing anything: entries inside the template folder, at most
 * `TEMPLATE_MAX_ENTRIES` entries and `TEMPLATE_MAX_BYTES` in total, a manifest with the template marker, matching
 * hashes and a valid graph. Answers the template as it would be imported (its id is the one of the manifest).
 */
export function parseTemplatePackage(bytes: Uint8Array): FlowTemplate {
    let count = 0;
    let declared = 0;
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, {
            filter: file => {
                count += 1;
                if (count > TEMPLATE_MAX_ENTRIES) throw templateError('tooManyEntries', { max: TEMPLATE_MAX_ENTRIES });
                const name = file.name.endsWith('/') ? file.name.slice(0, -1) : file.name;
                if (!safeEntryName(name)) throw templateError('entryOutside', { entry: file.name });
                declared += file.originalSize;
                if (declared > TEMPLATE_MAX_BYTES) throw templateError('tooLarge', { max: MEGABYTES });
                return !file.name.endsWith('/');
            }
        });
    } catch (error) {
        if (error instanceof FlowTemplateError) throw error;
        throw templateError('archiveInvalid', { detail: error instanceof Error ? error.message : String(error) });
    }
    const entries = new Map<string, Uint8Array>();
    let total = 0;
    for (const [name, data] of Object.entries(files)) {
        total += data.length;
        if (total > TEMPLATE_MAX_BYTES) throw templateError('tooLarge', { max: MEGABYTES });
        if (name !== TEMPLATE_MANIFEST_ENTRY) entries.set(name, data);
    }
    const manifest = checkTemplateContent(files[TEMPLATE_MANIFEST_ENTRY], entries);
    return { id: manifest.id, shipped: false, manifest, entries };
}

/** Checks a package and adds it to the library as a new imported template; nothing runs and nothing else is written. */
export async function readTemplatePackage(bytes: Uint8Array, source: string): Promise<FlowTemplate> {
    const { manifest, entries } = parseTemplatePackage(bytes);
    return addTemplate({
        name: manifest.name,
        description: manifest.description,
        icon: manifest.icon,
        tags: manifest.tags,
        origin: { kind: 'imported', source },
        createdAt: new Date().toISOString()
    }, entries);
}

/** https only; with `FLOW_TEST_HOOKS=1`, also http on `127.0.0.1`, so that tests serve a package without a certificate. */
function allowedLink(link: string): URL {
    let url: URL;
    try {
        url = new URL(link);
    } catch {
        throw templateError('linkInvalid', { link });
    }
    if (url.protocol === 'https:') return url;
    if (url.protocol === 'http:' && process.env.FLOW_TEST_HOOKS === '1' && url.hostname === '127.0.0.1') return url;
    throw templateError('linkScheme', { link: url.href });
}

const isTimeout = (error: unknown): boolean => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

async function readLimited(response: Response, link: string): Promise<Uint8Array> {
    if (Number(response.headers.get('content-length') || 0) > TEMPLATE_MAX_BYTES) throw templateError('linkTooLarge', { link, max: MEGABYTES });
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > TEMPLATE_MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw templateError('linkTooLarge', { link, max: MEGABYTES });
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

/**
 * Downloads a package from a link: https only, redirects followed only to https, at most `TEMPLATE_MAX_BYTES` and
 * `TEMPLATE_LINK_TIMEOUT_MS` for the whole transfer.
 */
export async function fetchTemplateLink(link: string): Promise<Uint8Array> {
    let url = allowedLink(link);
    const signal = AbortSignal.timeout(TEMPLATE_LINK_TIMEOUT_MS);
    try {
        for (let redirects = 0; ; redirects += 1) {
            const response = await fetch(url, { redirect: 'manual', signal });
            if (response.status >= 300 && response.status < 400) {
                const location = response.headers.get('location');
                if (!location || redirects >= MAX_REDIRECTS) throw templateError('linkFailed', { link, detail: `HTTP ${response.status}` });
                url = allowedLink(new URL(location, url).href);
                continue;
            }
            if (!response.ok) throw templateError('linkFailed', { link, detail: `HTTP ${response.status}` });
            return await readLimited(response, link);
        }
    } catch (error) {
        if (error instanceof FlowTemplateError) throw error;
        if (isTimeout(error)) throw templateError('linkTimeout', { link, seconds: TEMPLATE_LINK_TIMEOUT_MS / 1000 });
        throw templateError('linkFailed', { link, detail: error instanceof Error ? error.message : String(error) });
    }
}
