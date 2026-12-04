import { createHash } from 'node:crypto';
import { BLOCK_HANDLERS, blockHandlerFor } from './blocks/index';
import { MCP_SERVER_ID } from './blocks/mcp';
import { isRecord } from './guards';
import { t } from './i18n';
import { screenToolSpecs } from './screens';
import {
    FLOW_SCREEN_TOOLS,
    type FlowStudioAgentTool,
    type FlowStudioBlockHandler,
    type FlowStudioBlockIssueWriter,
    type FlowStudioBlockServices,
    type FlowStudioBlockToolForm,
    type FlowStudioEffectKind,
    type FlowStudioGraph,
    type FlowStudioNode,
    type FlowStudioToolBinding,
    type FlowStudioToolSpec
} from './types';

/** A tool result longer than this many characters is cut, with a note saying so. */
export const FLOW_TOOL_RESULT_MAX_CHARS = 20_000;
/** Highest `maxToolCalls` an agent may declare. */
export const FLOW_AGENT_MAX_TOOL_CALLS_LIMIT = 100;
/** Time given to one MCP server to list its tools. */
export const FLOW_MCP_LIST_TIMEOUT_MS = 10_000;

/** One tool an agent step offers the model, and what runs it (ADR-0017). */
export interface FlowAgentToolEntry {
    spec: FlowStudioToolSpec;
    source: 'block' | 'mcp' | 'command' | 'screen';
    /** The listing's `use` (`http`, `mcp:<server>/<tool>`, `ask_person`), or `command:<id>` for a command binding. */
    use: string;
    /** The effect a call may have, as far as the listing fixes it; a call is checked again with its own config. */
    effect: FlowStudioEffectKind;
    listing?: FlowStudioAgentTool;
    /** Block tools: the handler that runs the call. */
    handler?: FlowStudioBlockHandler;
    /** MCP tools: the server and its own tool name. */
    mcp?: { server: string; tool: string };
    /** Command tools: the binding of `node.tools`. */
    binding?: FlowStudioToolBinding;
}

/** Every block handler that can run as a tool, with its form. */
export function blockToolForms(): Array<{ handler: FlowStudioBlockHandler; form: FlowStudioBlockToolForm }> {
    return BLOCK_HANDLERS.filter(handler => handler.tool).map(handler => ({ handler, form: handler.tool as FlowStudioBlockToolForm }));
}

/** `mcp_<server>_<tool>`: lowercase, other characters `_`, at most 64 characters (a 6-character hash ends a cut name). */
export function mcpToolName(server: string, tool: string): string {
    return safeToolName(`mcp_${server}_${tool}`);
}

/** The native name of the command binding `id`. */
export function commandToolName(id: string): string {
    return safeToolName(`command_${id}`);
}

function safeToolName(raw: string): string {
    const name = raw.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (name.length <= 64) return name;
    const hash = createHash('sha256').update(raw).digest('hex').slice(0, 6);
    return `${name.slice(0, 57)}_${hash}`;
}

/** `mcp:<server>` (every tool of the server) or `mcp:<server>/<tool>`. */
export function parseMcpUse(use: string): { server: string; tool?: string } | undefined {
    if (!use.startsWith('mcp:')) return undefined;
    const rest = use.slice(4);
    const slash = rest.indexOf('/');
    const server = slash >= 0 ? rest.slice(0, slash) : rest;
    const tool = slash >= 0 ? rest.slice(slash + 1) : undefined;
    if (!MCP_SERVER_ID.test(server) || tool === '') return undefined;
    return { server, ...(tool ? { tool } : {}) };
}

/** The permission an MCP listing declares in its config (`read`, `write` or `network`; default `read`). */
export function mcpListingPermission(listing: FlowStudioAgentTool): 'read' | 'write' | 'network' {
    const value = listing.config?.permission;
    return value === 'write' || value === 'network' ? value : 'read';
}

/** The synthetic node a block tool call runs on: the agent's id, label and permissions with the call's config. */
export function toolBlockNode(agent: FlowStudioNode, handler: FlowStudioBlockHandler, config: Record<string, unknown>): FlowStudioNode {
    return {
        id: agent.id, type: handler.type, label: agent.label, permissions: agent.permissions,
        [handler.configKey]: config
    } as FlowStudioNode;
}

/** The block config of an MCP tool call. */
export function mcpToolConfig(listing: FlowStudioAgentTool, server: string, tool: string): Record<string, unknown> {
    return { server, tool, args: {}, argsFrom: 'toolInput', permission: mcpListingPermission(listing), outputPath: 'toolResult' };
}

/** The effect of a listed tool as far as its fixed config tells; input the model chooses counts as the worst case. */
export function agentToolListingEffect(listing: FlowStudioAgentTool): FlowStudioEffectKind {
    const mcp = parseMcpUse(listing.use);
    if (mcp) return mcpListingPermission(listing);
    if ((FLOW_SCREEN_TOOLS as readonly string[]).includes(listing.use)) return 'none';
    const handler = blockHandlerFor(listing.use);
    if (!handler?.tool) return 'custom';
    const config = handler.tool.toConfig({}, listing.config || {});
    return handler.effectOf?.(toolBlockNode({ id: 'listing', type: 'agent', label: 'listing' } as FlowStudioNode, handler, config)) ?? handler.effect;
}

/** The input schema without the properties the listing fixes: the author's config wins, so the model does not choose them. */
function withoutFixed(schema: Record<string, unknown>, fixed: Record<string, unknown>): Record<string, unknown> {
    const keys = Object.keys(fixed);
    if (!keys.length || !isRecord(schema.properties)) return schema;
    const properties = Object.fromEntries(Object.entries(schema.properties).filter(([key]) => !keys.includes(key)));
    const required = Array.isArray(schema.required) ? schema.required.filter(key => !keys.includes(String(key))) : undefined;
    return { ...schema, properties, ...(required ? { required } : {}) };
}

function objectSchema(value: unknown): Record<string, unknown> {
    if (isRecord(value) && (value.type === 'object' || value.type === undefined)) return { ...value, type: 'object' };
    return { type: 'object' };
}

/**
 * The tools an agent step offers: the forms of its listed blocks, the tools of its listed MCP servers (through
 * `services.mcp.listTools`, 10 s per server), one `command_<id>` per command binding of `node.tools`, and the listed
 * screen tools. A server that cannot list its tools offers none; the first tool of a name wins.
 */
export async function agentToolEntries(node: FlowStudioNode, services: FlowStudioBlockServices, signal?: AbortSignal): Promise<FlowAgentToolEntry[]> {
    const entries: FlowAgentToolEntry[] = [];
    const listedServers = new Map<string, Promise<Array<{ name: string; description?: string; inputSchema?: unknown }> | undefined>>();
    const serverTools = (server: string) => {
        const known = listedServers.get(server);
        if (known) return known;
        const mcpService = services.mcp;
        const pending = mcpService?.listTools
            ? mcpService.listTools(server, combineSignals(signal, AbortSignal.timeout(FLOW_MCP_LIST_TIMEOUT_MS))).catch(() => undefined)
            : Promise.resolve(undefined);
        listedServers.set(server, pending);
        return pending;
    };
    for (const listing of node.agentTools || []) {
        const fixed = listing.config || {};
        const mcp = parseMcpUse(listing.use);
        if (mcp) {
            const listed = await serverTools(mcp.server);
            const tools = listed
                ? listed.filter(tool => !mcp.tool || tool.name === mcp.tool)
                : mcp.tool ? [{ name: mcp.tool, description: undefined, inputSchema: undefined }] : [];
            for (const tool of tools) {
                entries.push({
                    spec: {
                        name: mcpToolName(mcp.server, tool.name),
                        description: tool.description || t('engine.tool.mcpDescription', { server: mcp.server, tool: tool.name }),
                        inputSchema: objectSchema(tool.inputSchema)
                    },
                    source: 'mcp', use: `mcp:${mcp.server}/${tool.name}`, effect: mcpListingPermission(listing), listing,
                    mcp: { server: mcp.server, tool: tool.name }
                });
            }
            continue;
        }
        if ((FLOW_SCREEN_TOOLS as readonly string[]).includes(listing.use)) {
            const spec = screenToolSpecs().find(item => item.name === listing.use);
            if (spec) entries.push({ spec, source: 'screen', use: listing.use, effect: 'none', listing });
            continue;
        }
        const handler = blockHandlerFor(listing.use);
        if (!handler?.tool) continue;
        entries.push({
            spec: { name: handler.tool.name, description: handler.tool.description, inputSchema: withoutFixed(handler.tool.inputSchema, fixed) },
            source: 'block', use: listing.use, effect: agentToolListingEffect(listing), listing, handler
        });
    }
    for (const binding of node.tools || []) {
        entries.push({
            spec: {
                name: commandToolName(binding.id),
                description: t('engine.tool.commandDescription', { name: binding.name, command: binding.command }),
                inputSchema: { type: 'object', additionalProperties: false, properties: { args: { type: 'array', items: { type: 'string' } } } }
            },
            source: 'command', use: `command:${binding.id}`, effect: binding.effect || 'command', binding
        });
    }
    const seen = new Set<string>();
    return entries.filter(entry => !seen.has(entry.spec.name) && Boolean(seen.add(entry.spec.name)));
}

/** Static checks of `agentTools` and `maxToolCalls`; the engine's validation calls it for agent and report nodes. */
export function validateAgentTools(node: FlowStudioNode, graph: FlowStudioGraph, issue: FlowStudioBlockIssueWriter): void {
    const max = node.maxToolCalls;
    if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > FLOW_AGENT_MAX_TOOL_CALLS_LIMIT)) {
        issue('error', 'agentTools.maxToolCalls', t('engine.validation.maxToolCallsRange', { nodeId: node.id, max: FLOW_AGENT_MAX_TOOL_CALLS_LIMIT }), 'maxToolCalls');
    }
    const listings = node.agentTools || [];
    if (!listings.length) return;
    listings.forEach((listing, index) => {
        const path = `agentTools/${index}`;
        const use = typeof listing?.use === 'string' ? listing.use : '';
        const handler = blockHandlerFor(use);
        const known = Boolean(handler?.tool) || Boolean(parseMcpUse(use)) || (FLOW_SCREEN_TOOLS as readonly string[]).includes(use);
        if (!known) {
            issue('error', 'agentTools.unknown', t('engine.validation.agentToolUnknown', { nodeId: node.id, use }), `${path}/use`);
            return;
        }
        if (listing.config !== undefined && !isRecord(listing.config)) {
            issue('error', 'agentTools.config', t('engine.validation.agentToolConfig', { nodeId: node.id, use }), `${path}/config`);
            return;
        }
        for (const key of handler?.tool?.requiredConfig || []) {
            if (listing.config?.[key] === undefined) {
                issue('error', 'agentTools.requiredConfig', t('engine.validation.agentToolRequiredConfig', { nodeId: node.id, use, key }), `${path}/config/${key}`);
            }
        }
        const permission = listing.config?.permission;
        if (parseMcpUse(use) && permission !== undefined && !['read', 'write', 'network'].includes(String(permission))) {
            issue('error', 'agentTools.config', t('engine.validation.agentToolConfig', { nodeId: node.id, use }), `${path}/config/permission`);
        }
    });
    if (bindingRunsOnHarness(node, graph)) {
        issue('warning', 'agentTools.ignored', t('engine.validation.agentToolsIgnored', { nodeId: node.id }), 'agentTools');
    }
}

/** Whether the node's own runner is Codex or OpenCode, whose harness keeps its own tools. */
function bindingRunsOnHarness(node: FlowStudioNode, graph: FlowStudioGraph): boolean {
    const binding = node.runner || node.provider;
    if (!binding) return false;
    const profile = (graph.modelProfiles || []).find(item => item.id === binding.profileId || item.id === binding.modelId);
    const runnerId = binding.runnerId || profile?.runnerId;
    const kind = (runnerId && (graph.runners || []).find(runner => runner.id === runnerId)?.kind) || runnerId || binding.providerId || profile?.providerId;
    return kind === 'codex' || kind === 'opencode';
}

/** A tool result for the model: text as it is, anything else as JSON, cut at FLOW_TOOL_RESULT_MAX_CHARS with a note. */
export function toolResultContent(value: unknown): string {
    const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value);
    if (text.length <= FLOW_TOOL_RESULT_MAX_CHARS) return text;
    return `${text.slice(0, FLOW_TOOL_RESULT_MAX_CHARS)}\n${t('engine.tool.resultCut', { shown: FLOW_TOOL_RESULT_MAX_CHARS, total: text.length })}`;
}

function combineSignals(...values: Array<AbortSignal | undefined>): AbortSignal {
    const signals = values.filter((value): value is AbortSignal => value !== undefined);
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
}
