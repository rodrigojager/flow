import { isRecord, type FlowStudioToolUse } from 'flow-studio-shared';
import { appendEndpoint, normalizeUsage, rawJsonFetch, stringValue, toolInput, type FlowProviderCall } from './transport';

/**
 * Anthropic Messages: tools with `input_schema`; an earlier turn goes back as the assistant's content blocks as they
 * came (kept in its state, thinking blocks included), followed by a user message of `tool_result` blocks.
 */
export const call: FlowProviderCall = async (target, request, signal) => {
    const messages: unknown[] = [{ role: 'user', content: request.prompt }];
    for (const turn of request.turns || []) {
        const kept = Array.isArray(turn.state?.content) ? turn.state.content : undefined;
        messages.push({
            role: 'assistant',
            content: kept || [
                ...(turn.text ? [{ type: 'text', text: turn.text }] : []),
                ...turn.uses.map(use => ({ type: 'tool_use', id: use.id, name: use.name, input: use.input }))
            ]
        });
        messages.push({
            role: 'user',
            content: turn.results.map(result => ({ type: 'tool_result', tool_use_id: result.useId, content: result.content, ...(result.isError ? { is_error: true } : {}) }))
        });
    }
    const headers = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(target.credential?.apiKey ? { 'x-api-key': target.credential.apiKey } : {}),
        ...(target.credential?.headers || {})
    };
    const response = await rawJsonFetch(appendEndpoint(target.baseURL, 'messages'), headers, {
        model: request.model,
        max_tokens: Math.max(1, Math.min(request.maxOutput || 8192, 65_536)),
        messages,
        ...(request.tools?.length ? { tools: request.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })) } : {})
    }, signal);
    const content = Array.isArray(response.content) ? response.content.filter(isRecord) : [];
    const text = content.filter(item => item.type === undefined || item.type === 'text').map(item => stringValue(item.text)).filter(Boolean).join('\n');
    const toolUses: FlowStudioToolUse[] = content.filter(item => item.type === 'tool_use')
        .map((item, index) => ({ id: stringValue(item.id) || `toolu_${index}`, name: stringValue(item.name) || '', input: toolInput(item.input) }))
        .filter(use => use.name);
    if (!text && !toolUses.length) throw new Error('A API Anthropic retornou uma resposta sem conteúdo textual.');
    return { text, toolUses, usage: normalizeUsage(response.usage), ...(toolUses.length ? { state: { content } } : {}) };
};
