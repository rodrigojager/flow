import { isRecord, type FlowStudioToolUse } from 'flow-studio-shared';
import { appendEndpoint, normalizeUsage, providerFetch, resultText, stringValue, toolInput, type FlowProviderCall } from './transport';

/** OpenAI-compatible Chat Completions: tools as functions, earlier turns as assistant `tool_calls` and `tool` messages. */
export const call: FlowProviderCall = async (target, request, signal) => {
    const messages: unknown[] = [{ role: 'user', content: request.prompt }];
    for (const turn of request.turns || []) {
        messages.push({
            role: 'assistant',
            content: turn.text ?? null,
            tool_calls: turn.uses.map(use => ({ id: use.id, type: 'function', function: { name: use.name, arguments: JSON.stringify(use.input) } }))
        });
        for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.useId, content: resultText(result) });
    }
    const response = await providerFetch(appendEndpoint(target.baseURL, 'chat/completions'), target.credential, {
        model: request.model,
        messages,
        stream: false,
        ...(request.reasoning && request.reasoning !== 'none' ? { reasoning_effort: request.reasoning } : {}),
        ...(request.tools?.length ? {
            tools: request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }))
        } : {})
    }, signal);
    const choice = Array.isArray(response.choices) && isRecord(response.choices[0]) ? response.choices[0] : undefined;
    const message = choice && isRecord(choice.message) ? choice.message : undefined;
    const text = message ? contentText(message.content) : '';
    const toolUses: FlowStudioToolUse[] = (message && Array.isArray(message.tool_calls) ? message.tool_calls : [])
        .filter(isRecord)
        .map((item, index) => {
            const fn = isRecord(item.function) ? item.function : {};
            return { id: stringValue(item.id) || `call_${index}`, name: stringValue(fn.name) || '', input: toolInput(fn.arguments) };
        })
        .filter(use => use.name);
    if (!text && !toolUses.length) throw new Error('O provider retornou uma resposta sem conteúdo textual.');
    return { text, toolUses, usage: normalizeUsage(response.usage) };
};

function contentText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (!Array.isArray(value)) return '';
    return value.map(item => isRecord(item) ? stringValue(item.text) : undefined).filter(Boolean).join('\n');
}
