import type { FlowStudioGraph } from 'flow-studio-shared';
import type { FlowStudioCliOptions } from './cli';
import { createBlockServices, createFeatureContext, runFinishedHooks } from './features/index';
import type { FlowFeatureContext } from './features/types';
import type { FlowStudioRunLaunchOptions } from './run-manager';

/** Builds the launch options of a run the same way for the server, `flow run` and the daemon. */
export interface FlowLaunchBuilder {
    readonly workspaceRoot: string;
    readonly graphPath: string;
    readonly feature: FlowFeatureContext;
    /** `body` is the run request: input, maxSteps, defaultProvider, memoryApprovals, gatePolicy. */
    build(graph: FlowStudioGraph, body?: Record<string, unknown>): Promise<FlowStudioRunLaunchOptions>;
}

export function createLaunchBuilder(args: { workspaceRoot: string; graphPath: string; options: FlowStudioCliOptions }): FlowLaunchBuilder {
    // Loaded lazily: cli.ts imports this module, and the adapters it assembles live in cli.ts.
    const cli = require('./cli') as typeof import('./cli');
    const core = cli.createCoreLaunchFactory(args.workspaceRoot, args.graphPath, args.options);
    const feature = createFeatureContext(args.workspaceRoot, args.options);
    return {
        workspaceRoot: args.workspaceRoot,
        graphPath: args.graphPath,
        feature,
        async build(graph, body) {
            return {
                ...await core(graph, body),
                services: createBlockServices(feature),
                onFinished: (record, manager) => runFinishedHooks(record, manager, feature)
            };
        }
    };
}
