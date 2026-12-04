import type { Recipe, RunResult } from '@jgenui/core';
import type { FlowStudioGraph, FlowStudioPanelShown } from 'flow-studio-shared';
import { ApiError, errorText } from '../../api/client';
import { api } from '../../app/session';
import type { PackInfo, PackResult, SelfTestReport } from './model';

/** One turn of the Pack assistant: the request, and the model of the Studio's AI authoring profile. */
export interface HomeScreenRequest {
    graph: string | FlowStudioGraph;
    message: string;
    recipe?: Recipe;
    model?: { providerId: string; modelId: string; reasoningEffort?: string };
}

/** `GET /api/app`: the packaged app's name, home screen, and the last completed run's rows and panels. */
export interface AppAnswer {
    ok: true;
    name: string;
    home?: Recipe;
    lastRun?: { id: string; finishedAt: string };
    run?: RunResult;
    panels: FlowStudioPanelShown[];
}

/** The message of a refusal of the pack routes (`{ ok: false, message }` or `{ ok: false, error }`). */
export function packErrorText(failure: unknown): string {
    if (failure instanceof ApiError && typeof failure.body?.message === 'string') return failure.body.message;
    return errorText(failure);
}

/** Routes of the `pack` feature of the CLI (`flow-studio-cli/src/features/pack/`). */
export const packApi = {
    /** Gradients, shapes and icon sizes of `flow pack`. */
    info: () => api().request<PackInfo & { ok: boolean }>('GET', '/api/pack'),
    /** `flow pack` with the wizard's options; `dryRun` answers the report, files, sanitized icon and command only. */
    pack: (body: Record<string, unknown>) => api().request<PackResult>('POST', '/api/pack', { body }),
    /** Opens the produced app's folder in the Explorer of the computer running `flow serve`. */
    reveal: (file: string) => api().request<{ ok: boolean; folder: string; opened: boolean }>('POST', '/api/pack/reveal', { body: { file } }),
    /** Runs the produced app's own `--self-test`. */
    selfTest: (file: string) => api().request<{ ok: boolean; report: SelfTestReport }>('POST', '/api/pack/self-test', { body: { file } }),
    /** The Pack assistant: builds the home screen from the message, or changes `recipe`. */
    homeScreen: (body: HomeScreenRequest) => api().request<{ ok: true; recipe: Recipe }>('POST', '/api/pack/home-screen', { body }),
    /** The app's home page data. */
    app: () => api().request<AppAnswer>('GET', '/api/app')
};
