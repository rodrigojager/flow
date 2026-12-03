import { existsSync, promises as fs, type Dirent } from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { FlowStudioGraph, FlowStudioNode } from 'flow-studio-shared';
import { listPresets } from '../input/presets';
import { readMcpConfig, type FlowMcpServerConfig } from '../mcp/mcp-service';
import { referencedFiles } from '../pack/manifest';
import { graphNodes } from '../pack/portability';
import type { FlowRouteContext, FlowRouteHandler } from '../types';
import { inspectTemplate, templateListing, templateNeeds } from './inspection';
import {
    FlowTemplateError, deleteTemplate, isProtectedTemplateFile, listOption, plainEnvVariable, listTemplates, markInspected, needsInspection, readTemplate, renameTemplate,
    saveTemplate, templateError, templateFiles, templateGraph, workspaceRelative, writeTemplateFiles, type FlowTemplate
} from './library';
import { TEMPLATE_MAX_BYTES, TEMPLATE_PACKAGE_SUFFIX, fetchTemplateLink, readTemplatePackage, writeTemplatePackage } from './package';

const TEMPLATE_PATH = /^\/api\/templates\/([a-z0-9-]{1,64})(?:\/(export|use|files))?$/;
/** Folders never offered as files that can go along with a template. */
const SKIPPED_FOLDERS = new Set(['.git', '.flow-studio', 'node_modules', 'dist', 'lib']);
const CANDIDATE_FILES_MAX = 500;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Answers a refusal with its own message and code; other errors go to the server's handler. */
async function answering(sendJson: FlowRouteContext['sendJson'], work: () => Promise<void>): Promise<true> {
    try {
        await work();
    } catch (error) {
        if (!(error instanceof FlowTemplateError)) throw error;
        sendJson(error.status, { ok: false, error: error.message, code: error.code });
    }
    return true;
}

/** The raw request body, refused above the package limit. */
async function rawBody(request: http.IncomingMessage): Promise<Uint8Array> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += buffer.length;
        if (size > TEMPLATE_MAX_BYTES) throw templateError('tooLarge', { max: TEMPLATE_MAX_BYTES / (1024 * 1024) });
        chunks.push(buffer);
    }
    return Buffer.concat(chunks);
}

/** The graph of a request: `graph`, or `graphPath` inside the workspace, or the server's graph file. */
async function requestGraph(payload: Record<string, unknown>, ctx: FlowRouteContext): Promise<{ graph: FlowStudioGraph; graphPath?: string }> {
    const root = ctx.feature.workspaceRoot;
    const named = typeof payload.graphPath === 'string' && payload.graphPath.trim() ? path.resolve(root, payload.graphPath) : undefined;
    if (named && !workspaceRelative(root, named)) throw templateError('graphRequired');
    const graphPath = named || ctx.graphPath || undefined;
    if (isRecord(payload.graph)) return { graph: payload.graph as unknown as FlowStudioGraph, graphPath };
    if (graphPath && existsSync(graphPath)) return { graph: JSON.parse(await fs.readFile(graphPath, 'utf8')) as FlowStudioGraph, graphPath };
    throw templateError('graphRequired');
}

/** Workspace files, relative with forward slashes, outside build and tool folders, up to `CANDIDATE_FILES_MAX`. */
async function workspaceFiles(root: string): Promise<string[]> {
    const files: string[] = [];
    const visit = async (folder: string): Promise<void> => {
        const entries = await fs.readdir(folder, { withFileTypes: true }).catch((): Dirent[] => []);
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (files.length >= CANDIDATE_FILES_MAX) return;
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_FOLDERS.has(entry.name)) await visit(full);
            } else if (entry.isFile()) {
                const relative = path.relative(root, full).split(path.sep).join('/');
                if (!isProtectedTemplateFile(relative)) files.push(relative);
            }
        }
    };
    await visit(root);
    return files;
}

/** What can go along with a graph saved as a template: the files it references first, then the other workspace files. */
async function templateCandidates(graph: FlowStudioGraph, graphPath: string | undefined, root: string) {
    const referenced = new Set(graphNodes(graph).flatMap((node: FlowStudioNode) => referencedFiles(node))
        .map(file => workspaceRelative(root, file))
        .filter((file): file is string => Boolean(file) && !isProtectedTemplateFile(file as string) && existsSync(path.join(root, file as string))));
    const graphFile = graphPath ? workspaceRelative(root, graphPath) : undefined;
    const others = (await workspaceFiles(root)).filter(file => !referenced.has(file) && file !== graphFile);
    const presets = typeof graph.id === 'string' ? await listPresets(root, graph.id).catch(() => []) : [];
    const { servers } = await readMcpConfig(root).catch(() => ({ servers: {} as Record<string, FlowMcpServerConfig> }));
    return {
        files: [...[...referenced].sort().map(file => ({ path: file, referenced: true })), ...others.map(file => ({ path: file, referenced: false }))],
        presets: presets.map(preset => preset.name),
        connectors: Object.keys(servers).filter(name => !plainEnvVariable(servers[name])).sort()
    };
}

function details(template: FlowTemplate) {
    return {
        ok: true,
        template: templateListing(template),
        inspection: inspectTemplate(template),
        files: template.manifest.files.filter(file => file.path.startsWith('files/')).map(file => ({ path: file.path.slice('files/'.length), size: file.size }))
    };
}

/** `GET /api/templates`, `POST /api/templates`, `/candidates` and `/import`. */
const libraryRoute: FlowRouteHandler = async ctx => {
    const { method, pathname, sendJson } = ctx;
    if (pathname === '/api/templates' && method === 'GET') {
        sendJson(200, { ok: true, templates: (await listTemplates()).map(templateListing) });
        return true;
    }
    if (pathname === '/api/templates' && method === 'POST') {
        return answering(sendJson, async () => {
            const payload = (await ctx.body()) || {};
            const { graph, graphPath } = await requestGraph(payload, ctx);
            const template = await saveTemplate({ ...payload, name: payload.name, workspaceRoot: ctx.feature.workspaceRoot, graph, graphPath });
            sendJson(201, details(template));
        });
    }
    if (pathname === '/api/templates/candidates' && method === 'POST') {
        return answering(sendJson, async () => {
            const { graph, graphPath } = await requestGraph((await ctx.body()) || {}, ctx);
            sendJson(200, { ok: true, ...await templateCandidates(graph, graphPath, ctx.feature.workspaceRoot) });
        });
    }
    if (pathname === '/api/templates/import' && method === 'POST') {
        return answering(sendJson, async () => {
            const type = String(ctx.request.headers['content-type'] || '').toLowerCase();
            let template: FlowTemplate;
            if (type.startsWith('application/zip') || type.startsWith('application/octet-stream')) {
                const name = path.basename(ctx.parsed.searchParams.get('name') || 'upload.flow-template.zip');
                template = await readTemplatePackage(await rawBody(ctx.request), name);
            } else {
                const payload = (await ctx.body()) || {};
                if (typeof payload.url !== 'string' || !payload.url.trim()) throw templateError('importRequired');
                template = await readTemplatePackage(await fetchTemplateLink(payload.url.trim()), payload.url.trim());
            }
            const { files: _files, ...answer } = details(template);
            sendJson(201, answer);
        });
    }
    return false;
};

/** `/api/templates/<id>` (GET, PATCH, DELETE) and its `export`, `use` and `files` actions. */
const templateRoute: FlowRouteHandler = async ctx => {
    const { method, pathname, sendJson } = ctx;
    const match = TEMPLATE_PATH.exec(pathname);
    if (!match || ['candidates', 'import'].includes(match[1])) return false;
    const [, id, action] = match;
    const allowed = action === 'export' ? ['GET'] : action ? ['POST'] : ['GET', 'PATCH', 'DELETE'];
    if (!allowed.includes(method)) return false;
    return answering(sendJson, async () => {
        if (!action && method === 'GET') return sendJson(200, details(await readTemplate(id)));
        if (method === 'PATCH') return sendJson(200, details(await renameTemplate(id, ((await ctx.body()) || {}).name)));
        if (method === 'DELETE') {
            await deleteTemplate(id);
            return sendJson(200, { ok: true, id });
        }
        if (action === 'export') {
            const bytes = await writeTemplatePackage(id);
            ctx.response.writeHead(200, {
                'Content-Type': 'application/zip',
                'Content-Length': String(bytes.length),
                'Content-Disposition': `attachment; filename="${id}${TEMPLATE_PACKAGE_SUFFIX}"`,
                'Cache-Control': 'no-store'
            });
            ctx.response.end(Buffer.from(bytes));
            return;
        }
        const payload = (await ctx.body()) || {};
        let template = await readTemplate(id);
        if (action === 'use') {
            if (needsInspection(template)) {
                if (payload.inspected !== true) throw templateError('inspectionRequired', { id }, 409);
                template = await markInspected(id);
            }
            const root = ctx.feature.workspaceRoot;
            return sendJson(200, {
                ok: true,
                graph: templateGraph(template),
                needs: templateNeeds(template),
                files: templateFiles(template).map(file => ({ path: file, exists: existsSync(path.join(root, file)) }))
            });
        }
        if (needsInspection(template)) throw templateError('inspectionRequired', { id }, 409);
        sendJson(200, { ok: true, ...await writeTemplateFiles(template, ctx.feature.workspaceRoot, listOption(payload.replace)) });
    });
};

export const templateLibraryRoutes: FlowRouteHandler[] = [libraryRoute, templateRoute];
