import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { registerMessages, t } from './i18n';
import type { FlowStudioFileRoots, FlowStudioGraph, FlowStudioNode } from './types';

registerMessages('fileRoots', {
    en: {
        none: 'No file root allows this path: give the graph or the node permissions.fileRoots, or run it in a workspace.',
        outside: 'The path "{path}" is outside the allowed file roots.',
        disjoint: 'The node\'s file roots do not overlap the graph\'s file roots.'
    },
    'pt-BR': {
        none: 'Nenhuma raiz de arquivos permite este caminho: defina permissions.fileRoots no grafo ou no nó, ou execute-o num workspace.',
        outside: 'O caminho "{path}" está fora das raízes de arquivos permitidas.',
        disjoint: 'As raízes de arquivos do nó não se sobrepõem às raízes de arquivos do grafo.'
    }
});

/**
 * The file roots of one file block, by the engine's RAG rule: the graph's `permissions.fileRoots`, else the
 * workspace; the node's `permissions.fileRoots` narrow them.
 */
export function fileRootsOf(graph: FlowStudioGraph, node: FlowStudioNode, workspaceRoot?: string): FlowStudioFileRoots {
    const graphRoots = graph.permissions?.fileRoots?.length ? [...graph.permissions.fileRoots] : workspaceRoot ? [workspaceRoot] : [];
    const roots: FlowStudioFileRoots = { graph: graphRoots };
    if (workspaceRoot) roots.workspaceRoot = workspaceRoot;
    if (node.permissions?.fileRoots?.length) roots.node = [...node.permissions.fileRoots];
    return roots;
}

/**
 * Resolves `candidate` (relative to the workspace) and checks it is inside the roots. A read resolves the real path
 * of the file; a write resolves the real path of its nearest existing parent, so a missing file can be created.
 * Returns the absolute path to use; throws a translated error otherwise.
 */
export async function resolveInsideFileRoots(candidate: string, roots: FlowStudioFileRoots, mode: 'read' | 'write'): Promise<string> {
    const allowed = await canonicalRoots(roots);
    if (!allowed.length) throw new Error(t(roots.graph?.length && roots.node?.length ? 'fileRoots.disjoint' : 'fileRoots.none'));
    const resolved = path.resolve(baseOf(roots), candidate);
    const canonical = mode === 'read' ? await fs.realpath(resolved) : await realpathForWrite(resolved);
    if (!allowed.some(root => isPathInside(canonical, root))) throw new Error(t('fileRoots.outside', { path: candidate }));
    return canonical;
}

/** `absolute` relative to the workspace (else the first graph root), with forward slashes. */
export function workspaceRelative(absolute: string, roots: FlowStudioFileRoots): string {
    return path.relative(baseOf(roots), absolute).split(path.sep).join('/');
}

function baseOf(roots: FlowStudioFileRoots): string {
    return path.resolve(roots.workspaceRoot || roots.graph?.[0] || process.cwd());
}

async function canonicalRoots(roots: FlowStudioFileRoots): Promise<string[]> {
    const base = baseOf(roots);
    const graphRoots = await Promise.all((roots.graph || []).map(root => fs.realpath(path.resolve(base, root))));
    if (!roots.node?.length) return graphRoots;
    const nodeRoots = await Promise.all(roots.node.map(root => fs.realpath(path.resolve(base, root))));
    const result = new Set<string>();
    for (const graphRoot of graphRoots) {
        for (const nodeRoot of nodeRoots) {
            if (isPathInside(nodeRoot, graphRoot)) result.add(nodeRoot);
            else if (isPathInside(graphRoot, nodeRoot)) result.add(graphRoot);
        }
    }
    return [...result];
}

async function realpathForWrite(target: string): Promise<string> {
    const missing: string[] = [];
    let current = target;
    for (;;) {
        try {
            return path.join(await fs.realpath(current), ...missing.reverse());
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            const parent = path.dirname(current);
            if (parent === current) throw error;
            missing.push(path.basename(current));
            current = parent;
        }
    }
}

function isPathInside(candidate: string, root: string): boolean {
    const relative = path.relative(path.resolve(root), path.resolve(candidate));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
