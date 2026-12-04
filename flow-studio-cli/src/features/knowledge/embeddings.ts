import { isRecord, t } from 'flow-studio-shared';
import { appendEndpoint, providerFetch, rawJsonFetch, type FlowProviderTarget } from '../../providers/transport';

/** Texts sent in one embeddings request. */
const BATCH_SIZE = 64;

/** Turns texts into vectors with one provider model. */
export type FlowEmbedder = (texts: string[], signal: AbortSignal) => Promise<Float32Array[]>;

/** Whether Flow can ask this protocol for embeddings: OpenAI-compatible `/embeddings` and Google `batchEmbedContents`. */
export function embeddingsSupported(target: FlowProviderTarget): boolean {
    return target.protocol !== 'anthropic';
}

function vectorOf(value: unknown, providerId: string): Float32Array {
    if (!Array.isArray(value) || !value.length || value.some(item => typeof item !== 'number')) {
        throw new Error(t('knowledge.embeddingsInvalid', { provider: providerId }));
    }
    return Float32Array.from(value as number[]);
}

/** OpenAI-compatible: POST `<base>/embeddings` `{ model, input }`, vectors in `data[].embedding` by `index`. */
async function openAiBatch(target: FlowProviderTarget, providerId: string, model: string, texts: string[], signal: AbortSignal): Promise<Float32Array[]> {
    const response = await providerFetch(appendEndpoint(target.baseURL, 'embeddings'), target.credential, { model, input: texts }, signal);
    const data = Array.isArray(response.data) ? response.data : [];
    if (data.length !== texts.length) throw new Error(t('knowledge.embeddingsInvalid', { provider: providerId }));
    const vectors: Float32Array[] = new Array(texts.length);
    data.forEach((item, position) => {
        const record = isRecord(item) ? item : {};
        const index = typeof record.index === 'number' ? record.index : position;
        vectors[index] = vectorOf(record.embedding, providerId);
    });
    if (vectors.some(vector => !vector)) throw new Error(t('knowledge.embeddingsInvalid', { provider: providerId }));
    return vectors;
}

/** Google: POST `<base>/models/<model>:batchEmbedContents`, vectors in `embeddings[].values` in request order. */
async function googleBatch(target: FlowProviderTarget, providerId: string, model: string, texts: string[], signal: AbortSignal): Promise<Float32Array[]> {
    const name = model.replace(/^models\//, '');
    const headers = {
        'Content-Type': 'application/json',
        ...(target.credential?.apiKey ? { 'x-goog-api-key': target.credential.apiKey } : {}),
        ...(target.credential?.headers || {})
    };
    const response = await rawJsonFetch(appendEndpoint(target.baseURL, `models/${encodeURIComponent(name)}:batchEmbedContents`), headers, {
        requests: texts.map(text => ({ model: `models/${name}`, content: { parts: [{ text }] } }))
    }, signal);
    const embeddings = Array.isArray(response.embeddings) ? response.embeddings : [];
    if (embeddings.length !== texts.length) throw new Error(t('knowledge.embeddingsInvalid', { provider: providerId }));
    return embeddings.map(item => vectorOf(isRecord(item) ? item.values : undefined, providerId));
}

/** An embedder for a provider target that has embeddings; `embeddingsSupported` must be checked first. */
export function createEmbedder(target: FlowProviderTarget, providerId: string, model: string): FlowEmbedder {
    const batch = target.protocol === 'google' ? googleBatch : openAiBatch;
    return async (texts, signal) => {
        const vectors: Float32Array[] = [];
        for (let start = 0; start < texts.length; start += BATCH_SIZE) {
            signal.throwIfAborted();
            vectors.push(...await batch(target, providerId, model, texts.slice(start, start + BATCH_SIZE), signal));
        }
        return vectors;
    };
}
