import { createHash } from 'node:crypto';
import { existsSync, promises as fs, statSync } from 'node:fs';
import path from 'node:path';
import { FLOW_TEMPLATE_FORMAT, hasFlowFormat, t, validateFlowStudioGraph, type FlowStudioGraph } from 'flow-studio-shared';
import { defaultFlowConfigRoot } from '../../standalone-provider';
import { listPresets, type FlowInputPreset } from '../input/presets';
import { readMcpConfig, type FlowMcpServerConfig } from '../mcp/mcp-service';
import { loadLibraryIcons } from '../pack/icon';
import { appIdFromName } from '../pack/manifest';
import { FLOW_TEMPLATE_IDS, FLOW_TEMPLATES_DIR, SHIPPED_TEMPLATE_META, isFlowTemplateId, loadFlowTemplate } from './shipped';

/** The manifest of a template: `template.json` of its library folder and of its package. */
export interface FlowTemplateManifest {
    format: typeof FLOW_TEMPLATE_FORMAT;
    id: string;
    name: string;
    description: string;
    icon: string;
    tags: string[];
    origin: { kind: 'saved' | 'imported'; source?: string };
    createdAt: string;
    inspectedAt?: string;
    /** Every entry but `template.json`, with its size and SHA-256. */
    files: Array<{ path: string; size: number; sha256: string }>;
}

/** A template with its entries (package paths to bytes, `template.json` excluded). */
export interface FlowTemplate {
    id: string;
    shipped: boolean;
    manifest: FlowTemplateManifest;
    entries: Map<string, Uint8Array>;
}

/** What `saveTemplate` takes: the graph and the chosen content, as the route body and the command options give them. */
export interface FlowTemplateSaveInput {
    workspaceRoot: string;
    graph: unknown;
    graphPath?: string;
    name: unknown;
    description?: unknown;
    icon?: unknown;
    tags?: unknown;
    files?: unknown;
    presets?: unknown;
    connectors?: unknown;
}

export const TEMPLATE_MANIFEST_ENTRY = 'template.json';
export const TEMPLATE_GRAPH_ENTRY = 'flow.graph.json';
export const TEMPLATE_PRESETS_ENTRY = 'presets.json';
export const TEMPLATE_CONNECTORS_ENTRY = 'connectors.json';
export const TEMPLATE_FILES_PREFIX = 'files/';

/** Template ids are slugs; these ones are route words of `/api/templates/<word>`. */
const TEMPLATE_ID = /^[a-z0-9-]{1,64}$/;
const RESERVED_IDS = new Set(['candidates', 'import']);
const NAME_MAX = 80;
const DESCRIPTION_MAX = 2000;
const TAGS_MAX = 20;
const TAG_MAX = 32;
const DEFAULT_ICON = 'sparkles';

/** A refusal of a template operation: `code` is `template.<reason>` and `status` the HTTP status a route answers. */
export class FlowTemplateError extends Error {
    constructor(readonly code: string, message: string, readonly status = 400) {
        super(message);
        this.name = 'FlowTemplateError';
    }
}

/** Throws the refusal `template.<reason>` with the message `templates.error.<reason>`. */
export function templateError(reason: string, params: Record<string, string | number> = {}, status = 400): FlowTemplateError {
    return new FlowTemplateError(`template.${reason}`, t(`templates.error.${reason}`, params), status);
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const jsonBytes = (value: unknown): Uint8Array => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');

/** A list given as an array or as comma-separated text. */
export function listOption(value: unknown): string[] {
    const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
    return [...new Set(items.flatMap(item => String(item).split(',')).map(item => item.trim()).filter(Boolean))];
}

/** `<config>/templates`: the per-user library, one folder per template laid out as its package. */
export function templateLibraryRoot(): string {
    return path.join(defaultFlowConfigRoot(), 'templates');
}

export function isTemplateId(id: string): boolean {
    return TEMPLATE_ID.test(id);
}

/**
 * The entry name when `name` is a relative path that stays inside the template folder (forward slashes, no `.`,
 * `..`, empty or drive segments, no characters Windows refuses); undefined otherwise.
 */
export function safeEntryName(name: string): string | undefined {
    if (!name || name.length > 512 || name.startsWith('/') || /[\\:*?"<>|\u0000-\u001f]/.test(name)) return undefined;
    const segments = name.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[. ]$/.test(segment))) return undefined;
    const base = path.resolve('/template');
    const resolved = path.resolve(base, ...segments);
    return resolved.startsWith(`${base}${path.sep}`) ? name : undefined;
}

/** Workspace folders whose files would act without the person's consent (connectors, git hooks) when written. */
const PROTECTED_FOLDERS = new Set(['.git', '.flow-studio']);

/**
 * True when a workspace-relative file may not travel with a template: anything under `.git/` or `.flow-studio/`, and
 * `.env` files other than `.env.example`, which hold secret values (ADR-0010, ADR-0012).
 */
export function isProtectedTemplateFile(relative: string): boolean {
    const segments = relative.split('/');
    const base = (segments[segments.length - 1] || '').toLowerCase();
    // A Windows short name (GIT~1) could resolve to a protected folder, so `~<digit>` segments are refused too.
    if (segments.some(segment => PROTECTED_FOLDERS.has(segment.toLowerCase()) || /~\d/.test(segment))) return true;
    return (base === '.env' || base.startsWith('.env.')) && base !== '.env.example';
}

/** The first env variable a connector sets as plain text (not a vault reference), which may not go along with a template. */
export function plainEnvVariable(server: FlowMcpServerConfig | undefined): string | undefined {
    return Object.entries(server?.env || {}).find(([, value]) => typeof value === 'string' && value !== '')?.[0];
}

/** The manifest listing every entry with its size and hash. */
function manifestFor(meta: Omit<FlowTemplateManifest, 'format' | 'files'>, entries: Map<string, Uint8Array>): FlowTemplateManifest {
    const files = [...entries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, data]) => ({ path: name, size: data.length, sha256: sha256(data) }));
    return { format: FLOW_TEMPLATE_FORMAT, ...meta, files };
}

export function manifestBytes(manifest: FlowTemplateManifest): Uint8Array {
    return jsonBytes(manifest);
}

function parseJson(data: Uint8Array | undefined): unknown {
    if (!data) return undefined;
    try {
        return JSON.parse(Buffer.from(data).toString('utf8')) as unknown;
    } catch {
        return undefined;
    }
}

/**
 * Checks a manifest against its entries: the template marker, every entry listed with a matching size and hash and
 * nothing unlisted, and a graph that validates. Answers the normalized manifest.
 */
export function checkTemplateContent(manifestData: Uint8Array | undefined, entries: Map<string, Uint8Array>): FlowTemplateManifest {
    if (!manifestData) throw templateError('manifestMissing');
    const manifest = parseJson(manifestData);
    if (!hasFlowFormat(manifest, FLOW_TEMPLATE_FORMAT) || !isRecord(manifest) || !Array.isArray(manifest.files) || !text(manifest.name)) throw templateError('formatInvalid');
    const listed = new Set<string>();
    for (const item of manifest.files as unknown[]) {
        const name = isRecord(item) && typeof item.path === 'string' ? item.path : '';
        const data = entries.get(name);
        if (!data || !isRecord(item) || item.size !== data.length || item.sha256 !== sha256(data)) throw templateError('hashMismatch', { entry: name || '?' });
        listed.add(name);
    }
    for (const name of entries.keys()) if (!listed.has(name)) throw templateError('hashMismatch', { entry: name });
    for (const name of listed) {
        if (name.startsWith(TEMPLATE_FILES_PREFIX) && isProtectedTemplateFile(name.slice(TEMPLATE_FILES_PREFIX.length))) throw templateError('fileProtected', { file: name.slice(TEMPLATE_FILES_PREFIX.length) });
    }
    const graph = parseJson(entries.get(TEMPLATE_GRAPH_ENTRY));
    if (!isRecord(graph)) throw templateError('graphInvalid', { detail: TEMPLATE_GRAPH_ENTRY });
    const validation = validateFlowStudioGraph(graph as unknown as FlowStudioGraph);
    if (!validation.valid) throw templateError('graphInvalid', { detail: validation.errors.map(issue => issue.message).join('; ') });
    const origin = isRecord(manifest.origin) && manifest.origin.kind === 'imported' ? 'imported' : 'saved';
    return {
        format: FLOW_TEMPLATE_FORMAT,
        id: typeof manifest.id === 'string' && isTemplateId(manifest.id) ? manifest.id : appIdFromName(text(manifest.name)),
        name: text(manifest.name).slice(0, NAME_MAX),
        description: text(manifest.description).slice(0, DESCRIPTION_MAX),
        icon: text(manifest.icon) || DEFAULT_ICON,
        tags: listOption(manifest.tags).slice(0, TAGS_MAX),
        origin: { kind: origin, ...(isRecord(manifest.origin) && typeof manifest.origin.source === 'string' ? { source: manifest.origin.source } : {}) },
        createdAt: text(manifest.createdAt) || new Date(0).toISOString(),
        ...(typeof manifest.inspectedAt === 'string' ? { inspectedAt: manifest.inspectedAt } : {}),
        files: (manifest.files as FlowTemplateManifest['files']).map(item => ({ path: item.path, size: item.size, sha256: item.sha256 }))
    };
}

export function templateGraph(template: FlowTemplate): FlowStudioGraph {
    return parseJson(template.entries.get(TEMPLATE_GRAPH_ENTRY)) as FlowStudioGraph;
}

export function templatePresets(template: FlowTemplate): FlowInputPreset[] {
    const document = parseJson(template.entries.get(TEMPLATE_PRESETS_ENTRY));
    return isRecord(document) && Array.isArray(document.presets) ? document.presets.filter((preset): preset is FlowInputPreset => isRecord(preset) && typeof preset.name === 'string') : [];
}

export function templateConnectors(template: FlowTemplate): Record<string, FlowMcpServerConfig> {
    const document = parseJson(template.entries.get(TEMPLATE_CONNECTORS_ENTRY));
    return isRecord(document) && isRecord(document.servers) ? document.servers as Record<string, FlowMcpServerConfig> : {};
}

/** The workspace paths of the files the template brings. */
export function templateFiles(template: FlowTemplate): string[] {
    return [...template.entries.keys()].filter(name => name.startsWith(TEMPLATE_FILES_PREFIX)).map(name => name.slice(TEMPLATE_FILES_PREFIX.length)).sort();
}

function shippedTemplate(id: (typeof FLOW_TEMPLATE_IDS)[number]): FlowTemplate {
    const graph = loadFlowTemplate(id);
    const entries = new Map([[TEMPLATE_GRAPH_ENTRY, jsonBytes(graph)]]);
    const { icon, tags } = SHIPPED_TEMPLATE_META[id];
    const createdAt = statSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`)).mtime.toISOString();
    return { id, shipped: true, entries, manifest: manifestFor({ id, name: graph.name, description: graph.description || '', icon, tags, origin: { kind: 'saved' }, createdAt }, entries) };
}

async function readFolder(id: string): Promise<FlowTemplate> {
    const folder = path.join(templateLibraryRoot(), id);
    const manifestData = await fs.readFile(path.join(folder, TEMPLATE_MANIFEST_ENTRY)).catch(() => undefined);
    const listed = parseJson(manifestData);
    const entries = new Map<string, Uint8Array>();
    for (const item of isRecord(listed) && Array.isArray(listed.files) ? listed.files as unknown[] : []) {
        const name = isRecord(item) && typeof item.path === 'string' ? safeEntryName(item.path) : undefined;
        if (!name) throw templateError('entryOutside', { entry: isRecord(item) ? String(item.path) : '?' });
        const data = await fs.readFile(path.join(folder, ...name.split('/'))).catch(() => undefined);
        if (data) entries.set(name, data);
    }
    const manifest = checkTemplateContent(manifestData, entries);
    return { id, shipped: false, entries, manifest: { ...manifest, id } };
}

/** The shipped templates, then the library's, by name; a folder whose manifest is not a valid template is skipped. */
export async function listTemplates(): Promise<FlowTemplate[]> {
    const shipped = FLOW_TEMPLATE_IDS.filter(id => existsSync(path.join(FLOW_TEMPLATES_DIR, `${id}.graph.json`))).map(shippedTemplate);
    const names = await fs.readdir(templateLibraryRoot(), { withFileTypes: true }).catch(() => []);
    const personal: FlowTemplate[] = [];
    for (const entry of names) {
        if (!entry.isDirectory() || !isTemplateId(entry.name) || isFlowTemplateId(entry.name)) continue;
        const template = await readFolder(entry.name).catch(() => undefined);
        if (template) personal.push(template);
    }
    return [...shipped, ...personal.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))];
}

export async function readTemplate(id: string): Promise<FlowTemplate> {
    if (isFlowTemplateId(id)) return shippedTemplate(id);
    if (!isTemplateId(id) || !existsSync(path.join(templateLibraryRoot(), id, TEMPLATE_MANIFEST_ENTRY))) throw templateError('notFound', { id }, 404);
    return readFolder(id);
}

async function personalTemplate(id: string): Promise<FlowTemplate> {
    if (isFlowTemplateId(id)) throw templateError('readOnly', { id }, 403);
    return readTemplate(id);
}

/** `base`, or `base-2`, `base-3`... when a shipped template, a route word or a library folder has it. */
function uniqueId(base: string): string {
    const root = templateLibraryRoot();
    let candidate = base;
    for (let index = 2; isFlowTemplateId(candidate) || RESERVED_IDS.has(candidate) || existsSync(path.join(root, candidate)); index += 1) {
        const suffix = `-${index}`;
        candidate = `${base.slice(0, 64 - suffix.length).replace(/-+$/, '')}${suffix}`;
    }
    return candidate;
}

/** Writes the folder of a new template in one step (a temporary folder renamed into place) and answers it. */
export async function addTemplate(meta: Omit<FlowTemplateManifest, 'format' | 'files' | 'id'>, entries: Map<string, Uint8Array>): Promise<FlowTemplate> {
    const root = templateLibraryRoot();
    await fs.mkdir(root, { recursive: true });
    const id = uniqueId(appIdFromName(meta.name));
    const manifest = manifestFor({ ...meta, id }, entries);
    const temporary = path.join(root, `.${id}-${process.pid}-${Date.now()}`);
    try {
        for (const [name, data] of entries) {
            const target = path.join(temporary, ...name.split('/'));
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, data);
        }
        await fs.mkdir(temporary, { recursive: true });
        await fs.writeFile(path.join(temporary, TEMPLATE_MANIFEST_ENTRY), manifestBytes(manifest));
        await fs.rename(temporary, path.join(root, id));
    } catch (error) {
        await fs.rm(temporary, { recursive: true, force: true });
        throw error;
    }
    return { id, shipped: false, manifest, entries };
}

async function writeManifest(template: FlowTemplate, changes: Partial<FlowTemplateManifest>): Promise<FlowTemplate> {
    const manifest = { ...template.manifest, ...changes };
    await fs.writeFile(path.join(templateLibraryRoot(), template.id, TEMPLATE_MANIFEST_ENTRY), manifestBytes(manifest));
    return { ...template, manifest };
}

function templateName(value: unknown): string {
    const name = text(value);
    if (!name || name.length > NAME_MAX) throw templateError('nameRequired', { max: NAME_MAX });
    return name;
}

export async function renameTemplate(id: string, name: unknown): Promise<FlowTemplate> {
    return writeManifest(await personalTemplate(id), { name: templateName(name) });
}

export async function deleteTemplate(id: string): Promise<void> {
    await personalTemplate(id);
    await fs.rm(path.join(templateLibraryRoot(), id), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** Records that the person read the inspection of an imported template. */
export async function markInspected(id: string): Promise<FlowTemplate> {
    return writeManifest(await personalTemplate(id), { inspectedAt: new Date().toISOString() });
}

/** True when the template was imported and its inspection was never confirmed. */
export function needsInspection(template: FlowTemplate): boolean {
    return !template.shipped && template.manifest.origin.kind === 'imported' && !template.manifest.inspectedAt;
}

/** A path inside the workspace as a relative path with forward slashes; undefined when it is outside or the root. */
export function workspaceRelative(workspaceRoot: string, file: string): string | undefined {
    const relative = path.relative(path.resolve(workspaceRoot), path.resolve(workspaceRoot, file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return relative.split(path.sep).join('/');
}

/** Replaces the workspace's absolute path in every string of `value` with a relative one, so no machine path travels. */
function withoutWorkspacePath<T>(value: T, workspaceRoot: string): T {
    const root = path.resolve(workspaceRoot);
    const variants = [...new Set([root, root.split(path.sep).join('/')])];
    const strip = (item: unknown): unknown => {
        if (typeof item === 'string') {
            let result = item;
            for (const variant of variants) {
                const pattern = new RegExp(`${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\\\/]|$)[\\\\/]?`, process.platform === 'win32' ? 'gi' : 'g');
                result = result.replace(pattern, '');
            }
            return result === '' && item !== '' ? '.' : result;
        }
        if (Array.isArray(item)) return item.map(strip);
        if (isRecord(item)) return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, strip(inner)]));
        return item;
    };
    return strip(value) as T;
}

/** Saves a graph of the workspace with the chosen files, presets and connectors as a new template of the library. */
export async function saveTemplate(input: FlowTemplateSaveInput): Promise<FlowTemplate> {
    const root = path.resolve(input.workspaceRoot);
    const name = templateName(input.name);
    if (!isRecord(input.graph) || !Array.isArray(input.graph.nodes)) throw templateError('graphRequired');
    const graph = withoutWorkspacePath(input.graph as unknown as FlowStudioGraph, root);
    const validation = validateFlowStudioGraph(graph);
    if (!validation.valid) throw templateError('graphInvalid', { detail: validation.errors.map(issue => issue.message).join('; ') });
    const icon = text(input.icon) || DEFAULT_ICON;
    if (!Object.prototype.hasOwnProperty.call(loadLibraryIcons(), icon)) throw templateError('iconInvalid', { icon });

    const entries = new Map<string, Uint8Array>([[TEMPLATE_GRAPH_ENTRY, jsonBytes(graph)]]);
    for (const file of listOption(input.files)) {
        const relative = workspaceRelative(root, file);
        const absolute = path.resolve(root, file);
        const entry = relative ? safeEntryName(`${TEMPLATE_FILES_PREFIX}${relative}`) : undefined;
        if (!entry || !existsSync(absolute) || !statSync(absolute).isFile()) throw templateError('fileInvalid', { file });
        if (isProtectedTemplateFile(relative as string)) throw templateError('fileProtected', { file: relative as string });
        entries.set(entry, await fs.readFile(absolute));
    }

    const presetNames = listOption(input.presets);
    if (presetNames.length) {
        const available = await listPresets(root, graph.id).catch(() => [] as FlowInputPreset[]);
        const presets = presetNames.map(presetName => {
            const preset = available.find(item => item.name === presetName);
            if (!preset) throw templateError('presetUnknown', { name: presetName });
            return preset;
        });
        entries.set(TEMPLATE_PRESETS_ENTRY, jsonBytes({ presets: withoutWorkspacePath(presets, root) }));
    }

    const connectorNames = listOption(input.connectors);
    if (connectorNames.length) {
        const { servers } = await readMcpConfig(root);
        const chosen = Object.fromEntries(connectorNames.map(connector => {
            const server = servers[connector];
            if (!isRecord(server)) throw templateError('connectorUnknown', { name: connector });
            const variable = plainEnvVariable(server);
            if (variable) throw templateError('connectorPlainEnv', { name: connector, variable });
            return [connector, server];
        }));
        entries.set(TEMPLATE_CONNECTORS_ENTRY, jsonBytes({ servers: withoutWorkspacePath(chosen, root) }));
    }

    const source = input.graphPath ? workspaceRelative(root, input.graphPath) : undefined;
    return addTemplate({
        name,
        description: text(input.description).slice(0, DESCRIPTION_MAX),
        icon,
        tags: listOption(input.tags).map(tag => tag.slice(0, TAG_MAX)).slice(0, TAGS_MAX),
        origin: { kind: 'saved', ...(source ? { source } : {}) },
        createdAt: new Date().toISOString()
    }, entries);
}

/**
 * Writes the template's files into the workspace. An existing file is replaced only when its path is in `replace`;
 * otherwise it is answered as a conflict and left as it is.
 */
export async function writeTemplateFiles(template: FlowTemplate, workspaceRoot: string, replace: string[] = []): Promise<{ written: string[]; conflicts: string[] }> {
    const root = path.resolve(workspaceRoot);
    const written: string[] = [];
    const conflicts: string[] = [];
    const files = templateFiles(template).map(file => {
        const relative = workspaceRelative(root, file);
        if (!relative || !safeEntryName(relative)) throw templateError('entryOutside', { entry: file });
        if (isProtectedTemplateFile(relative)) throw templateError('fileProtected', { file: relative });
        return { file, relative };
    });
    for (const { file, relative } of files) {
        const target = path.join(root, ...relative.split('/'));
        if (existsSync(target) && !replace.includes(relative)) {
            conflicts.push(relative);
            continue;
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, template.entries.get(`${TEMPLATE_FILES_PREFIX}${file}`) as Uint8Array);
        written.push(relative);
    }
    return { written, conflicts };
}
