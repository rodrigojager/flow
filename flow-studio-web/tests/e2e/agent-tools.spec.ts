/**
 * Agent tools (ADR-0017): listing an HTTP and a Data tool on an agent writes `agentTools` to the saved graph, and a
 * tool that needs a connection shows a JSON box for its fixed config.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type FlowServer } from './fixtures';

type Graph = { nodes: Array<Record<string, any>> };

function savedGraph(server: FlowServer): Graph {
    return JSON.parse(readFileSync(join(server.workspace, 'flow.graph.json'), 'utf-8'));
}

test('listing an HTTP and a Data tool on an agent writes agentTools to the saved graph', async ({ page, request, flowServer }) => {
    const headers = { 'x-flow-studio-token': flowServer.token };
    const template = await (await request.get(`${flowServer.baseUrl}/api/template?name=Agent%20tools`, { headers })).json();
    expect((await request.post(`${flowServer.baseUrl}/api/graph`, { headers, data: { graph: template } })).status()).toBe(200);

    await page.goto(flowServer.studioUrl('/editor'));
    await expect(page.getByTestId('screen-editor')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('node-planejador').click();
    const field = page.getByTestId('field-agentTools');
    await expect(field).toBeVisible();
    await expect(page.getByTestId('agent-tool-http')).toContainText('network');

    await page.getByTestId('agent-tool-check-http').check();
    await page.getByTestId('agent-tool-check-store').check();
    // Notify needs its channels fixed by the author: its JSON box appears once it is listed.
    await page.getByTestId('agent-tool-check-notify').check();
    await page.getByTestId('agent-tool-config-notify').fill('{"channels":["windows"]}');
    await page.getByTestId('field-maxToolCalls').fill('5');

    await page.getByTestId('save').click();
    await expect(page.getByTestId('editor-status')).toHaveAttribute('data-tone', 'green');
    const agent = savedGraph(flowServer).nodes.find(node => node.id === 'planejador')!;
    expect(agent.agentTools).toEqual([{ use: 'http' }, { use: 'store' }, { use: 'notify', config: { channels: ['windows'] } }]);
    expect(agent.maxToolCalls).toBe(5);

    await page.getByTestId('agent-tool-check-store').uncheck();
    await page.getByTestId('save').click();
    await expect.poll(() => savedGraph(flowServer).nodes.find(node => node.id === 'planejador')!.agentTools.map((item: { use: string }) => item.use)).toEqual(['http', 'notify']);
});
