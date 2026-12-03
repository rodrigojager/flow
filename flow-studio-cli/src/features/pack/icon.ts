import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type * as FastXmlParser from 'fast-xml-parser';
import type * as ResvgWasm from '@resvg/resvg-wasm';
import { t } from 'flow-studio-shared';
import { ensureWasm } from '../chart/chart-service';

/** Sizes written into the app's `.ico`, smallest first. */
export const PACK_ICON_SIZES = [16, 24, 32, 48, 256] as const;

export type FlowPackIconShape = 'rounded' | 'circle' | 'square';
export const PACK_ICON_SHAPES: readonly FlowPackIconShape[] = ['rounded', 'circle', 'square'];

/** The fixed palette of ten background gradients (top-left to bottom-right); `--color` is the index. */
export const PACK_ICON_GRADIENTS: ReadonlyArray<readonly [string, string]> = [
    ['#2563EB', '#7C3AED'],
    ['#0EA5E9', '#2563EB'],
    ['#14B8A6', '#0E7490'],
    ['#22C55E', '#15803D'],
    ['#84CC16', '#4D7C0F'],
    ['#F59E0B', '#EA580C'],
    ['#F43F5E', '#BE123C'],
    ['#EC4899', '#9333EA'],
    ['#64748B', '#1E293B'],
    ['#111827', '#374151']
];

const MAX_SVG_BYTES = 1024 * 1024;

/** Elements dropped with their whole subtree: active content, foreign markup and font definitions. */
const DROPPED_ELEMENTS = new Set([
    'script', 'foreignobject', 'font', 'font-face', 'font-face-src', 'font-face-uri', 'iframe', 'embed', 'object',
    'audio', 'video', 'handler', 'listener'
]);

/** Library icon: one of the Studio's stroke icons on a gradient background of the chosen shape. */
export interface FlowPackLibraryIcon {
    kind: 'library';
    id: string;
    color: number;
    shape: FlowPackIconShape;
}

/** Uploaded icon: the SVG text, sanitized before use. */
export interface FlowPackSvgIcon {
    kind: 'svg';
    svg: string;
}

export type FlowPackIconSource = FlowPackLibraryIcon | FlowPackSvgIcon;

/** Reads the icon map out of the Studio's `icons.tsx` (`name: "<svg markup>",` lines of `ICON_PATHS`). */
export function parseStudioIcons(source: string): Record<string, string> {
    const icons: Record<string, string> = {};
    const block = source.slice(source.indexOf('ICON_PATHS'));
    const end = block.indexOf('} as const');
    for (const match of (end > 0 ? block.slice(0, end) : block).matchAll(/^\s*([A-Za-z0-9_]+|"[^"]+"|'[^']+')\s*:\s*("(?:[^"\\]|\\.)*")\s*,?\s*$/gm)) {
        icons[match[1].replace(/^['"]|['"]$/g, '')] = JSON.parse(match[2]) as string;
    }
    return icons;
}

let iconCache: Record<string, string> | undefined;

/**
 * The Studio's stroke icon set: `icons.json` written by `scripts/build-runtime.mjs` next to the runtime bundle, or the
 * Studio source itself when running from the repository.
 */
export function loadLibraryIcons(): Record<string, string> {
    if (iconCache) return iconCache;
    const built = path.resolve(__dirname, '..', '..', 'runtime', 'icons.json');
    const source = path.resolve(__dirname, '..', '..', '..', '..', 'flow-studio-web', 'src', 'design', 'icons.tsx');
    if (existsSync(source)) iconCache = parseStudioIcons(readFileSync(source, 'utf8'));
    else if (existsSync(built)) iconCache = JSON.parse(readFileSync(built, 'utf8')) as Record<string, string>;
    if (!iconCache || !Object.keys(iconCache).length) throw new Error(t('pack.iconSetMissing', { paths: `${source}, ${built}` }));
    return iconCache;
}

function backgroundShape(shape: FlowPackIconShape): string {
    if (shape === 'circle') return '<circle cx="128" cy="128" r="128" fill="url(#bg)"/>';
    if (shape === 'square') return '<rect width="256" height="256" fill="url(#bg)"/>';
    return '<rect width="256" height="256" rx="56" fill="url(#bg)"/>';
}

/** A 256 x 256 SVG: the gradient background, then the stroke icon in white, scaled from its 24 x 24 grid. */
export function renderLibraryIconSvg(icon: Omit<FlowPackLibraryIcon, 'kind'>): string {
    const icons = loadLibraryIcons();
    const paths = icons[icon.id];
    if (!paths) throw new Error(t('pack.iconUnknown', { icon: icon.id }));
    const gradient = PACK_ICON_GRADIENTS[icon.color];
    if (!gradient) throw new Error(t('pack.colorInvalid', { max: PACK_ICON_GRADIENTS.length - 1 }));
    if (!PACK_ICON_SHAPES.includes(icon.shape)) throw new Error(t('pack.shapeInvalid', { shape: String(icon.shape) }));
    return [
        '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">',
        `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${gradient[0]}"/><stop offset="1" stop-color="${gradient[1]}"/></linearGradient></defs>`,
        backgroundShape(icon.shape),
        `<g transform="translate(48 48) scale(6.6667)" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`,
        '</svg>'
    ].join('');
}

/** ARGB hex of the icon's main color, used by the host for the notification identity. */
export function iconColorArgb(source: FlowPackIconSource): string | undefined {
    if (source.kind !== 'library') return undefined;
    return `FF${PACK_ICON_GRADIENTS[source.color]?.[0].slice(1).toUpperCase() ?? '2563EB'}`;
}

type XmlNode = Record<string, unknown>;

const XML_OPTIONS = {
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    processEntities: false,
    allowBooleanAttributes: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    cdataPropName: '#cdata',
    suppressEmptyNode: true
} as const;

const localName = (name: string): string => name.slice(name.indexOf(':') + 1).toLowerCase();

const isExternalUrl = (value: string): boolean => /url\(\s*(?!['"]?#)/i.test(value);

function sanitizeCss(css: string): string {
    return css
        .replace(/@import[^;]*;?/gi, '')
        .replace(/@font-face\s*\{[^}]*\}/gi, '')
        .replace(/url\(\s*(?!['"]?#)[^)]*\)/gi, 'none');
}

/** The attributes kept, or undefined when the element itself must go (an animation that rewrites a link or a handler). */
function sanitizeAttributes(element: string, attributes: Record<string, string>): Record<string, string> | undefined {
    const kept: Record<string, string> = {};
    for (const [name, value] of Object.entries(attributes)) {
        const local = localName(name);
        if (local.startsWith('on')) continue;
        if (local === 'href' || local === 'src') {
            if (String(value).trim().startsWith('#')) kept[name] = value;
            continue;
        }
        if ((element === 'animate' || element === 'set') && local === 'attributename' && /^(.*:)?(href|on.*)$/i.test(String(value))) return undefined;
        if (local === 'style') {
            kept[name] = sanitizeCss(String(value));
            continue;
        }
        if (isExternalUrl(String(value))) continue;
        kept[name] = value;
    }
    return kept;
}

function sanitizeNodes(nodes: XmlNode[], parent: string): XmlNode[] {
    const kept: XmlNode[] = [];
    for (const node of nodes) {
        const name = Object.keys(node).find(key => key !== ':@');
        if (!name) continue;
        if (name === '#text') {
            kept.push(parent === 'style' ? { '#text': sanitizeCss(String(node[name])) } : node);
            continue;
        }
        if (name === '#cdata') {
            const children = node[name] as XmlNode[];
            kept.push({ '#cdata': parent === 'style' ? children.map(child => ({ '#text': sanitizeCss(String(child['#text'] ?? '')) })) : children });
            continue;
        }
        if (name.startsWith('?') || name.startsWith('!')) continue;
        const local = localName(name);
        if (DROPPED_ELEMENTS.has(local)) continue;
        const attributes = sanitizeAttributes(local, (node[':@'] || {}) as Record<string, string>);
        if (!attributes) continue;
        const clean: XmlNode = { [name]: sanitizeNodes(node[name] as XmlNode[], local) };
        if (Object.keys(attributes).length) clean[':@'] = attributes;
        kept.push(clean);
    }
    return kept;
}

/**
 * Sanitizes an uploaded SVG: removes scripts, event handler attributes, external references (any `href` not starting
 * with `#`, `url(...)` outside the document), `foreignObject` and external fonts. Refuses a file that is not an SVG.
 */
export function sanitizeSvg(input: string | Buffer): string {
    // The document type (and any entity it declares) is dropped before parsing: an SVG needs none.
    const text = (Buffer.isBuffer(input) ? input.toString('utf8') : input).replace(/^﻿/, '').replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/gi, '');
    if (Buffer.byteLength(text) > MAX_SVG_BYTES) throw new Error(t('pack.iconTooLarge', { max: MAX_SVG_BYTES }));
    const { XMLBuilder, XMLParser, XMLValidator } = require('fast-xml-parser') as typeof FastXmlParser;
    if (!text.trimStart().startsWith('<') || XMLValidator.validate(text) !== true) throw new Error(t('pack.iconNotSvg'));
    const parsed = new XMLParser(XML_OPTIONS).parse(text) as XmlNode[];
    const root = parsed.find(node => {
        const name = Object.keys(node).find(key => key !== ':@');
        return name && !name.startsWith('?') && !name.startsWith('!') && name !== '#text';
    });
    const rootName = root && Object.keys(root).find(key => key !== ':@');
    if (!rootName || localName(rootName) !== 'svg') throw new Error(t('pack.iconNotSvg'));
    return new XMLBuilder(XML_OPTIONS).build(sanitizeNodes([root as XmlNode], '')) as string;
}

/** The SVG an icon source stands for (library icons rendered, uploads sanitized). */
export function iconSvg(source: FlowPackIconSource): string {
    return source.kind === 'library' ? renderLibraryIconSvg(source) : sanitizeSvg(source.svg);
}

/** Rasterizes the SVG with resvg (WebAssembly) to one square PNG per size. */
export async function rasterizeIcon(svg: string, sizes: readonly number[] = PACK_ICON_SIZES): Promise<Array<{ size: number; png: Buffer }>> {
    await ensureWasm();
    const { Resvg } = require('@resvg/resvg-wasm') as typeof ResvgWasm;
    return sizes.map(size => {
        const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } });
        try {
            const image = resvg.render();
            try {
                if (image.width !== size || image.height !== size) throw new Error(t('pack.iconNotSquare', { width: image.width, height: image.height }));
                return { size, png: Buffer.from(image.asPng()) };
            } finally {
                image.free();
            }
        } finally {
            resvg.free();
        }
    });
}

/** Writes an `.ico` whose images are PNG streams (Windows Vista and later), one directory entry per size. */
export function writeIco(images: Array<{ size: number; png: Buffer }>): Buffer {
    const header = Buffer.alloc(6 + images.length * 16);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    images.forEach((image, index) => {
        const entry = 6 + index * 16;
        header.writeUInt8(image.size >= 256 ? 0 : image.size, entry);
        header.writeUInt8(image.size >= 256 ? 0 : image.size, entry + 1);
        header.writeUInt8(0, entry + 2);
        header.writeUInt8(0, entry + 3);
        header.writeUInt16LE(1, entry + 4);
        header.writeUInt16LE(32, entry + 6);
        header.writeUInt32LE(image.png.length, entry + 8);
        header.writeUInt32LE(offset, entry + 12);
        offset += image.png.length;
    });
    return Buffer.concat([header, ...images.map(image => image.png)]);
}

/** Reads the sizes listed in an `.ico` directory (256 is stored as 0). */
export function icoSizes(ico: Buffer): number[] {
    const count = ico.readUInt16LE(4);
    return Array.from({ length: count }, (_, index) => ico.readUInt8(6 + index * 16) || 256);
}

/** The app's `.ico` from an icon source: SVG, then PNG at every size, then the `.ico`. */
export async function buildIco(source: FlowPackIconSource): Promise<{ svg: string; ico: Buffer }> {
    const svg = iconSvg(source);
    return { svg, ico: writeIco(await rasterizeIcon(svg)) };
}
