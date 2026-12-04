/**
 * Pack wizard state and its translation to `POST /api/pack` (P2): the wizard sends the same options as `flow pack`,
 * so the CLI and the wizard produce the same files. The server is the authority: it validates the options, sanitizes
 * an uploaded SVG, lists what goes along and returns the equivalent command line.
 */
import type { Recipe } from '@jgenui/core';
import type { FlowStudioGraph, FlowStudioModelProfile } from 'flow-studio-shared';
import { ICON_PATHS, type IconName } from '../../design';
import { entryFieldsOf } from '../home/entry-fields';

export type PackShape = 'rounded' | 'circle' | 'square';
export type PackOutput = 'installer' | 'portable';
export type PackRuntime = 'embedded' | 'shared';
export type PackPanel = 'edit' | 'follow';
export type PackData = 'empty' | 'copy';

export interface PackForm {
    name: string;
    /** `library`: a Studio stroke icon on a gradient; `svg`: the uploaded file (sent raw, previewed only once sanitized). */
    iconSource: 'library' | 'svg';
    icon: IconName;
    color: number;
    shape: PackShape;
    uploadedSvg?: string;
    uploadedName?: string;
    data: PackData;
    autostart: boolean;
    tray: boolean;
    notify: boolean;
    contextMenu: boolean;
    extensions: string;
    panel: PackPanel;
    output: PackOutput;
    runtime: PackRuntime;
    out: string;
    /** The app's home screen, built with the Pack assistant and frozen into the package; none keeps the Studio. */
    homeScreen?: Recipe;
}

export const DEFAULT_PACK_FORM: PackForm = {
    name: '',
    iconSource: 'library',
    icon: 'sparkles',
    color: 0,
    shape: 'rounded',
    data: 'empty',
    autostart: true,
    tray: true,
    notify: true,
    contextMenu: false,
    extensions: '.pdf, .txt',
    panel: 'edit',
    output: 'installer',
    runtime: 'shared',
    out: 'dist'
};

/** Icons offered in the library grid (all are in the Studio's stroke set that `flow pack` renders). */
export const LIBRARY_ICONS: IconName[] = [
    'sparkles', 'newspaper', 'rss', 'chart', 'bell', 'globe', 'mail', 'send', 'message', 'film', 'image', 'camera',
    'music', 'code', 'rocket', 'briefcase', 'scale', 'wallet', 'cart', 'grad', 'book', 'heart', 'star', 'sun', 'cloud',
    'leaf', 'users', 'calendar', 'clock', 'folder', 'shield', 'database', 'table', 'zap', 'package', 'file'
];

/** The palette of `flow pack` (`PACK_ICON_GRADIENTS`), used until `GET /api/pack` answers with the server's copy. */
export const FALLBACK_GRADIENTS: Array<readonly [string, string]> = [
    ['#2563EB', '#7C3AED'], ['#0EA5E9', '#2563EB'], ['#14B8A6', '#0E7490'], ['#22C55E', '#15803D'], ['#84CC16', '#4D7C0F'],
    ['#F59E0B', '#EA580C'], ['#F43F5E', '#BE123C'], ['#EC4899', '#9333EA'], ['#64748B', '#1E293B'], ['#111827', '#374151']
];
export const PACK_SHAPES: PackShape[] = ['rounded', 'circle', 'square'];
/** Sizes written into the app's `.ico` (`PACK_ICON_SIZES`). */
export const ICON_SIZES = [16, 24, 32, 48, 256] as const;

export interface PackInfo { gradients: Array<readonly [string, string]>; shapes: PackShape[]; sizes: number[] }

export interface PortabilityItem {
    severity: 'warning' | 'info';
    code: 'runner-native' | 'runner-default' | 'runner-command' | 'command' | 'mcp-runtime' | 'mcp-command';
    nodeId?: string;
    subject: string;
    message: string;
    suggestion: string;
}

export interface PackResult {
    ok: true;
    dryRun: boolean;
    file?: string;
    size?: number;
    runtimeSize?: number;
    appSize?: number;
    manifest: {
        app: { id: string; name: string; version: string };
        output: PackOutput;
        runtime: { mode: PackRuntime; version: string };
        options: { contextMenu: string[]; contextMenuField?: string; home?: boolean };
        files?: Array<{ path: string }>;
    };
    files: string[];
    secrets: Array<{ name: string; label?: string }>;
    report: { portable: boolean; items: PortabilityItem[] };
    iconSvg: string;
    command: string;
}

export interface SelfTestReport { ok?: boolean; status?: string; error?: string; dialogsAnswered?: number; [key: string]: unknown }

/** Context menu extensions as typed (`.pdf, txt`) in the `--context-menu` form. */
export function parseExtensions(text: string): string[] {
    return [...new Set(text.split(/[\s,;]+/).map(item => item.trim().toLowerCase()).filter(Boolean).map(item => (item.startsWith('.') ? item : `.${item}`)))];
}

/** The body of `POST /api/pack`: the options of `flow pack` for the graph at `graph` (workspace-relative). */
export function packRequestBody(form: PackForm, graph: string, dryRun: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
        graph,
        dryRun,
        name: form.name.trim(),
        autostart: form.autostart,
        tray: form.tray,
        notify: form.notify,
        contextMenu: form.contextMenu ? parseExtensions(form.extensions) : [],
        panel: form.panel,
        data: form.data,
        output: form.output,
        runtime: form.output === 'portable' ? 'embedded' : form.runtime,
        out: form.out.trim() || 'dist'
    };
    if (form.homeScreen) body.homeScreen = { recipe: form.homeScreen };
    if (form.iconSource === 'svg' && form.uploadedSvg) body.iconSvg = form.uploadedSvg;
    else Object.assign(body, { icon: form.icon, color: form.color, shape: form.shape });
    return body;
}

function backgroundShape(shape: PackShape): string {
    if (shape === 'circle') return '<circle cx="128" cy="128" r="128" fill="url(#bg)"/>';
    if (shape === 'square') return '<rect width="256" height="256" fill="url(#bg)"/>';
    return '<rect width="256" height="256" rx="56" fill="url(#bg)"/>';
}

/**
 * The library icon as `flow pack` renders it (`renderLibraryIconSvg` of the CLI): the gradient background of the shape,
 * then the stroke icon in white scaled from its 24 x 24 grid. Drawn here so the preview follows every click at once.
 */
export function libraryIconSvg(icon: IconName, gradient: readonly [string, string], shape: PackShape): string {
    return [
        '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">',
        `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${gradient[0]}"/><stop offset="1" stop-color="${gradient[1]}"/></linearGradient></defs>`,
        backgroundShape(shape),
        `<g transform="translate(48 48) scale(6.6667)" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[icon]}</g>`,
        '</svg>'
    ].join('');
}

export function svgDataUrl(svg: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** True when the flow's Entry has a file field, which the Explorer context menu fills (else `flow pack` refuses it). */
export function hasFileEntry(graph: FlowStudioGraph | undefined): boolean {
    return Boolean(graph && entryFieldsOf(graph).some(field => field.widget === 'file'));
}

const NATIVE_RUNNERS = ['codex', 'opencode'];

/** Same rule as the CLI's `isNativeRunner`: a runner or provider that is a program installed on this computer. */
export function isNativeRunner(id: string | undefined): boolean {
    const value = (id || '').toLowerCase();
    return NATIVE_RUNNERS.some(name => value === name || value.startsWith(`${name}-`) || value.startsWith(`${name}/`));
}

/** Profiles that reach a provider by API (no installed program, no command): what "Switch to the API profile" offers. */
export function apiProfiles(profiles: FlowStudioModelProfile[]): FlowStudioModelProfile[] {
    return profiles.filter(profile => !profile.command && !isNativeRunner(profile.runnerId) && !isNativeRunner(profile.providerId));
}

/** Codes of the report that "Switch to the API profile" resolves for an agent or report node. */
export function switchable(item: PortabilityItem): boolean {
    return Boolean(item.nodeId) && (item.code === 'runner-native' || item.code === 'runner-default');
}

/**
 * The graph with one node moved to an API profile: its provider binding names the profile, its runner binding is
 * dropped, and the profile is added to the graph's `modelProfiles` so the validator knows it.
 */
export function switchNodeToProfile(graph: FlowStudioGraph, nodeId: string, profile: FlowStudioModelProfile): FlowStudioGraph {
    const nodes = graph.nodes.map(node => {
        if (node.id !== nodeId) return node;
        const { runner: _runner, ...rest } = node;
        return { ...rest, provider: { providerId: profile.providerId, modelId: profile.modelId, profileId: profile.id } };
    });
    const known = graph.modelProfiles ?? [];
    const modelProfiles = known.some(item => item.id === profile.id) ? known : [...known, profile];
    return { ...graph, nodes, modelProfiles };
}

/** Megabytes with one decimal, for the produced file. */
export function megabytes(bytes: number): string {
    return (bytes / (1024 * 1024)).toFixed(1);
}
