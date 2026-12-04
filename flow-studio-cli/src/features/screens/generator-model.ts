import type { Model, ModelResponse } from '@jgenui/generator';
import { jgenuiGenerator } from '../../jgenui';
import { runStandaloneProviderText } from '../../native-provider';
import type { FlowProviderUsage } from '../../providers/transport';
import { FlowStandaloneProviderService } from '../../standalone-provider';

/** The provider and model a generated screen is asked from: the step's own binding, or `--model` on the command line. */
export interface FlowGeneratorTarget {
    providerId: string;
    modelId: string;
    reasoningEffort?: string;
    maxOutputTokens?: number;
}

const replayModels = new Map<string, Model>();

/** How the answer must come back, added after jgenui's own instructions since Flow's providers take one message. */
const ANSWER_FORMAT = 'Answer with one JSON object and no text outside it: {"recipe": <the recipe as one JSON document in a string, or null>, "cannotAnswer": <null, or why the request cannot be answered>}.';

/** The first JSON object of a model's text, fences and prose around it ignored. */
function firstJsonObject(text: string): unknown {
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try {
        return JSON.parse(trimmed);
    } catch {
        const start = trimmed.indexOf('{');
        const end = trimmed.lastIndexOf('}');
        if (start < 0 || end <= start) throw new Error(`The model did not answer with JSON: ${text.slice(0, 200)}`);
        return JSON.parse(trimmed.slice(start, end + 1));
    }
}

/** The answer object as jgenui's `ModelResponse`: a recipe given as a JSON string is parsed; a refusal keeps its reason. */
export function generatorResponse(text: string): ModelResponse {
    const answer = firstJsonObject(text);
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return { recipe: answer };
    const record = answer as Record<string, unknown>;
    if (typeof record.cannotAnswer === 'string' && record.cannotAnswer.trim()) return { recipe: null, cannotAnswer: record.cannotAnswer };
    if (typeof record.recipe !== 'string') return { recipe: record.recipe ?? null };
    try {
        return { recipe: JSON.parse(record.recipe) };
    } catch {
        return { recipe: record.recipe };
    }
}

/**
 * A jgenui `Model` over Flow's own provider adapter: `complete` sends jgenui's system text and its delimited data blocks
 * (`renderData`) as one prompt through `runStandaloneProviderText` and parses `{ recipe, cannotAnswer }`. Each call
 * honours `call.signal` and reports its usage to `call.onUsage`. With `FLOW_TEST_HOOKS=1` and
 * `FLOW_GENERATOR_REPLAY_DIR`, the recorded answers of that folder are served instead.
 */
export function createGeneratorModel(
    target: FlowGeneratorTarget,
    call: { signal?: AbortSignal; onUsage?: (usage: FlowProviderUsage) => void } = {},
    service = new FlowStandaloneProviderService()
): Model {
    const generator = jgenuiGenerator();
    const replayDir = process.env.FLOW_TEST_HOOKS === '1' ? process.env.FLOW_GENERATOR_REPLAY_DIR : undefined;
    if (replayDir) {
        // One replay model per folder and process, so a server serves the folder's answers in order across requests.
        let replay = replayModels.get(replayDir);
        if (!replay) replayModels.set(replayDir, replay = generator.createReplayModel(replayDir));
        return replay;
    }
    return {
        async complete(request) {
            const prompt = `${request.system}\n\n${ANSWER_FORMAT}\n\n${generator.renderData(request.data)}`;
            const result = await runStandaloneProviderText(service, target.providerId, target.modelId, prompt, target.reasoningEffort, target.maxOutputTokens, call.signal);
            if (result.usage) call.onUsage?.(result.usage);
            return generatorResponse(result.text);
        }
    };
}
