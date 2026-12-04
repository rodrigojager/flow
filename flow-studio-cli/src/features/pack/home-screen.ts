import fs from 'node:fs/promises';
import path from 'node:path';
import type { Problem, Recipe, Row, RunResult } from '@jgenui/core';
import type { DescribedEntity, DescribedField, ModelStructure } from '@jgenui/generator';
import {
    blockHandlerFor,
    entryFields,
    entrySchema,
    isRecord,
    jgenuiCatalog,
    jgenuiCore,
    latestPanels,
    panelRows,
    panelRunResult,
    t,
    type FlowStudioGraph,
    type FlowStudioNode,
    type FlowStudioPanelShown
} from 'flow-studio-shared';
import { jgenuiGenerator } from '../../jgenui';
import type { FlowStudioRunManager } from '../../run-manager';
import type { FlowStudioRunRecord } from '../../run-store';
import { createGeneratorModel, type FlowGeneratorTarget } from '../screens/generator-model';
import { graphNodes } from './portability';

/** The data source every home screen entry names: rows come from the last completed run's state. */
export const HOME_SCREEN_SOURCE = 'flow-last-run';
/** The query language of a home screen entry: its text is a state path (`report.items`). */
export const HOME_SCREEN_QUERY_LANGUAGE = 'state-path';
/** Where the home screen sits in the packed workspace (`{ recipe }`). */
export const HOME_SCREEN_FILE = '.flow-studio/app/home.json';
/** The entity that lists the flow's Entry fields in the structure the assistant reads. */
const INPUT_ENTITY = 'input';

/**
 * How the assistant builds a home screen. A dashboard has no actions (jgenui refuses them) and its renderer reports
 * only parameter changes, so the Entry fields are the recipe's parameters and Flow draws the Run button beside it.
 */
const GUIDE = [
    `Every data entry names the source "${HOME_SCREEN_SOURCE}" with the query { "language": "${HOME_SCREEN_QUERY_LANGUAGE}", "text": "<entity name>" }:`,
    'the entity name is a state path of the last completed run of the flow; a list of objects gives one row per object, an object gives one row.',
    `The entity "${INPUT_ENTITY}" lists the flow's Entry fields, which are not rows: declare each field the person should set as a parameter of the`,
    'same name under "params" (type text, number, boolean, date, or choice with its options, and the field\'s default) and ask for it with an input',
    'component bound to { "@path": "/params/<field>" }. Write no actions: the app draws a Run button that runs the flow with those parameters.'
].join(' ');

/** A JSON Schema type as the model reads it. */
function fieldType(schema: Record<string, unknown>): string {
    if (Array.isArray(schema.enum)) return 'string (one of the options)';
    if (typeof schema.type === 'string') return schema.format ? `${schema.type} (${String(schema.format)})` : schema.type;
    return 'string';
}

/** A value's type as the model reads it. */
function valueType(value: unknown): string {
    if (Array.isArray(value)) return 'list';
    if (value === null || value === undefined) return 'string';
    return typeof value === 'object' ? 'object' : typeof value;
}

/** Reads a dotted state path (`report.items`) of a run's state; unsafe segments read nothing. */
export function readStateValue(state: unknown, statePath: string): unknown {
    let cursor = state;
    for (const part of statePath.split('.').map(item => item.trim()).filter(Boolean)) {
        if (part === '__proto__' || part === 'prototype' || part === 'constructor') return undefined;
        if (!isRecord(cursor) || !Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
        cursor = cursor[part];
    }
    return cursor;
}

/** The state paths a node writes: a block's `outputPath`, an agent's outputs. */
function nodeOutputPaths(node: FlowStudioNode): string[] {
    const paths = new Set<string>();
    const handler = blockHandlerFor(node.type);
    const config = handler ? (node as unknown as Record<string, unknown>)[handler.configKey] : undefined;
    if (isRecord(config) && typeof config.outputPath === 'string' && config.outputPath.trim()) paths.add(config.outputPath.trim());
    for (const name of Object.keys(node.outputs || {})) if (name.trim()) paths.add(name.trim());
    return [...paths];
}

/** The fields of the rows a state value gives, from a sample run when there is one. */
function sampleFields(sample: unknown): DescribedField[] {
    const first = panelRows(sample)[0];
    if (!first) return [];
    return Object.entries(first).slice(0, 40).map(([name, value]) => ({ name, type: valueType(value) }));
}

/**
 * What the assistant may build the home screen from, as jgenui's `ModelStructure`: one source, `flow-last-run`,
 * whose entities are the Entry fields (`input`), each node's output state path and each Panel node's data paths.
 * With `lastState` (the last completed run's final state), the fields of each path are read from its rows.
 */
export function flowStructure(graph: FlowStudioGraph, lastState?: Record<string, unknown>): ModelStructure {
    const entities: DescribedEntity[] = [];
    const fields = entryFields(entrySchema(graph));
    entities.push({
        name: INPUT_ENTITY,
        description: 'The Entry fields of the flow: parameters of the home screen that the Run button passes to the flow, never rows.',
        fields: fields.map(field => ({
            name: field.name,
            type: fieldType(field.schema),
            ...(typeof field.schema.title === 'string' ? { label: field.schema.title } : {}),
            ...(typeof field.schema.description === 'string' ? { description: field.schema.description } : {})
        })),
        relationships: []
    });
    const seen = new Set<string>([INPUT_ENTITY]);
    const add = (statePath: string, description: string): void => {
        if (seen.has(statePath)) return;
        seen.add(statePath);
        entities.push({ name: statePath, description, fields: sampleFields(lastState ? readStateValue(lastState, statePath) : undefined), relationships: [] });
    };
    for (const node of graphNodes(graph)) {
        for (const statePath of nodeOutputPaths(node)) add(statePath, `Written by the step "${node.label || node.id}" (${node.type}).`);
        for (const [name, statePath] of Object.entries(node.panel?.data || {})) {
            add(statePath, `Shown as "${name}" in the panel "${node.panel?.title || node.label || node.id}".`);
        }
    }
    return { sources: [{ id: HOME_SCREEN_SOURCE, guide: GUIDE, entities }] };
}

/**
 * Problems of a home screen recipe: a dashboard recipe that passes `validateRecipe` on jgenui's base catalog (without
 * the text stage; a dashboard has no actions), whose data entries all name `flow-last-run`, whose parameters are all
 * Entry fields of the flow, and whose inputs are all bound to one of them (`/params/<field>`).
 */
export function homeScreenProblems(recipe: unknown, graph: FlowStudioGraph): Problem[] {
    const core = jgenuiCore();
    const { baseCatalog } = jgenuiCatalog();
    const problems = core.validateRecipe(recipe, { catalog: baseCatalog }).filter(problem => problem.stage !== 'text');
    if (problems.length) return problems;
    const valid = recipe as Recipe;
    if (valid.kind !== 'dashboard') problems.push({ stage: 'envelope', path: '/kind', message: 'A home screen is a recipe of kind "dashboard".' });
    for (const [name, entry] of Object.entries(valid.data || {})) {
        if (entry.source !== HOME_SCREEN_SOURCE) {
            problems.push({ stage: 'data', path: `/data/${name}/source`, message: `The data entry "${name}" names the source "${entry.source}"; a home screen reads only "${HOME_SCREEN_SOURCE}".` });
        }
    }
    const fieldNames = new Set(entryFields(entrySchema(graph)).map(field => field.name));
    const fieldList = [...fieldNames].join(', ') || 'none';
    for (const name of Object.keys(valid.params || {})) {
        if (!fieldNames.has(name)) problems.push({ stage: 'envelope', path: `/params/${name}`, message: `The parameter "${name}" is not an Entry field of the flow; the Entry fields are: ${fieldList}.` });
    }
    for (const input of core.collectChecks(valid, baseCatalog)) {
        const field = input.path.startsWith('/params/') ? input.path.slice('/params/'.length) : undefined;
        if (!field || field.includes('/') || !fieldNames.has(field)) {
            const index = valid.surface.components.findIndex(component => component.id === input.id);
            problems.push({
                stage: 'bindings', path: `/surface/components/${index}`,
                message: `The input "${input.id}" is bound to ${input.path}; bind each input to /params/<field>, a parameter named after one of the Entry fields: ${fieldList}.`
            });
        }
    }
    return problems;
}

/** The rows of each home screen data entry, read from the run's final state and run as a panel's are. */
export function homeScreenRun(recipe: Recipe, state: Record<string, unknown>): RunResult {
    const rows: Record<string, Row[]> = {};
    for (const [name, entry] of Object.entries(recipe.data || {})) rows[name] = panelRows(readStateValue(state, entry.query.text));
    return panelRunResult(recipe, rows);
}

/** What `POST /api/pack/home-screen` and `flow pack home-screen` answer. */
export type FlowHomeScreenOutcome = { ok: true; recipe: Recipe } | { ok: false; message: string };

/**
 * Builds or edits a home screen with jgenui's generator: `message` is the person's request, `recipe` the screen to
 * change (sent as the context recipe), `target` the model of the Studio's AI authoring profile.
 */
export async function generateHomeScreen(request: {
    graph: FlowStudioGraph; message: string; recipe?: Recipe; target?: FlowGeneratorTarget; lastState?: Record<string, unknown>;
}): Promise<FlowHomeScreenOutcome> {
    const message = request.message.trim();
    if (!message) return { ok: false, message: t('pack.homeMessageRequired') };
    if (!request.target?.providerId || !request.target.modelId) return { ok: false, message: t('pack.homeModelMissing') };
    const { baseCatalog } = jgenuiCatalog();
    try {
        const outcome = await jgenuiGenerator().generateRecipe({
            prompt: message,
            kind: 'dashboard',
            catalog: baseCatalog,
            structure: flowStructure(request.graph, request.lastState),
            ...(request.recipe ? { context: { recipe: request.recipe } } : {}),
            validate: async recipe => homeScreenProblems(recipe, request.graph)
        }, createGeneratorModel(request.target));
        return outcome.ok ? { ok: true, recipe: outcome.recipe } : { ok: false, message: t('pack.homeFailed', { message: outcome.message }) };
    } catch (error) {
        return { ok: false, message: t('pack.homeFailed', { message: error instanceof Error ? error.message : String(error) }) };
    }
}

/** A `provider/model` text or a `{ providerId, modelId }` object as a generator target; a `provider/` prefix of the model is dropped. */
export function generatorTarget(value: unknown): FlowGeneratorTarget | undefined {
    let providerId: string | undefined;
    let modelId: string | undefined;
    let reasoningEffort: string | undefined;
    if (typeof value === 'string') {
        const slash = value.indexOf('/');
        if (slash > 0 && slash < value.length - 1) [providerId, modelId] = [value.slice(0, slash), value.slice(slash + 1)];
    } else if (isRecord(value)) {
        providerId = typeof value.providerId === 'string' ? value.providerId.trim() : undefined;
        modelId = typeof value.modelId === 'string' ? value.modelId.trim() : undefined;
        reasoningEffort = typeof value.reasoningEffort === 'string' ? value.reasoningEffort : undefined;
    }
    if (!providerId || !modelId) return undefined;
    if (modelId.startsWith(`${providerId}/`)) modelId = modelId.slice(providerId.length + 1);
    return { providerId, modelId, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

/** Reads a home screen file (`{ recipe }`) and checks it against the flow; a problem throws with its message. */
export async function readHomeScreenFile(file: string, graph: FlowStudioGraph): Promise<Recipe> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        throw new Error(t('pack.homeUnreadable', { file, detail: error instanceof Error ? error.message : String(error) }));
    }
    return checkedHomeScreen(isRecord(parsed) && 'recipe' in parsed ? parsed.recipe : parsed, graph);
}

/** A home screen recipe that passes `homeScreenProblems`; otherwise an error listing the problems. */
export function checkedHomeScreen(recipe: unknown, graph: FlowStudioGraph): Recipe {
    const problems = homeScreenProblems(recipe, graph);
    if (problems.length) throw new Error(t('pack.homeInvalid', { problems: problems.map(problem => `${problem.path}: ${problem.message}`).join('; ') }));
    return recipe as Recipe;
}

/** The home screen of a workspace (`.flow-studio/app/home.json`), or undefined when it has none or it cannot be read. */
export async function workspaceHomeScreen(workspaceRoot: string): Promise<Recipe | undefined> {
    try {
        const parsed = JSON.parse(await fs.readFile(path.join(workspaceRoot, ...HOME_SCREEN_FILE.split('/')), 'utf8')) as unknown;
        return isRecord(parsed) && isRecord(parsed.recipe) ? parsed.recipe as unknown as Recipe : undefined;
    } catch {
        return undefined;
    }
}

/** The last completed run of a flow in the workspace's run store. */
export async function lastCompletedRun(manager: FlowStudioRunManager, graphId: string): Promise<FlowStudioRunRecord | undefined> {
    const summaries = (await manager.store.listSummaries())
        .filter(summary => summary.flowId === graphId && summary.status === 'completed')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    for (const summary of summaries) {
        const record = await manager.store.get(summary.runId).catch(() => undefined);
        if (record?.status === 'completed') return record;
    }
    return undefined;
}

/** What `GET /api/app` answers: the app's name, its home screen and the last completed run's rows and panels. */
export interface FlowAppAnswer {
    ok: true;
    name: string;
    home?: Recipe;
    lastRun?: { id: string; finishedAt: string };
    run?: RunResult;
    panels: FlowStudioPanelShown[];
}

/** The answer of `GET /api/app` for a flow, its workspace and the last completed run. */
export function appAnswer(graph: FlowStudioGraph, home: Recipe | undefined, last: FlowStudioRunRecord | undefined): FlowAppAnswer {
    const state = isRecord(last?.result?.finalContext) ? last.result.finalContext as Record<string, unknown> : undefined;
    return {
        ok: true,
        name: graph.name || graph.id,
        ...(home ? { home } : {}),
        ...(last ? { lastRun: { id: last.id, finishedAt: last.result?.finishedAt || last.updatedAt } } : {}),
        ...(home && state ? { run: homeScreenRun(home, state) } : {}),
        panels: last ? latestPanels(last.events || []).filter(panel => (panel.channels || ['studio', 'app']).includes('app')) : []
    };
}
