import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
    applyEntryDefaults,
    entryFields,
    entrySchema,
    t,
    validateFlowStudioInput,
    type FlowStudioGraph,
    type FlowStudioInputFieldError
} from '@cybervinci/flow-shared';
import { FlowStudioRunRequestError } from '../../run-manager';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { findGraphFiles, listWorkspaceGraphs } from './graphs';
import { askFields, type FlowFieldAsker } from './prompts';
import { deletePreset, isPresetGraphId, listPresets, savePreset } from './presets';

/** Run input that does not match the Entry schema; the server answers 400 with `errors` per field. */
export class FlowInputValidationError extends FlowStudioRunRequestError {
    constructor(readonly errors: FlowStudioInputFieldError[]) {
        super(t('input.invalid', { details: errors.map(error => `${error.field || 'input'}: ${error.message}`).join('; ') }));
    }
}

const MAX_PROMPT_ROUNDS = 3;

const topField = (error: FlowStudioInputFieldError): string => error.field.split('.')[0];

/**
 * Validates run input against the Entry schema after filling defaults. In an interactive terminal it asks the
 * missing or invalid fields; otherwise it fails with the field errors. Graphs without a schema keep their input as is.
 */
export async function resolveRunInput(
    graph: FlowStudioGraph,
    input: Record<string, unknown> | undefined,
    mode: { interactive: boolean },
    ask: FlowFieldAsker = askFields
): Promise<Record<string, unknown>> {
    const schema = entrySchema(graph);
    if (!schema) return input || {};
    let resolved = applyEntryDefaults(graph, input);
    let validation = validateFlowStudioInput(graph, resolved);
    const fields = entryFields(schema);
    for (let round = 0; !validation.valid && mode.interactive && round < MAX_PROMPT_ROUNDS; round++) {
        const hints = Object.fromEntries(validation.errors.map(error => [topField(error), error.message]));
        const pending = fields.filter(field => hints[field.name] !== undefined);
        if (!pending.length) break;
        resolved = { ...resolved, ...await ask(pending, hints) };
        validation = validateFlowStudioInput(graph, resolved);
    }
    if (!validation.valid) throw new FlowInputValidationError(validation.errors);
    return resolved;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

async function readGraphFile(file: string): Promise<FlowStudioGraph> {
    const graph = JSON.parse(await fs.readFile(file, 'utf8')) as FlowStudioGraph;
    if (!isRecord(graph) || typeof graph.id !== 'string') throw new Error(t('input.graphFile', { file }));
    return graph;
}

/** The workspace graph with this id, when one exists. */
async function findWorkspaceGraph(workspaceRoot: string, graphId: string): Promise<FlowStudioGraph | undefined> {
    for (const file of await findGraphFiles(workspaceRoot)) {
        const graph = await readGraphFile(file).catch(() => undefined);
        if (graph?.id === graphId) return graph;
    }
    return undefined;
}

/** A preset is complete input: its values, with defaults, must pass the Entry schema. */
function assertPresetValues(graph: FlowStudioGraph | undefined, values: unknown): void {
    if (!graph || !isRecord(values)) return;
    const validation = validateFlowStudioInput(graph, applyEntryDefaults(graph, values));
    if (!validation.valid) throw new FlowInputValidationError(validation.errors);
}

async function readInputOption(raw: string | undefined): Promise<Record<string, unknown>> {
    const source = raw?.trim();
    if (!source) throw new Error(t('input.presetsUsage'));
    const parsed = JSON.parse(source.startsWith('@') ? await fs.readFile(path.resolve(source.slice(1)), 'utf8') : source) as unknown;
    if (!isRecord(parsed)) throw new Error(t('input.presetValues'));
    return parsed;
}

/** A graph argument is a graph file or a graph id; the default is the workspace's `flow.graph.json`. */
async function resolveGraphArgument(argument: string | undefined, ctx: FlowFeatureContext): Promise<{ graphId: string; graph?: FlowStudioGraph }> {
    const candidate = argument ? path.resolve(argument) : path.join(ctx.workspaceRoot, 'flow.graph.json');
    const isFile = await fs.stat(candidate).then(stat => stat.isFile(), () => false);
    if (isFile) {
        const graph = await readGraphFile(candidate);
        return { graphId: graph.id, graph };
    }
    if (!argument) throw new Error(t('input.presetsUsage'));
    if (!isPresetGraphId(argument)) throw new Error(t('input.graphId', { graphId: argument }));
    return { graphId: argument, graph: await findWorkspaceGraph(ctx.workspaceRoot, argument) };
}

const runPresetsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const action = remaining[0]?.toLowerCase() || 'list';
    if (action === 'list') {
        const { graphId } = await resolveGraphArgument(remaining[1], ctx);
        const presets = await listPresets(ctx.workspaceRoot, graphId);
        if (ctx.options.json) {
            process.stdout.write(`${JSON.stringify({ graphId, presets }, null, 2)}\n`);
            return;
        }
        process.stdout.write(presets.length
            ? `${presets.map(preset => `${preset.name}\t${preset.createdAt}`).join('\n')}\n`
            : `${t('input.presetsNone', { graphId })}\n`);
        return;
    }
    if (action !== 'save' && action !== 'delete') throw new Error(`${t('input.unknownAction', { action })} ${t('input.presetsUsage')}`);
    const name = remaining[1];
    if (!name) throw new Error(t('input.presetsUsage'));
    const { graphId, graph } = await resolveGraphArgument(remaining[2], ctx);
    if (action === 'save') {
        const values = await readInputOption(ctx.options.input);
        assertPresetValues(graph, values);
        await savePreset(ctx.workspaceRoot, graphId, name, values);
        process.stdout.write(`${t('input.presetSaved', { name, graphId })}\n`);
        return;
    }
    const existed = await deletePreset(ctx.workspaceRoot, graphId, name);
    process.stdout.write(`${t(existed ? 'input.presetDeleted' : 'input.presetNotFound', { name, graphId })}\n`);
};

const graphsRoute: FlowRouteHandler = async ({ method, pathname, manager, feature, sendJson }) => {
    if (method !== 'GET' || pathname !== '/api/graphs') return false;
    sendJson(200, { ok: true, graphs: await listWorkspaceGraphs(feature.workspaceRoot, await manager.list(1000)) });
    return true;
};

const presetsRoute: FlowRouteHandler = async ({ method, pathname, parsed, feature, sendJson, body }) => {
    const match = pathname.match(/^\/api\/presets\/([^/]+)$/);
    if (!match || !['GET', 'POST', 'DELETE'].includes(method)) return false;
    const graphId = decodeURIComponent(match[1]);
    if (!isPresetGraphId(graphId)) {
        sendJson(400, { ok: false, error: t('input.graphId', { graphId }) });
        return true;
    }
    try {
        if (method === 'GET') {
            sendJson(200, { ok: true, graphId, presets: await listPresets(feature.workspaceRoot, graphId) });
            return true;
        }
        const payload = await body();
        if (method === 'DELETE') {
            const name = parsed.searchParams.get('name') ?? payload?.name;
            const existed = await deletePreset(feature.workspaceRoot, graphId, name);
            sendJson(existed ? 200 : 404, { ok: existed, graphId, name });
            return true;
        }
        assertPresetValues(await findWorkspaceGraph(feature.workspaceRoot, graphId), payload?.values);
        sendJson(200, { ok: true, graphId, preset: await savePreset(feature.workspaceRoot, graphId, payload?.name, payload?.values) });
    } catch (error) {
        sendJson(400, { ok: false, error: error instanceof Error ? error.message : String(error), errors: error instanceof FlowInputValidationError ? error.errors : undefined });
    }
    return true;
};

/** The `input` feature: Entry schema validation and prompts, presets and the workspace graphs listing. */
export function createInputFeature(ask: FlowFieldAsker = askFields): FlowFeature {
    return {
        id: 'input',
        messages: {
            en: {
                title: 'Run inputs and presets',
                invalid: 'The run input does not match the Entry fields: {details}',
                cancelled: 'Input cancelled.',
                numberExpected: 'Enter a number.',
                requiredAnswer: 'This field is required.',
                filePlaceholder: 'path relative to the workspace',
                graphId: 'Invalid graph id "{graphId}".',
                graphFile: 'The file {file} is not a Flow graph.',
                presetName: 'A preset needs a name (up to 128 characters).',
                presetValues: 'Preset values must be a JSON object.',
                presetSaved: 'Preset "{name}" saved for {graphId}.',
                presetDeleted: 'Preset "{name}" deleted from {graphId}.',
                presetNotFound: 'Preset "{name}" does not exist for {graphId}.',
                presetsNone: 'No presets for {graphId}.',
                unknownAction: 'Unknown presets action: {action}.',
                presetsUsage: 'Usage: flow presets list [graph] [--json] | flow presets save <name> [graph] --input <json|@file> | flow presets delete <name> [graph]. A graph is a graph file or a graph id; the default is flow.graph.json.'
            },
            'pt-BR': {
                title: 'Entradas e predefinições de execução',
                invalid: 'A entrada da execução não corresponde aos campos da Entrada: {details}',
                cancelled: 'Entrada cancelada.',
                numberExpected: 'Digite um número.',
                requiredAnswer: 'Este campo é obrigatório.',
                filePlaceholder: 'caminho relativo ao workspace',
                graphId: 'Id de grafo inválido "{graphId}".',
                graphFile: 'O arquivo {file} não é um grafo do Flow.',
                presetName: 'Uma predefinição precisa de nome (até 128 caracteres).',
                presetValues: 'Os valores da predefinição devem ser um objeto JSON.',
                presetSaved: 'Predefinição "{name}" salva para {graphId}.',
                presetDeleted: 'Predefinição "{name}" apagada de {graphId}.',
                presetNotFound: 'A predefinição "{name}" não existe para {graphId}.',
                presetsNone: 'Nenhuma predefinição para {graphId}.',
                unknownAction: 'Ação de presets desconhecida: {action}.',
                presetsUsage: 'Uso: flow presets list [grafo] [--json] | flow presets save <nome> [grafo] --input <json|@arquivo> | flow presets delete <nome> [grafo]. Um grafo é um arquivo de grafo ou um id de grafo; o padrão é flow.graph.json.'
            }
        },
        commands: { presets: runPresetsCommand },
        routes: [graphsRoute, presetsRoute],
        resolveRunInput: (graph, input, mode) => resolveRunInput(graph, input, mode, ask)
    };
}

export const inputFeature: FlowFeature = createInputFeature();

export { askFields } from './prompts';
export type { FlowFieldAsker } from './prompts';
