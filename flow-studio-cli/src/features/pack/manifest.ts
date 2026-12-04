import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord, entryFields, entrySchema, t, type FlowStudioGraph, type FlowStudioNode } from 'flow-studio-shared';
import { FlowStandaloneProviderService } from '../../standalone-provider';
import { readMcpConfig, type FlowMcpWorkspaceConfig } from '../mcp/mcp-service';
import { workspaceSettingsFile } from '../notify/settings';
import { presetFilePath } from '../input/presets';
import { PACK_ICON_GRADIENTS, PACK_ICON_SHAPES, type FlowPackIconShape, type FlowPackIconSource } from './icon';
import { graphNodes, isNativeRunner } from './portability';

/** Format of the manifest the host reads (`flow-studio-host/src-tauri/src/manifest.rs`). */
export const PACK_MANIFEST_FORMAT = 1;

/** Entry of the runtime inside the payload, relative to `runtime/`. */
export const PACK_RUNTIME_ENTRY = 'flow.exe';

export type FlowPackOutput = 'installer' | 'portable';
export type FlowPackRuntimeMode = 'embedded' | 'shared';
export type FlowPackPanelMode = 'edit' | 'follow';

/** Everything `flow pack` and `POST /api/pack` accept, after validation. */
export interface FlowPackOptions {
    graphPath: string;
    workspaceRoot: string;
    name: string;
    appId: string;
    appVersion: string;
    publisher: string;
    icon: FlowPackIconSource;
    autostart: boolean;
    tray: boolean;
    notify: boolean;
    contextMenu: string[];
    panel: FlowPackPanelMode;
    data: 'empty' | 'copy';
    output: FlowPackOutput;
    runtime: FlowPackRuntimeMode;
    desktopShortcut: boolean;
    outDir: string;
    /** The app's home screen: a `{ recipe }` file (`--home-screen`) or the recipe itself (route body `homeScreen`). */
    homeScreen?: { file: string } | { recipe: unknown };
}

export interface FlowPackManifestFile {
    path: string;
    offset: number;
    length: number;
    size: number;
    compression: 'none' | 'gzip';
    sha256: string;
}

export interface FlowPackSecret {
    name: string;
    label?: string;
}

export interface FlowPackManifest {
    format: number;
    app: { id: string; name: string; version: string; publisher: string; color?: string };
    flowVersion: string;
    output: FlowPackOutput;
    runtime: { mode: FlowPackRuntimeMode; version: string; minVersion: string; entry: string };
    graph: string;
    options: {
        autostart: boolean; tray: boolean; notify: boolean; contextMenu: string[]; contextMenuField?: string;
        panel: FlowPackPanelMode; desktopShortcut: boolean;
        /** Present (true) when the package carries a home screen; the host's panel window then opens `/app`. */
        home?: true;
    };
    secrets: FlowPackSecret[];
    files: FlowPackManifestFile[];
}

/** A file that goes into the payload: read from `source` or given as `data`. */
export interface FlowPackFile {
    path: string;
    source?: string;
    data?: Buffer;
    gzip?: boolean;
}

const APP_NAME_MAX = 64;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const EXTENSION = /^\.[A-Za-z0-9]{1,16}$/;


function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function flag(value: unknown, fallback: boolean): boolean {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'boolean') return value;
    const normalized = String(value).trim().toLowerCase();
    if (['false', 'no', 'off', '0'].includes(normalized)) return false;
    return true;
}

function list(value: unknown): string[] {
    const items = Array.isArray(value) ? value : value === undefined || value === true ? [] : [value];
    return items.flatMap(item => String(item).split(',')).map(item => item.trim()).filter(Boolean);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T, key: string): T {
    if (value === undefined || value === null || value === '') return fallback;
    const normalized = String(value).trim().toLowerCase() as T;
    if (!allowed.includes(normalized)) throw new Error(t('pack.optionInvalid', { option: key, value: String(value), allowed: allowed.join(', ') }));
    return normalized;
}

/** A lowercase id for the app (`[a-z0-9-]`, up to 64), derived from its name. */
export function appIdFromName(name: string): string {
    const id = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
    return id || 'flow-app';
}

/** The Windows-safe file name of the produced executable. */
export function appFileName(name: string): string {
    const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim();
    return safe || 'Flow app';
}

/** Validates the options of the command line (`--name`, `--icon`...) or of the route body (same names, camelCase allowed). */
export function parsePackOptions(raw: Record<string, unknown>, graphPath: string, workspaceRoot: string): FlowPackOptions {
    const get = (key: string): unknown => raw[key] ?? raw[key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())];
    const name = text(get('name'));
    if (!name || name.length > APP_NAME_MAX || !appFileName(name).length) throw new Error(t('pack.nameRequired', { max: APP_NAME_MAX }));
    const appVersion = text(get('app-version')) || '1.0.0';
    if (!SEMVER.test(appVersion)) throw new Error(t('pack.versionInvalid', { version: appVersion }));

    const installer = flag(get('installer'), false);
    const portable = flag(get('portable'), false);
    if (installer && portable) throw new Error(t('pack.outputConflict'));
    const output = oneOf<FlowPackOutput>(get('output') ?? (portable ? 'portable' : undefined), ['installer', 'portable'], 'installer', 'output');
    const runtime = oneOf<FlowPackRuntimeMode>(get('runtime'), ['embedded', 'shared'], output === 'portable' ? 'embedded' : 'shared', 'runtime');
    if (output === 'portable' && runtime !== 'embedded') throw new Error(t('pack.portableEmbedded'));

    const contextMenu = list(get('context-menu')).map(ext => (ext.startsWith('.') ? ext : `.${ext}`).toLowerCase());
    for (const ext of contextMenu) if (!EXTENSION.test(ext)) throw new Error(t('pack.extensionInvalid', { extension: ext }));

    return {
        graphPath,
        workspaceRoot,
        name,
        appId: appIdFromName(text(get('app-id')) || name),
        appVersion,
        publisher: text(get('publisher')) || '',
        icon: parseIconOption(get('icon'), get('icon-svg'), get('color'), get('shape'), workspaceRoot),
        autostart: flag(get('autostart'), false),
        tray: flag(get('tray'), true),
        notify: flag(get('notify'), true),
        contextMenu: [...new Set(contextMenu)],
        panel: oneOf<FlowPackPanelMode>(get('panel'), ['edit', 'follow'], 'edit', 'panel'),
        data: oneOf(get('data'), ['empty', 'copy'] as const, 'empty', 'data'),
        output,
        runtime,
        desktopShortcut: flag(get('desktop-shortcut'), true),
        outDir: path.resolve(workspaceRoot, text(get('out')) || 'dist'),
        ...homeScreenOption(get('home-screen'), workspaceRoot)
    };
}

/** `--home-screen <file>` (a `{ recipe }` file, relative to the workspace) or the route's `homeScreen` recipe object. */
function homeScreenOption(value: unknown, workspaceRoot: string): Pick<FlowPackOptions, 'homeScreen'> {
    if (isRecord(value)) return { homeScreen: { recipe: 'recipe' in value ? value.recipe : value } };
    const file = text(value);
    if (!file) return {};
    const absolute = path.resolve(workspaceRoot, file);
    if (!existsSync(absolute)) throw new Error(t('pack.homeFileMissing', { file: absolute }));
    return { homeScreen: { file: absolute } };
}

/** `--icon <library-id>` with `--color` and `--shape`, `--icon <file.svg>`, or the SVG text itself (route `iconSvg`). */
function parseIconOption(icon: unknown, iconSvg: unknown, color: unknown, shape: unknown, workspaceRoot: string): FlowPackIconSource {
    if (typeof iconSvg === 'string' && iconSvg.trim()) return { kind: 'svg', svg: iconSvg };
    const value = text(icon) || 'sparkles';
    if (/\.svg$/i.test(value)) {
        const file = path.resolve(workspaceRoot, value);
        if (!existsSync(file)) throw new Error(t('pack.iconFileMissing', { file }));
        return { kind: 'svg', svg: readFileSync(file, 'utf8') };
    }
    const index = color === undefined || color === '' ? 0 : Number(color);
    if (!Number.isInteger(index) || index < 0 || index >= PACK_ICON_GRADIENTS.length) throw new Error(t('pack.colorInvalid', { max: PACK_ICON_GRADIENTS.length - 1 }));
    const chosenShape = (text(shape) || 'rounded').toLowerCase() as FlowPackIconShape;
    if (!PACK_ICON_SHAPES.includes(chosenShape)) throw new Error(t('pack.shapeInvalid', { shape: chosenShape }));
    return { kind: 'library', id: value, color: index, shape: chosenShape };
}

/** The Entry field that receives a file sent from the Explorer context menu. */
export function contextMenuField(graph: FlowStudioGraph): string | undefined {
    return entryFields(entrySchema(graph)).find(field => field.widget === 'file')?.name;
}

/** A workspace path as it goes in the payload (`workspace/<relative with forward slashes>`), refusing paths outside. */
function workspaceEntry(workspaceRoot: string, file: string): string | undefined {
    const relative = path.relative(workspaceRoot, path.resolve(workspaceRoot, file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return `workspace/${relative.split(path.sep).join('/')}`;
}

/** The workspace files a node refers to: its RAG file, context files and subgraph or playbook graph files. */
export function referencedFiles(node: FlowStudioNode): string[] {
    const files: string[] = [];
    if (node.rag?.filePath) files.push(node.rag.filePath);
    files.push(...(node.context?.filePaths || []));
    if (node.subgraph?.graphRef) files.push(node.subgraph.graphRef);
    if (node.playbook?.graphRef) files.push(node.playbook.graphRef);
    return files;
}

/** MCP servers the graph calls, with the workspace configuration of each. */
export async function usedMcpServers(graph: FlowStudioGraph, workspaceRoot: string): Promise<FlowMcpWorkspaceConfig['servers']> {
    const names = new Set(graphNodes(graph).map(node => node.mcp?.server).filter((name): name is string => Boolean(name)));
    if (!names.size) return {};
    const config = await readMcpConfig(workspaceRoot);
    return Object.fromEntries(Object.entries(config.servers).filter(([name]) => names.has(name)));
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
    try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

/**
 * What goes along with the app: the graph, the files it references inside the workspace, the MCP and channel
 * configuration (secret names only), the presets its triggers use, and the Data collections with `--data copy`.
 */
export async function collectWorkspaceFiles(options: FlowPackOptions, graph: FlowStudioGraph): Promise<FlowPackFile[]> {
    const root = options.workspaceRoot;
    const files = new Map<string, FlowPackFile>();
    const graphEntry = workspaceEntry(root, options.graphPath);
    if (!graphEntry) throw new Error(t('pack.graphOutsideWorkspace', { graph: options.graphPath, workspace: root }));
    files.set(graphEntry, { path: graphEntry, source: options.graphPath });

    for (const node of graphNodes(graph)) {
        for (const file of referencedFiles(node)) {
            const entry = workspaceEntry(root, file);
            const absolute = path.resolve(root, file);
            if (entry && existsSync(absolute) && (await fs.stat(absolute)).isFile()) files.set(entry, { path: entry, source: absolute });
        }
    }

    const servers = await usedMcpServers(graph, root);
    if (Object.keys(servers).length) {
        files.set('workspace/.flow-studio/mcp.json', { path: 'workspace/.flow-studio/mcp.json', data: Buffer.from(`${JSON.stringify({ servers }, null, 2)}\n`) });
    }

    const settings = await readJson(workspaceSettingsFile(root));
    const channels = settings ? Object.fromEntries(Object.entries(settings).filter(([key]) => key === 'telegram' || key === 'smtp')) : {};
    if (Object.keys(channels).length) {
        files.set('workspace/.flow-studio/settings.json', { path: 'workspace/.flow-studio/settings.json', data: Buffer.from(`${JSON.stringify(channels, null, 2)}\n`) });
    }

    const presetNames = new Set((graph.triggers || []).map(trigger => trigger.inputPreset).filter((name): name is string => Boolean(name)));
    if (presetNames.size) {
        const presetFile = presetFilePath(root, graph.id);
        const document = await readJson(presetFile);
        const presets = Array.isArray(document?.presets) ? document.presets.filter(preset => isRecord(preset) && presetNames.has(String(preset.name))) : [];
        const entry = workspaceEntry(root, presetFile);
        if (entry && presets.length) files.set(entry, { path: entry, data: Buffer.from(`${JSON.stringify({ presets }, null, 2)}\n`) });
    }

    if (options.data === 'copy') {
        for (const name of ['flow.sqlite', 'flow.sqlite-wal']) {
            const file = path.join(root, '.flow-studio', 'data', name);
            const entry = workspaceEntry(root, file);
            if (entry && existsSync(file)) files.set(entry, { path: entry, source: file });
        }
    }
    return [...files.values()];
}

const NATIVE_PROVIDERS = new Set(['flow', 'simulated', 'simulate']);

/** The environment name a provider's API key is known by, from the provider catalog when it lists one. */
async function providerSecret(providerId: string, catalog: FlowStandaloneProviderService): Promise<FlowPackSecret> {
    const provider = await catalog.provider(providerId).catch(() => undefined);
    const env = provider && Array.isArray(provider.env) ? provider.env.find((item): item is string => typeof item === 'string' && /^[A-Za-z0-9._-]+$/.test(item)) : undefined;
    const name = env || `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
    return { name, label: t('pack.secretProvider', { provider: providerId }) };
}

/** Names of the secrets the app needs on the target computer; values are never read. */
export async function requiredSecrets(graph: FlowStudioGraph, workspaceRoot: string): Promise<FlowPackSecret[]> {
    const secrets = new Map<string, FlowPackSecret>();
    const add = (secret: FlowPackSecret): void => { if (!secrets.has(secret.name)) secrets.set(secret.name, secret); };
    const nodes = graphNodes(graph);

    const providers = new Set<string>();
    for (const node of nodes) {
        for (const binding of [node.provider, node.runner, ...(node.provider?.fallbacks || []), ...(node.runner?.fallbacks || [])]) {
            if (binding?.providerId && !isNativeRunner(binding.providerId) && !NATIVE_PROVIDERS.has(binding.providerId)) providers.add(binding.providerId);
        }
    }
    for (const profile of graph.modelProfiles || []) {
        if (profile.providerId && !isNativeRunner(profile.providerId) && !NATIVE_PROVIDERS.has(profile.providerId)) providers.add(profile.providerId);
    }
    if (providers.size) {
        const catalog = new FlowStandaloneProviderService();
        for (const providerId of [...providers].sort()) add(await providerSecret(providerId, catalog));
    }

    for (const node of nodes) {
        if (node.http?.auth?.vaultKey) add({ name: node.http.auth.vaultKey, label: t('pack.secretHttp', { node: node.id }) });
    }

    const usesTelegram = nodes.some(node => node.notify?.channels?.includes('telegram') || node.dialog?.channels?.includes('telegram'));
    const usesEmail = nodes.some(node => node.notify?.channels?.includes('email'));
    if (usesTelegram || usesEmail) {
        const settings = await readJson(workspaceSettingsFile(workspaceRoot));
        const telegram = isRecord(settings?.telegram) ? text(settings.telegram.botSecret) : undefined;
        const smtp = isRecord(settings?.smtp) ? text(settings.smtp.passwordSecret) : undefined;
        if (usesTelegram && telegram) add({ name: telegram, label: t('pack.secretTelegram') });
        if (usesEmail && smtp) add({ name: smtp, label: t('pack.secretSmtp') });
    }

    for (const [server, config] of Object.entries(await usedMcpServers(graph, workspaceRoot))) {
        for (const value of Object.values(config.env || {})) {
            if (isRecord(value) && typeof value.secret === 'string') add({ name: value.secret, label: t('pack.secretMcp', { server }) });
        }
    }
    return [...secrets.values()];
}

/** The manifest without `files` (the assembler fills it in while it writes the payload). */
export function createManifest(options: FlowPackOptions, graph: FlowStudioGraph, flowVersion: string, secrets: FlowPackSecret[], color: string | undefined): Omit<FlowPackManifest, 'files'> {
    const graphEntry = workspaceEntry(options.workspaceRoot, options.graphPath) as string;
    const field = contextMenuField(graph);
    if (options.contextMenu.length && !field) throw new Error(t('pack.contextMenuNeedsFile'));
    return {
        format: PACK_MANIFEST_FORMAT,
        app: { id: options.appId, name: options.name, version: options.appVersion, publisher: options.publisher, ...(color ? { color } : {}) },
        flowVersion,
        output: options.output,
        runtime: { mode: options.runtime, version: flowVersion, minVersion: flowVersion, entry: PACK_RUNTIME_ENTRY },
        graph: graphEntry.slice('workspace/'.length),
        options: {
            autostart: options.autostart,
            tray: options.tray,
            notify: options.notify,
            contextMenu: options.contextMenu,
            ...(options.contextMenu.length && field ? { contextMenuField: field } : {}),
            panel: options.panel,
            desktopShortcut: options.desktopShortcut,
            ...(options.homeScreen ? { home: true as const } : {})
        },
        secrets
    };
}
