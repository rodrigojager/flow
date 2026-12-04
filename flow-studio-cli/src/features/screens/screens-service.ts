import type { Problem, Recipe } from '@jgenui/core';
import {
    choiceVariantProblems,
    jgenuiCatalog,
    jgenuiCore,
    t,
    type A2uiSurface,
    type FlowStudioProviderBinding,
    type FlowStudioScreensService,
    type FlowStudioUsage
} from 'flow-studio-shared';
import { jgenuiGenerator } from '../../jgenui';
import { createGeneratorModel } from './generator-model';

/** `surface.components.2.variant` as the JSON pointer jgenui's problems use. */
const pointerOf = (dotted: string): string => `/${dotted.split('.').join('/')}`;

/**
 * Builds generated screens from a description with jgenui's generator on jgenui's base catalog, through Flow's own
 * provider adapter (`createGeneratorModel`). The generator's `validate` is `validateRecipe` plus, for a dialog, the
 * `variant` rule, so its repair adds a missing `variant` before the engine sees the screen.
 */
export class FlowScreensService implements FlowStudioScreensService {
    async generate(
        request: { kind: 'dialog' | 'dashboard'; description: string; binding?: FlowStudioProviderBinding; runId: string },
        signal: AbortSignal
    ): Promise<({ ok: true; recipe: Recipe } | { ok: false; message: string }) & { usage?: Partial<FlowStudioUsage> }> {
        const providerId = request.binding?.providerId;
        const modelId = request.binding?.modelId;
        if (!providerId || !modelId) return { ok: false, message: t('screens.modelMissing') };
        if (signal.aborted) return { ok: false, message: t('screens.cancelled') };
        const { baseCatalog } = jgenuiCatalog();
        const core = jgenuiCore();
        const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
        const model = createGeneratorModel(
            { providerId, modelId, ...(request.binding?.reasoningEffort ? { reasoningEffort: request.binding.reasoningEffort } : {}) },
            {
                signal,
                onUsage: call => {
                    usage.inputTokens += call.inputTokens || 0;
                    usage.outputTokens += call.outputTokens || 0;
                    usage.costUsd += call.costUsd || 0;
                }
            }
        );
        try {
            const outcome = await jgenuiGenerator().generateRecipe({
                prompt: request.description,
                kind: request.kind,
                catalog: baseCatalog,
                validate: async recipe => {
                    const problems: Problem[] = core.validateRecipe(recipe, { catalog: baseCatalog }).filter(problem => problem.stage !== 'text');
                    if (problems.length || request.kind !== 'dialog') return problems;
                    const surface = (recipe as { surface?: A2uiSurface }).surface || { components: [] };
                    return choiceVariantProblems(surface).map(problem => ({ stage: 'components' as const, path: pointerOf(problem.path), message: problem.message }));
                }
            }, model);
            if (signal.aborted) return { ok: false, message: t('screens.cancelled'), usage };
            return outcome.ok ? { ok: true, recipe: outcome.recipe, usage } : { ok: false, message: outcome.message, usage };
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : String(error), usage };
        }
    }
}
