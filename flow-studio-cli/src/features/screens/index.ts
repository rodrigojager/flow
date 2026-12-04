import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
    isRecord,
    keepScreen,
    t,
    validateFlowStudioGraph,
    type A2uiSurface,
    type FlowKeptScreen,
    type FlowStudioGraph
} from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { FlowStudioFileRunStore, type FlowStudioRunRecord } from '../../run-store';
import { findGraphFiles } from '../input/graphs';
import { writeJsonAtomic } from '../schedule/registry';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { FlowScreensService } from './screens-service';

/** What keeping a screen answers. */
export interface FlowKeepScreenAnswer {
    ok: true;
    nodeId: string;
    /** Workspace-relative, forward slashes. */
    graphPath: string;
}

class ScreenKeepError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
}


/** The generated screen `useId` of a run, from its `screen.generated` event, as the screen to keep after its step. */
export function generatedScreenOf(record: FlowStudioRunRecord, useId: string): FlowKeptScreen | undefined {
    const event = [...(record.events || [])].reverse().find(item => item.kind === 'screen.generated' && isRecord(item.detail) && item.detail.useId === useId);
    if (!event?.nodeId || !isRecord(event.detail)) return undefined;
    const detail = event.detail;
    if ((detail.kind !== 'dialog' && detail.kind !== 'panel') || !isRecord(detail.surface) || typeof detail.title !== 'string') return undefined;
    return {
        kind: detail.kind,
        afterNodeId: event.nodeId,
        title: detail.title,
        ...(typeof detail.message === 'string' ? { message: detail.message } : {}),
        surface: detail.surface as unknown as A2uiSurface,
        ...(Array.isArray(detail.data) ? { data: detail.data.filter((name): name is string => typeof name === 'string') } : {})
    };
}

/** The workspace graph file holding the graph `graphId`; the server's own graph first. */
async function graphFileOf(workspaceRoot: string, graphId: string, preferred?: string): Promise<{ file: string; graph: FlowStudioGraph } | undefined> {
    const files = await findGraphFiles(workspaceRoot);
    const ordered = preferred ? [path.resolve(preferred), ...files.filter(file => path.resolve(file) !== path.resolve(preferred))] : files;
    for (const file of ordered) {
        try {
            const graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
            if (isRecord(graph) && graph.id === graphId && Array.isArray(graph.nodes)) return { file, graph };
        } catch {
            continue;
        }
    }
    return undefined;
}

/**
 * Keeps the generated screen `useId` of a run: inserts it with `keepScreen` into the workspace graph of the run's graph
 * id, validates the result and writes the file atomically. Nothing is written when the graph would not validate.
 */
export async function keepGeneratedScreen(workspaceRoot: string, record: FlowStudioRunRecord, useId: string, preferredGraph?: string): Promise<FlowKeepScreenAnswer> {
    const screen = generatedScreenOf(record, useId);
    if (!screen) throw new ScreenKeepError(t('screens.notFound', { runId: record.id, useId }), 404);
    const found = await graphFileOf(workspaceRoot, record.graph.id, preferredGraph);
    if (!found) throw new ScreenKeepError(t('screens.graphNotFound', { graphId: record.graph.id }), 404);
    let kept: { graph: FlowStudioGraph; nodeId: string };
    try {
        kept = keepScreen(found.graph, screen);
    } catch (error) {
        throw new ScreenKeepError(error instanceof Error ? error.message : String(error), 409);
    }
    const validation = validateFlowStudioGraph(kept.graph);
    if (!validation.valid) throw new ScreenKeepError(t('screens.invalid', { errors: validation.errors.map(issue => issue.message).join('; ') }), 422);
    await writeJsonAtomic(found.file, kept.graph, 0o644);
    return { ok: true, nodeId: kept.nodeId, graphPath: path.relative(path.resolve(workspaceRoot), found.file).split(path.sep).join('/') };
}

/** `POST /api/screens/keep` `{ runId, useId }`: keeps a generated screen as a node of the run's workspace graph. */
const keepRoute: FlowRouteHandler = async ({ method, pathname, manager, feature, graphPath, body, sendJson }) => {
    if (pathname !== '/api/screens/keep' || method !== 'POST') return false;
    const payload = await body();
    const runId = typeof payload?.runId === 'string' ? payload.runId : '';
    const useId = typeof payload?.useId === 'string' ? payload.useId : '';
    if (!runId || !useId) {
        sendJson(400, { ok: false, error: t('screens.keepBody') });
        return true;
    }
    const record = await manager.store.get(runId);
    if (!record) {
        sendJson(404, { ok: false, error: t('screens.runNotFound', { id: runId }) });
        return true;
    }
    try {
        sendJson(200, await keepGeneratedScreen(feature.workspaceRoot, record, useId, graphPath));
    } catch (error) {
        sendJson(error instanceof ScreenKeepError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

function fail(json: boolean, message: string): void {
    if (json) printJson({ ok: false, error: message });
    else print(message);
    process.exitCode = 1;
}

/**
 * `flow screens keep <runId> <useId> [--json]` keeps a generated screen in the workspace graph;
 * `flow screens generate --kind dialog|dashboard --describe <text> --model <provider/model> [--json]` builds a screen.
 */
const screensCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'screens');
    const { values, positionals } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: {
            kind: { type: 'string' }, describe: { type: 'string' }, model: { type: 'string' },
            json: { type: 'boolean' }, workspace: { type: 'string' }
        },
        strict: false,
        allowPositionals: true
    });
    const json = values.json === true || ctx.options.json === true;
    const [sub, ...rest] = positionals;
    try {
        if (sub === 'keep') {
            const [runId, useId] = rest;
            if (!runId || !useId) return fail(json, t('screens.command.usage'));
            const store = new FlowStudioFileRunStore(path.join(path.resolve(ctx.workspaceRoot), '.flow-studio', 'runs'));
            const record = await store.get(runId);
            if (!record) return fail(json, t('screens.runNotFound', { id: runId }));
            const answer = await keepGeneratedScreen(ctx.workspaceRoot, record, useId);
            if (json) printJson(answer);
            else print(t('screens.kept', { nodeId: answer.nodeId, graphPath: answer.graphPath }));
            return;
        }
        if (sub === 'generate') {
            const kind = values.kind === 'dialog' || values.kind === 'dashboard' ? values.kind : undefined;
            const description = typeof values.describe === 'string' ? values.describe.trim() : '';
            const model = typeof values.model === 'string' ? values.model : '';
            const slash = model.indexOf('/');
            if (!kind || !description || slash <= 0 || slash === model.length - 1) return fail(json, t('screens.command.usage'));
            const outcome = await new FlowScreensService().generate(
                { kind, description, binding: { providerId: model.slice(0, slash), modelId: model.slice(slash + 1) }, runId: 'cli' },
                AbortSignal.timeout(10 * 60_000)
            );
            if (!outcome.ok) return fail(json, t('screens.generateFailed', { message: outcome.message }));
            if (json) printJson({ ok: true, recipe: outcome.recipe });
            else print(JSON.stringify(outcome.recipe, null, 2));
            return;
        }
        fail(json, t('screens.command.usage'));
    } catch (error) {
        fail(json, error instanceof Error ? error.message : String(error));
    }
};

/** Generated screens: the screens service, `flow screens keep` and `generate`, and `POST /api/screens/keep`. */
export const screensFeature: FlowFeature = {
    id: 'screens',
    messages: {
        en: {
            usage: '  flow screens keep <runId> <useId> [--json] [--workspace <folder>]\n  flow screens generate --kind dialog|dashboard --describe <text> --model <provider/model> [--json]',
            'command.usage': 'Usage: flow screens keep <runId> <useId> [--json] | flow screens generate --kind dialog|dashboard --describe <text> --model <provider/model> [--json]',
            notFound: 'The run {runId} has no generated screen {useId}.',
            runNotFound: 'The run {id} was not found.',
            graphNotFound: 'No graph file of the workspace has the id "{graphId}".',
            invalid: 'The graph would not be valid with the kept screen, so nothing was written: {errors}',
            keepBody: 'Send { "runId": "...", "useId": "..." }.',
            kept: 'Kept the screen as the node {nodeId} in {graphPath}.',
            modelMissing: 'The step has no provider model to build a screen from a description.',
            cancelled: 'The screen generation was cancelled.',
            generateFailed: 'The screen could not be generated: {message}'
        },
        'pt-BR': {
            usage: '  flow screens keep <runId> <useId> [--json] [--workspace <pasta>]\n  flow screens generate --kind dialog|dashboard --describe <texto> --model <provedor/modelo> [--json]',
            'command.usage': 'Uso: flow screens keep <runId> <useId> [--json] | flow screens generate --kind dialog|dashboard --describe <texto> --model <provedor/modelo> [--json]',
            notFound: 'A execução {runId} não tem a tela gerada {useId}.',
            runNotFound: 'A execução {id} não foi encontrada.',
            graphNotFound: 'Nenhum arquivo de grafo do workspace tem o id "{graphId}".',
            invalid: 'O grafo não seria válido com a tela mantida, então nada foi gravado: {errors}',
            keepBody: 'Envie { "runId": "...", "useId": "..." }.',
            kept: 'A tela foi mantida como o nó {nodeId} em {graphPath}.',
            modelMissing: 'O passo não tem um modelo de provedor para montar uma tela a partir de uma descrição.',
            cancelled: 'A geração da tela foi cancelada.',
            generateFailed: 'Não foi possível gerar a tela: {message}'
        }
    },
    services: () => ({ screens: new FlowScreensService() }),
    commands: { screens: screensCommand },
    routes: [keepRoute]
};
