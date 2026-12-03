import { t, triggerRunBudget, type FlowStudioGraph, type FlowStudioTrigger } from 'flow-studio-shared';
import type { FlowLaunchBuilder } from '../../launch';
import type { FlowStudioRunManager } from '../../run-manager';
import type { FlowStudioRunRecord, FlowStudioRunTrigger } from '../../run-store';
import { resolveFeatureRunInput } from '../index';
import { findPreset } from '../input/presets';
import type { FlowTriggerEvent } from './types';

/**
 * The one start path of a triggered run, used by the daemon, the Test button and `flow triggers test`: the preset
 * values, the features' input with no prompts, then `input.event` (the Entry schema never sees it); the trigger
 * budget within the graph budget; a simulated run when the trigger says so; the trigger and the event summary on the
 * record. A schedule's record keeps its own shape (`scheduledFor`, no summary).
 */
export async function startTriggeredRun(args: {
    manager: FlowStudioRunManager;
    launch: FlowLaunchBuilder;
    graph: FlowStudioGraph;
    trigger: FlowStudioTrigger;
    event: FlowTriggerEvent;
    test?: boolean;
    scheduledFor?: string;
}): Promise<FlowStudioRunRecord> {
    const { manager, launch, graph, trigger, event } = args;
    const budget = triggerRunBudget(graph.budget, trigger.budget);
    const runGraph: FlowStudioGraph = budget ? { ...graph, budget } : graph;
    let input: Record<string, unknown> = {};
    if (trigger.inputPreset) {
        const preset = await findPreset(launch.workspaceRoot, graph.id, trigger.inputPreset);
        if (!preset) throw new Error(t('schedule.presetMissing', { preset: trigger.inputPreset, graphId: graph.id }));
        input = preset.values;
    }
    input = await resolveFeatureRunInput(runGraph, input, { interactive: false }, launch.feature);
    input = { ...input, event: event.payload };
    const options = await launch.build(runGraph, { input });
    const record: FlowStudioRunTrigger = trigger.kind === 'schedule' && !args.test
        ? { kind: 'schedule', triggerId: trigger.id, ...(args.scheduledFor ? { scheduledFor: args.scheduledFor } : {}) }
        : {
            kind: trigger.kind,
            triggerId: trigger.id,
            ...(event.summary ? { summary: event.summary } : {}),
            ...(args.scheduledFor ? { scheduledFor: args.scheduledFor } : {}),
            ...(args.test ? { test: true } : {})
        };
    return manager.start({
        ...options,
        input,
        simulationMode: trigger.mode === 'simulate' || options.simulationMode,
        trigger: record
    });
}
