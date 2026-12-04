import { registerMessages, t, type FlowStudioBlockServices, type FlowStudioGraph, type FlowStudioRunEvent } from 'flow-studio-shared';
import type { FlowStudioRunManager } from '../run-manager';
import type { FlowStudioCliOptions } from '../cli';
import type { FlowStudioRunRecord } from '../run-store';
import { secretsFeature, vaultSecrets } from '../secrets';
import { inputFeature } from './input/index';
import { httpRssFeature } from './http-rss/index';
import { dataFeature } from './data/index';
import { chartFeature } from './chart/index';
import { notifyFeature } from './notify/index';
import { mcpFeature } from './mcp/index';
import { scheduleFeature } from './schedule/index';
import { triggersFeature } from './triggers/index';
import { dialogFeature } from './dialog/index';
import { templatesFeature } from './templates/index';
import { packFeature } from './pack/index';
import { runsFeature } from './runs/index';
import { inboxFeature } from './inbox/index';
import { onFailureFeature } from './on-failure/index';
import { toolsFeature } from './tools/index';
import { panelFeature } from './panel/index';
import { screensFeature } from './screens/index';
import { documentsFeature } from './documents/index';
import { knowledgeFeature } from './knowledge/index';
import { databaseFeature } from './database/index';
import type { FlowFeature, FlowFeatureCommand, FlowFeatureContext, FlowRouteContext, FlowRunWaitingMode } from './types';

/** The plan's features, one folder each; listed once here and consulted by the CLI and the server. */
export const FEATURES: readonly FlowFeature[] = [
    inputFeature, httpRssFeature, dataFeature, chartFeature, notifyFeature,
    mcpFeature, scheduleFeature, triggersFeature, dialogFeature, templatesFeature, packFeature, runsFeature, inboxFeature,
    onFailureFeature, toolsFeature, panelFeature, screensFeature, documentsFeature, knowledgeFeature, databaseFeature
];

/** Everything the command switch and the HTTP handler consult: host features first, then FEATURES. */
export const HOST_FEATURES: readonly FlowFeature[] = [secretsFeature, ...FEATURES];

for (const feature of HOST_FEATURES) if (feature.messages) registerMessages(feature.id, feature.messages);

export function createFeatureContext(workspaceRoot: string, options: FlowStudioCliOptions): FlowFeatureContext {
    return { workspaceRoot, options, secrets: vaultSecrets };
}

/** Merges the services every feature gives to blocks; a later feature never replaces an earlier one. */
export function createBlockServices(ctx: FlowFeatureContext): FlowStudioBlockServices {
    const services: FlowStudioBlockServices = {};
    for (const feature of HOST_FEATURES) {
        for (const [key, service] of Object.entries(feature.services?.(ctx) || {})) {
            const slot = key as keyof FlowStudioBlockServices;
            if (service && !services[slot]) (services as Record<string, unknown>)[slot] = service;
        }
    }
    return services;
}

/** The help lines of every feature whose bundle has a `usage` message, in `HOST_FEATURES` order. */
export function featureUsageLines(): string[] {
    return HOST_FEATURES.filter(feature => feature.messages?.en.usage !== undefined).map(feature => t(`${feature.id}.usage`));
}

export function findFeatureCommand(command: string): FlowFeatureCommand | undefined {
    for (const feature of HOST_FEATURES) {
        const handler = feature.commands?.[command];
        if (handler) return handler;
    }
    return undefined;
}

/** Resolves true when a feature route answered the request. */
export async function handleFeatureRoute(ctx: FlowRouteContext): Promise<boolean> {
    for (const feature of HOST_FEATURES) {
        for (const route of feature.routes || []) if (await route(ctx)) return true;
    }
    return false;
}

export async function resolveFeatureRunInput(graph: FlowStudioGraph, input: Record<string, unknown> | undefined, mode: { interactive: boolean }, ctx: FlowFeatureContext): Promise<Record<string, unknown>> {
    let resolved = input || {};
    for (const feature of HOST_FEATURES) if (feature.resolveRunInput) resolved = await feature.resolveRunInput(graph, resolved, mode, ctx);
    return resolved;
}

/** Resolves 'answered' as soon as one feature answered the waiting run. */
export async function notifyRunWaiting(record: FlowStudioRunRecord, mode: FlowRunWaitingMode, ctx: FlowFeatureContext): Promise<'answered' | 'not-handled'> {
    for (const feature of HOST_FEATURES) {
        if (feature.onRunWaiting && await feature.onRunWaiting(record, mode, ctx) === 'answered') return 'answered';
    }
    return 'not-handled';
}

export async function startFeatures(server: Parameters<NonNullable<FlowFeature['onServerStart']>>[0], ctx: FlowFeatureContext): Promise<void> {
    for (const feature of HOST_FEATURES) await feature.onServerStart?.(server, ctx);
}

/** Runs every feature's `onRunFinished` on a terminal record; one failing feature never stops the others. */
export async function runFinishedHooks(record: FlowStudioRunRecord, manager: FlowStudioRunManager, ctx: FlowFeatureContext): Promise<FlowStudioRunEvent[]> {
    const events: FlowStudioRunEvent[] = [];
    for (const feature of HOST_FEATURES) {
        if (!feature.onRunFinished) continue;
        try {
            events.push(...await feature.onRunFinished(record, { manager }, ctx));
        } catch {
            // A hook's own failure is not the run's.
        }
    }
    return events;
}

export type { FlowFeature, FlowFeatureContext, FlowRouteContext, FlowRouteHandler, FlowRunWaitingMode } from './types';
