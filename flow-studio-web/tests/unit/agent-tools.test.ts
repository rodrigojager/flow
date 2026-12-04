import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { blockToolForms } from 'flow-studio-shared';
import { NODE_FIELDS } from '../../src/screens/editor/fields';
import type { AgentToolsAnswer } from '../../src/screens/editor/tools-api';
import { AgentToolsControl, agentToolListings, isMutatingEffect, setAgentToolConfig, toggleAgentTool } from '../../src/screens/editor/AgentToolsControl';

const catalog = (locale: string) => JSON.parse(readFileSync(new URL(`../../src/i18n/${locale}/tools.json`, import.meta.url), 'utf-8'));

function keys(value: Record<string, unknown>, prefix = ''): string[] {
    return Object.entries(value).flatMap(([key, item]) => item && typeof item === 'object' ? keys(item as Record<string, unknown>, `${prefix}${key}.`) : [`${prefix}${key}`]).sort();
}

describe('agent tools control', () => {
    it('is the agentTools field of the agent inspector, beside maxToolCalls', () => {
        const fields = NODE_FIELDS.agent.filter(spec => spec.kind !== 'section').map(spec => [spec.kind, 'path' in spec ? spec.path : '']);
        const index = fields.findIndex(([kind]) => kind === 'agentTools');
        expect(fields[index]).toEqual(['agentTools', 'agentTools']);
        expect(fields[index + 1]).toEqual(['number', 'maxToolCalls']);
    });

    it('lists and unlists tools, and keeps a fixed config', () => {
        const listed = toggleAgentTool([], 'http', true);
        expect(listed).toEqual([{ use: 'http' }]);
        const both = toggleAgentTool(listed ?? [], 'store', true) ?? [];
        expect(both.map(item => item.use)).toEqual(['http', 'store']);
        const configured = setAgentToolConfig(both, 'http', { method: 'GET' });
        expect(configured[0]).toEqual({ use: 'http', config: { method: 'GET' } });
        expect(setAgentToolConfig(configured, 'http', undefined)[0]).toEqual({ use: 'http' });
        expect(toggleAgentTool([{ use: 'http' }], 'http', false)).toBeUndefined();
        expect(agentToolListings([{ use: 'chart' }, 'bad', { other: 1 }])).toEqual([{ use: 'chart' }]);
        expect(isMutatingEffect('read')).toBe(false);
        expect(isMutatingEffect('network')).toBe(true);
    });

    it('has English and pt-BR strings for every key and every block with a tool form', () => {
        const en = catalog('en');
        expect(keys(catalog('pt-BR'))).toEqual(keys(en));
        for (const { handler } of blockToolForms()) expect(en.blocks[handler.type], handler.type).toBeTruthy();
    });

    it('shows the field while the tools load', () => {
        const markup = renderToStaticMarkup(createElement(AgentToolsControl, { value: [{ use: 'http' }], onChange: () => undefined, testId: 'field-agentTools', load: () => new Promise<AgentToolsAnswer>(() => undefined) }));
        expect(markup).toContain('data-testid="field-agentTools"');
        expect(markup).toContain('agent-tool-check-http');
    });
});
