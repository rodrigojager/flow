import { isRecord, type FlowStudioToolUse } from 'flow-studio-shared';
import { appendEndpoint, normalizeUsage, providerFetch, resultText, stringValue, toolInput, type FlowProviderCall } from './transport';

/**
 * OpenAI Responses: tools as functions; a turn's output items (reasoning, function calls, with their ids) are kept
 * in its state and sent back as they came, followed by one `function_call_output` per result.
 */
export const call: FlowProviderCall = async (target, request, signal) => {
    const input: unknown[] = [{ role: 'user', content: request.prompt }];
    for (const turn of request.turns || []) {
        const kept = Array.isArray(turn.state?.items) ? turn.state.items : undefined;
        if (kept) input.push(...kept);
        else input.push(...turn.uses.map(use => ({ type: 'function_call', call_id: use.id, name: use.name, arguments: JSON.stringify(use.input) })));
        for (const result of turn.results) input.push({ type: 'function_call_output', call_id: result.useId, output: resultText(result) });
    }
    const response = await providerFetch(appendEndpoint(target.baseURL, 'responses'), target.credential, {
        model: request.model,
        input: request.turns?.length || request.tools?.length ? input : request.prompt,
        ...(request.reasoning && request.reasoning !== 'none' ? { reasoning: { effort: request.reasoning } } : {}),
        ...(request.tools?.length ? {
            tools: request.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema }))
        } : {})
    }, signal);
    const output = Array.isArray(response.output) ? response.output.filter(isRecord) : [];
    const direct = stringValue(response.output_text);
    const text = direct || output.filter(item => item.type === undefined || item.type === 'message')
        .flatMap(item => Array.isArray(item.content) ? item.content : [])
        .map(item => isRecord(item) ? stringValue(item.text) : undefined).filter(Boolean).join('\n');
    const toolUses: FlowStudioToolUse[] = output.filter(item => item.type === 'function_call')
        .map((item, index) => ({ id: stringValue(item.call_id) || stringValue(item.id) || `call_${index}`, name: stringValue(item.name) || '', input: toolInput(item.arguments) }))
        .filter(use => use.name);
    if (!text && !toolUses.length) throw new Error('A API Responses retornou uma resposta sem conteúdo textual.');
    return { text, toolUses, usage: normalizeUsage(response.usage), ...(toolUses.length ? { state: { items: output } } : {}) };
};
