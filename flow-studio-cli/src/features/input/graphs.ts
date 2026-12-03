import { promises as fs } from 'node:fs';
import path from 'node:path';
import { flowStudioInputKind, nextRuns, type FlowStudioGraph, type FlowStudioInputKind, type FlowStudioScheduleTrigger, type FlowStudioTrigger } from 'flow-studio-shared';
import type { FlowStudioRunRecord } from '../../run-store';

/** One graph of the workspace, as the Flows home lists it. */
export interface FlowGraphListing {
    /** Workspace-relative path with forward slashes, accepted by `GET /api/graph?path=`. */
    path: string;
    id: string;
    name: string;
    inputKind: FlowStudioInputKind;
    triggers: FlowStudioTrigger[];
    lastRun: { id: string; status: FlowStudioRunRecord['status']; at: string } | null;
    nextRun: string | null;
}

const SKIPPED_DIRECTORIES = new Set(['node_modules', '.flow-studio', '.git']);
const MAX_DEPTH = 8;

const isGraphFile = (name: string): boolean => name === 'flow.graph.json' || name.endsWith('.graph.json');

/** Graph files under the workspace (`*.graph.json`, `flow.graph.json`), skipping `node_modules` and `.flow-studio`. */
export async function findGraphFiles(workspaceRoot: string): Promise<string[]> {
    const found: string[] = [];
    const visit = async (directory: string, depth: number): Promise<void> => {
        let entries;
        try {
            entries = await fs.readdir(directory, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_DIRECTORIES.has(entry.name) && depth < MAX_DEPTH) await visit(full, depth + 1);
            } else if (entry.isFile() && isGraphFile(entry.name)) {
                found.push(full);
            }
        }
    };
    await visit(path.resolve(workspaceRoot), 0);
    return found;
}

async function readGraph(file: string): Promise<FlowStudioGraph | undefined> {
    try {
        const graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
        return graph && typeof graph === 'object' && typeof graph.id === 'string' && Array.isArray(graph.nodes) ? graph : undefined;
    } catch {
        return undefined;
    }
}

/** The earliest next run of the enabled schedules, or null. */
export function nextTriggerRun(triggers: FlowStudioTrigger[], from = new Date()): string | null {
    const next = triggers
        .filter((trigger): trigger is FlowStudioScheduleTrigger => trigger.enabled !== false && trigger.kind === 'schedule')
        .flatMap(trigger => nextRuns(trigger, from, 1))
        .sort((left, right) => left.getTime() - right.getTime())[0];
    return next ? next.toISOString() : null;
}

/** Lists the workspace's graphs with input kind, triggers, last run (from the run history) and next run. */
export async function listWorkspaceGraphs(workspaceRoot: string, runs: FlowStudioRunRecord[]): Promise<FlowGraphListing[]> {
    const latest = new Map<string, FlowStudioRunRecord>();
    for (const run of runs) {
        const graphId = run.graph?.id;
        const current = graphId ? latest.get(graphId) : undefined;
        if (graphId && (!current || current.createdAt < run.createdAt)) latest.set(graphId, run);
    }
    const listings: FlowGraphListing[] = [];
    for (const file of await findGraphFiles(workspaceRoot)) {
        const graph = await readGraph(file);
        if (!graph) continue;
        const triggers = Array.isArray(graph.triggers) ? graph.triggers : [];
        const last = latest.get(graph.id);
        listings.push({
            path: path.relative(path.resolve(workspaceRoot), file).split(path.sep).join('/'),
            id: graph.id,
            name: typeof graph.name === 'string' ? graph.name : graph.id,
            inputKind: flowStudioInputKind(graph),
            triggers,
            lastRun: last ? { id: last.id, status: last.status, at: last.updatedAt || last.createdAt } : null,
            nextRun: nextTriggerRun(triggers)
        });
    }
    return listings;
}
