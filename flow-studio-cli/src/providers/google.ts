import { isRecord, type FlowStudioToolUse } from 'flow-studio-shared';
import { appendEndpoint, normalizeUsage, rawJsonFetch, resultText, stringValue, toolInput, type FlowProviderCall } from './transport';

/** JSON Schema keywords the generateContent function declarations accept; the others are dropped. */
const SCHEMA_KEYS = new Set(['type', 'description', 'enum', 'properties', 'required', 'items', 'format', 'nullable', 'anyOf',
    'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'title']);

/**
 * Google generateContent: tools as function declarations. The protocol may give calls no id, so ids are generated
 * per turn; the model's parts (with their thought signatures) are kept in the turn's state and sent back as they came.
 */
export const call: FlowProviderCall = async (target, request, signal) => {
    const contents: unknown[] = [{ role: 'user', parts: [{ text: request.prompt }] }];
    for (const turn of request.turns || []) {
        const kept = Array.isArray(turn.state?.parts) ? turn.state.parts : undefined;
        contents.push({
            role: 'model',
            parts: kept || [
                ...(turn.text ? [{ text: turn.text }] : []),
                ...turn.uses.map(use => ({ functionCall: { name: use.name, args: use.input } }))
            ]
        });
        const names = new Map(turn.uses.map(use => [use.id, use.name]));
        contents.push({
            role: 'user',
            parts: turn.results.map(result => ({
                functionResponse: { name: names.get(result.useId) || result.useId, response: result.isError ? { error: resultText(result) } : { content: result.content } }
            }))
        });
    }
    const model = request.model.replace(/^models\//, '');
    const headers = {
        'Content-Type': 'application/json',
        ...(target.credential?.apiKey ? { 'x-goog-api-key': target.credential.apiKey } : {}),
        ...(target.credential?.headers || {})
    };
    const response = await rawJsonFetch(appendEndpoint(target.baseURL, `models/${encodeURIComponent(model)}:generateContent`), headers, {
        contents,
        ...(request.tools?.length ? {
            tools: [{ functionDeclarations: request.tools.map(tool => ({ name: tool.name, description: tool.description, ...declarationParameters(tool.inputSchema) })) }]
        } : {})
    }, signal);
    const candidates = Array.isArray(response.candidates) ? response.candidates : [];
    const first = isRecord(candidates[0]) && isRecord(candidates[0].content) ? candidates[0].content : undefined;
    const parts = candidates.flatMap(candidate => isRecord(candidate) && isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : []).filter(isRecord);
    const text = parts.filter(part => part.thought !== true).map(part => stringValue(part.text)).filter(Boolean).join('\n');
    const turnIndex = request.turns?.length || 0;
    const toolUses: FlowStudioToolUse[] = parts.filter(part => isRecord(part.functionCall))
        .map((part, index) => {
            const fn = part.functionCall as Record<string, unknown>;
            return { id: stringValue(fn.id) || `call_${turnIndex}_${index}`, name: stringValue(fn.name) || '', input: toolInput(fn.args) };
        })
        .filter(use => use.name);
    if (!text && !toolUses.length) throw new Error('A API Google retornou uma resposta sem conteúdo textual.');
    const keptParts = first && Array.isArray(first.parts) ? first.parts : parts;
    return { text, toolUses, usage: normalizeUsage(response.usageMetadata), ...(toolUses.length ? { state: { parts: keptParts } } : {}) };
};

function declarationParameters(schema: Record<string, unknown>): { parameters?: Record<string, unknown> } {
    const cleaned = cleanSchema(schema);
    return isRecord(cleaned.properties) && Object.keys(cleaned.properties).length ? { parameters: cleaned } : {};
}

function cleanSchema(value: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        if (!SCHEMA_KEYS.has(key)) continue;
        if (key === 'properties' && isRecord(item)) {
            result.properties = Object.fromEntries(Object.entries(item).filter(([, child]) => isRecord(child)).map(([name, child]) => [name, cleanSchema(child as Record<string, unknown>)]));
        } else if (key === 'items' && isRecord(item)) result.items = cleanSchema(item);
        else if (key === 'anyOf' && Array.isArray(item)) result.anyOf = item.filter(isRecord).map(cleanSchema);
        else result[key] = item;
    }
    return result;
}
