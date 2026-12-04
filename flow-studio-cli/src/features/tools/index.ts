import { parseArgs } from 'node:util';
import {
    agentToolListingEffect,
    blockToolForms,
    FLOW_MCP_LIST_TIMEOUT_MS,
    MCP_SERVER_ID,
    mcpToolName,
    screenToolSpecs,
    t,
    type FlowStudioEffectKind
} from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { FlowStdioMcpService, readMcpConfig } from '../mcp/mcp-service';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';

/** One tool an agent may list, as the Studio and `flow tools list` show it. */
export interface FlowAgentToolListing {
    use: string;
    name: string;
    description: string;
    source: 'block' | 'mcp' | 'screen';
    effect: FlowStudioEffectKind;
    requiredConfig?: string[];
}

export interface FlowAgentToolsAnswer {
    ok: true;
    tools: FlowAgentToolListing[];
    servers: Array<{ id: string; error?: string }>;
}

/** The block and screen tools, which need no server. */
function builtInTools(): FlowAgentToolListing[] {
    const blocks = blockToolForms().map(({ handler, form }) => ({
        use: handler.type, name: form.name, description: form.description, source: 'block' as const,
        effect: agentToolListingEffect({ use: handler.type }),
        ...(form.requiredConfig?.length ? { requiredConfig: [...form.requiredConfig] } : {})
    }));
    const screens = screenToolSpecs().map(spec => ({ use: spec.name, name: spec.name, description: spec.description, source: 'screen' as const, effect: 'none' as const }));
    return [...blocks, ...screens];
}

/**
 * The tools an agent may list: the blocks', the screen tools and, for each server of `expand`, its MCP tools
 * (10 s per server; a server that fails reports its error). `servers` names every workspace server.
 */
export async function listAgentTools(ctx: FlowFeatureContext, expand: 'all' | string[]): Promise<FlowAgentToolsAnswer> {
    const { servers } = await readMcpConfig(ctx.workspaceRoot);
    const ids = Object.keys(servers);
    const wanted = expand === 'all' ? ids : expand;
    const tools: FlowAgentToolListing[] = expand === 'all' || !expand.length ? builtInTools() : [];
    const reported: Array<{ id: string; error?: string }> = ids.filter(id => !wanted.includes(id)).map(id => ({ id }));
    if (!wanted.length) return { ok: true, tools, servers: reported };
    const service = new FlowStdioMcpService({ workspaceRoot: ctx.workspaceRoot, secrets: ctx.secrets });
    try {
        for (const id of wanted) {
            if (!ids.includes(id)) {
                reported.push({ id, error: t('mcp.serverUnknown', { server: id, file: '.flow-studio/mcp.json' }) });
                continue;
            }
            try {
                const listed = await service.listTools(id, AbortSignal.timeout(FLOW_MCP_LIST_TIMEOUT_MS));
                for (const tool of listed) {
                    tools.push({
                        use: `mcp:${id}/${tool.name}`, name: mcpToolName(id, tool.name),
                        description: tool.description || t('engine.tool.mcpDescription', { server: id, tool: tool.name }),
                        source: 'mcp', effect: 'read'
                    });
                }
                reported.push({ id });
            } catch (error) {
                reported.push({ id, error: error instanceof Error ? error.message : String(error) });
            }
        }
    } finally {
        await service.endRun();
    }
    return { ok: true, tools, servers: reported.sort((left, right) => left.id.localeCompare(right.id)) };
}

/** `GET /api/agent-tools[?server=<id>]`: without `server`, the built-in tools and the server ids; with it, that server's tools. */
const agentToolsRoute: FlowRouteHandler = async ({ method, pathname, parsed, feature, sendJson }) => {
    if (pathname !== '/api/agent-tools' || method !== 'GET') return false;
    const server = parsed.searchParams.get('server');
    if (server !== null && !MCP_SERVER_ID.test(server)) {
        sendJson(400, { ok: false, error: t('mcp.serverIdInvalid', { server }) });
        return true;
    }
    try {
        sendJson(200, await listAgentTools(feature, server === null ? [] : [server]));
    } catch (error) {
        sendJson(500, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
};

/** `flow tools list [--server <id>] [--json]`: every tool an agent may list, MCP servers included. */
const toolsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const commandIndex = process.argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'tools');
    const { values, positionals } = parseArgs({
        args: commandIndex >= 0 ? process.argv.slice(commandIndex + 1) : remaining,
        options: { server: { type: 'string', multiple: true }, json: { type: 'boolean' }, workspace: { type: 'string' } },
        strict: false,
        allowPositionals: true
    });
    const json = values.json === true || ctx.options.json === true;
    if (positionals[0] !== 'list') {
        if (json) printJson({ ok: false, error: t('tools.usage') });
        else print(t('tools.usage'));
        process.exitCode = 1;
        return;
    }
    const servers = Array.isArray(values.server) ? values.server.filter((item): item is string => typeof item === 'string') : [];
    const answer = await listAgentTools(ctx, servers.length ? servers : 'all');
    const failed = answer.servers.some(server => server.error);
    if (json) printJson(answer);
    else {
        for (const tool of answer.tools) print(`${tool.name.padEnd(32)} ${tool.use.padEnd(32)} ${tool.effect.padEnd(8)} ${tool.description}`);
        for (const server of answer.servers.filter(item => item.error)) print(t('tools.serverFailed', { server: server.id, error: server.error }));
    }
    if (failed) process.exitCode = 1;
};

/** Agent tools (ADR-0017): what an agent step on Flow's providers may call natively. */
export const toolsFeature: FlowFeature = {
    id: 'tools',
    messages: {
        en: {
            usage: '  flow tools list [--server <id>] [--json] [--workspace <folder>]',
            serverFailed: 'The MCP server "{server}" did not list its tools: {error}'
        },
        'pt-BR': {
            usage: '  flow tools list [--server <id>] [--json] [--workspace <pasta>]',
            serverFailed: 'O servidor MCP "{server}" não listou suas ferramentas: {error}'
        }
    },
    commands: { tools: toolsCommand },
    routes: [agentToolsRoute]
};
