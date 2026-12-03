import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
    FLOW_STUDIO_TRIGGER_KINDS,
    isRecord,
    t,
    validateTrigger,
    type FlowStudioGraph,
    type FlowStudioTrigger
} from 'flow-studio-shared';
import { createLaunchBuilder } from '../../launch';
import { print, printJson } from '../../print';
import { FlowStudioRunManager } from '../../run-manager';
import { FlowStudioFileRunStore, type FlowStudioRunRecord } from '../../run-store';
import { daemonRequest } from '../schedule/control';
import { findTrigger, resolveGraph, workspaceOf } from '../schedule/index';
import { listTriggers, readRegistry, readState, registerWorkspace, type FlowTriggerListing } from '../schedule/registry';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { sampleEvent } from './samples';
import { sourceOf } from './sources/index';
import { startTriggeredRun } from './start';
import { tunnelCommand, tunnelRoutes } from './tunnel';
import type { FlowTriggerEvent } from './types';

/** Inline JSON, or `@file` holding JSON. */
async function readJsonOption(raw: string, errorKey: string): Promise<unknown> {
    try {
        return JSON.parse(raw.startsWith('@') ? await fs.readFile(path.resolve(raw.slice(1)), 'utf8') : raw) as unknown;
    } catch (error) {
        throw new Error(t(errorKey, { detail: error instanceof Error ? error.message : String(error) }));
    }
}

/** The error messages of a trigger, checked against its graph (an empty list when it is valid). */
export function triggerErrors(trigger: unknown, graph: FlowStudioGraph): string[] {
    const errors: string[] = [];
    validateTrigger(trigger as FlowStudioTrigger, (kind, _code, message) => { if (kind === 'error') errors.push(message); }, graph);
    return errors;
}

const writeGraph = (file: string, graph: FlowStudioGraph): Promise<void> => fs.writeFile(file, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');

/** The event of a Test run: the given payload, or the kind's sample. */
async function testEvent(trigger: FlowStudioTrigger, graph: FlowStudioGraph, raw: unknown): Promise<FlowTriggerEvent> {
    if (raw === undefined) return sampleEvent(trigger, graph);
    if (!isRecord(raw)) throw new Error(t('triggers.eventNotObject'));
    return { payload: raw, summary: t('triggers.customEventSummary') };
}

/** Starts a Test run of a trigger: no overlap and no history; the record carries `test: true`. */
async function startTestRun(args: { manager: FlowStudioRunManager; ctx: FlowFeatureContext; file: string; graph: FlowStudioGraph; trigger: FlowStudioTrigger; event?: unknown }): Promise<FlowStudioRunRecord> {
    const { manager, ctx, file, graph, trigger } = args;
    const errors = triggerErrors(trigger, graph);
    if (errors.length) throw new Error(t('triggers.invalid', { trigger: trigger.id, errors: errors.join(' ') }));
    const workspaceRoot = workspaceOf(file, ctx);
    const options = trigger.mode === 'simulate' ? { ...ctx.options, simulate: true } : ctx.options;
    const launch = createLaunchBuilder({ workspaceRoot, graphPath: file, options });
    return startTriggeredRun({ manager, launch, graph, trigger, event: await testEvent(trigger, graph, args.event), test: true });
}

function describeListing(item: FlowTriggerListing): string {
    const state = t(item.enabled ? 'schedule.enabled' : 'schedule.disabled');
    const detail = item.kind === 'schedule' ? `${item.cron ?? '-'} ${item.tz}` : item.address?.localUrl || '';
    return [`${item.graph}#${item.triggerId}`, t(`triggers.kind.${item.kind}`), state, detail].filter(Boolean).join('  ');
}

async function runTriggersCommand(remaining: string[], ctx: FlowFeatureContext): Promise<void> {
    const action = remaining[0]?.toLowerCase() || 'list';
    switch (action) {
        case 'list': {
            const registry = await readRegistry();
            const daemon = await daemonRequest('GET', '/status');
            const modules = isRecord(daemon?.payload.modules) ? daemon!.payload.modules : {};
            const port = isRecord(modules.webhook) && typeof modules.webhook.port === 'number' ? modules.webhook.port : undefined;
            const triggers = await listTriggers([ctx.workspaceRoot, ...registry.workspaces], await readState(), new Date(), 3, port);
            if (ctx.options.json) {
                printJson({ ok: true, daemon: { running: daemon?.status === 200 }, triggers });
                return;
            }
            if (!triggers.length) print(t('triggers.listNone'));
            for (const item of triggers) {
                print(`${item.workspace}  ${describeListing(item)}`);
                if (item.invalid) print(`  ${t('schedule.logInvalid', { reason: item.invalid })}`);
            }
            return;
        }
        case 'add': {
            const { file, graph } = await resolveGraph(remaining[1], ctx);
            if (!ctx.options.trigger) throw new Error(t('triggers.usage'));
            const trigger = await readJsonOption(ctx.options.trigger, 'triggers.triggerJson') as FlowStudioTrigger;
            const errors = triggerErrors(trigger, graph);
            if (isRecord(trigger) && (graph.triggers || []).some(item => item.id === trigger.id)) errors.push(t('triggers.duplicateId', { id: String(trigger.id) }));
            if (errors.length) throw new Error(t('triggers.invalid', { trigger: isRecord(trigger) ? String(trigger.id ?? '') : '', errors: errors.join(' ') }));
            graph.triggers = [...(graph.triggers || []), trigger];
            await writeGraph(file, graph);
            const workspace = workspaceOf(file, ctx);
            const registered = await registerWorkspace(workspace);
            if (ctx.options.json) {
                printJson({ ok: true, graph: graph.id, trigger, registered });
                return;
            }
            print(t('triggers.added', { trigger: trigger.id, graph: graph.id }));
            if (registered) print(t('schedule.registered', { workspace }));
            return;
        }
        case 'enable':
        case 'disable':
        case 'remove': {
            const { file, graph } = await resolveGraph(remaining[1], ctx);
            const trigger = findTrigger(graph, remaining[2]);
            if (action === 'remove') graph.triggers = (graph.triggers || []).filter(item => item !== trigger);
            else trigger.enabled = action === 'enable';
            await writeGraph(file, graph);
            const workspace = workspaceOf(file, ctx);
            const registered = action === 'enable' ? await registerWorkspace(workspace) : false;
            if (ctx.options.json) {
                printJson({ ok: true, graph: graph.id, trigger: trigger.id, ...(action === 'remove' ? { removed: true } : { enabled: trigger.enabled }) });
                return;
            }
            print(t(action === 'remove' ? 'triggers.removed' : action === 'enable' ? 'schedule.triggerEnabled' : 'schedule.triggerDisabled', { trigger: trigger.id, graph: graph.id }));
            if (registered) print(t('schedule.registered', { workspace }));
            return;
        }
        case 'test': {
            const { file, graph } = await resolveGraph(remaining[1], ctx);
            const trigger = findTrigger(graph, remaining[2]);
            const event = ctx.options.event ? await readJsonOption(ctx.options.event, 'triggers.eventJson') : undefined;
            const workspace = workspaceOf(file, ctx);
            const store = new FlowStudioFileRunStore(path.join(workspace, '.flow-studio', 'runs'));
            await store.initialize();
            const manager = new FlowStudioRunManager(store);
            const started = await startTestRun({ manager, ctx, file, graph, trigger, event });
            await registerWorkspace(workspace);
            // Waits until the run ends or waits for a person.
            const record = await manager.wait(started.id);
            if (ctx.options.json) printJson({ ok: record.status === 'completed' || record.status === 'waiting', runId: record.id, status: record.status });
            else print(t('triggers.tested', { trigger: trigger.id, runId: record.id, status: record.status }));
            if (record.status === 'failed' || record.status === 'cancelled') process.exitCode = 1;
            return;
        }
        default: {
            for (const kind of FLOW_STUDIO_TRIGGER_KINDS) {
                const handler = sourceOf(kind)?.actions?.[action];
                if (handler) return handler(remaining, ctx);
            }
            throw new Error(`${t('schedule.unknownAction', { action })} ${t('triggers.usage')}`);
        }
    }
}

/** `POST /api/triggers/test` (`{ graph, trigger, event? }`): starts a Test run in this server; answers `{ ok, runId, status }`. */
const testRoute: FlowRouteHandler = async ({ method, pathname, body, sendJson, manager, feature }) => {
    if (method !== 'POST' || pathname !== '/api/triggers/test') return false;
    const payload = await body() || {};
    try {
        const { file, graph } = await resolveGraph(typeof payload.graph === 'string' ? payload.graph : undefined, feature);
        const trigger = findTrigger(graph, typeof payload.trigger === 'string' ? payload.trigger : undefined);
        const record = await startTestRun({ manager, ctx: feature, file, graph, trigger, event: payload.event });
        sendJson(200, { ok: true, runId: record.id, status: record.status });
    } catch (error) {
        sendJson(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

/** `POST /api/triggers/refresh`: asks the daemon to tick now (after a save); answers `{ ok, running }`. */
const refreshRoute: FlowRouteHandler = async ({ method, pathname, sendJson }) => {
    if (method !== 'POST' || pathname !== '/api/triggers/refresh') return false;
    const answer = await daemonRequest('POST', '/tick');
    sendJson(200, { ok: true, running: answer?.status === 200 });
    return true;
};

const KIND_LABELS = {
    en: { schedule: 'schedule', webhook: 'webhook', folder: 'folder', run: 'run finished', email: 'e-mail', git: 'git', logon: 'logon', telegram: 'Telegram command' },
    'pt-BR': { schedule: 'agendamento', webhook: 'webhook', folder: 'pasta', run: 'execução terminada', email: 'e-mail', git: 'git', logon: 'logon', telegram: 'comando do Telegram' }
};
const kindMessages = (language: 'en' | 'pt-BR'): Record<string, string> =>
    Object.fromEntries(Object.entries(KIND_LABELS[language]).map(([kind, label]) => [`kind.${kind}`, label]));

/** The `triggers` feature: `flow triggers`, `flow tunnel`, the Test and refresh routes and the tunnel routes. */
export const triggersFeature: FlowFeature = {
    id: 'triggers',
    messages: {
        en: {
            usage: '  flow triggers list [--json] | add <graph> --trigger <json|@file> | enable|disable|remove <graph> <trigger> | test <graph> <trigger> [--event <json|@file>] [--json]',
            listNone: 'No triggers in this workspace or in the registered workspaces.',
            added: 'Added the trigger "{trigger}" to "{graph}".',
            removed: 'Removed the trigger "{trigger}" from "{graph}".',
            tested: 'Test of "{trigger}": run {runId} is {status}.',
            invalid: 'The trigger "{trigger}" is not valid: {errors}',
            triggerJson: 'The value of --trigger is not valid JSON: {detail}',
            eventJson: 'The value of --event is not valid JSON: {detail}',
            eventNotObject: 'The test event must be a JSON object.',
            customEventSummary: 'test event',
            ...kindMessages('en')
        },
        'pt-BR': {
            usage: '  flow triggers list [--json] | add <grafo> --trigger <json|@arquivo> | enable|disable|remove <grafo> <gatilho> | test <grafo> <gatilho> [--event <json|@arquivo>] [--json]',
            listNone: 'Nenhum gatilho neste workspace nem nos workspaces registrados.',
            added: 'Gatilho "{trigger}" adicionado a "{graph}".',
            removed: 'Gatilho "{trigger}" removido de "{graph}".',
            tested: 'Teste de "{trigger}": a execução {runId} está {status}.',
            invalid: 'O gatilho "{trigger}" não é válido: {errors}',
            triggerJson: 'O valor de --trigger não é um JSON válido: {detail}',
            eventJson: 'O valor de --event não é um JSON válido: {detail}',
            eventNotObject: 'O evento de teste precisa ser um objeto JSON.',
            customEventSummary: 'evento de teste',
            ...kindMessages('pt-BR')
        }
    },
    commands: { triggers: runTriggersCommand, tunnel: tunnelCommand },
    routes: [testRoute, refreshRoute, ...tunnelRoutes]
};
