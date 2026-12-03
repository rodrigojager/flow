import { registerMessages, t } from '../i18n';
import type { FlowStudioBlockHandler, FlowStudioEffectKind, FlowStudioMcpConfig } from '../types';
import { validateBlockConfig } from './common';
import { shortDigest } from './http';
import { writeStatePath } from './store';

registerMessages('blocks', {
    en: {
        'mcp.summary': 'Calls a tool of a connected MCP server',
        'mcp.serverId': 'The MCP node "{nodeId}" names server "{server}"; a server id uses letters, digits, ".", "_" and "-" only.',
        'mcp.argDynamicKey': 'The MCP node "{nodeId}" has an argument name with a placeholder ("{name}"); write argument names literally.'
    },
    'pt-BR': {
        'mcp.summary': 'Chama uma ferramenta de um servidor MCP conectado',
        'mcp.serverId': 'O nó MCP "{nodeId}" usa o servidor "{server}"; o id de um servidor usa apenas letras, dígitos, ".", "_" e "-".',
        'mcp.argDynamicKey': 'O nó MCP "{nodeId}" tem um nome de argumento com placeholder ("{name}"); escreva os nomes dos argumentos literalmente.'
    }
});

export const MCP_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['server', 'tool', 'permission', 'outputPath'],
    properties: {
        server: { type: 'string', minLength: 1 },
        tool: { type: 'string', minLength: 1 },
        args: { type: 'object', additionalProperties: { type: 'string' } },
        permission: { enum: ['read', 'write', 'network'] },
        outputPath: { type: 'string', minLength: 1 }
    }
};

/** Same id rule as the workspace servers in `.flow-studio/mcp.json`. */
export const MCP_SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The permission a call needs: the node's declared `permission` as a tool permission (`tool:read` and so on). */
export function mcpPermission(config: Pick<FlowStudioMcpConfig, 'permission'>): string {
    return `tool:${config.permission}`;
}

/** A simulated run without the MCP service writes this record, so flows can be tried without the server. */
export function simulatedMcpResult(server: string, tool: string, args: Record<string, unknown>): Record<string, unknown> {
    return { simulated: true, server, tool, args };
}

/**
 * MCP tool block (E7): calls one tool of a workspace MCP server through `FlowStudioMcpService`.
 * Argument values resolve their `{{state.path}}` placeholders; the call needs the declared permission
 * (`tool:read`, `tool:write` or `tool:network`) through the existing permission and approval rules and runs as an
 * effect of that kind, so a resumed run never repeats a completed call. The tool result lands in `outputPath`.
 * Simulation without a service writes `simulatedMcpResult(server, tool, args)`.
 */
export const mcpBlock: FlowStudioBlockHandler = {
    type: 'mcp',
    configKey: 'mcp',
    configSchema: MCP_CONFIG_SCHEMA,
    effect: 'custom',
    authoring: {
        summary: 'MCP tool: calls a tool of a workspace MCP server (.flow-studio/mcp.json, added from the connector catalog) with string arguments that may hold placeholders; permission read, write or network must be allowed as "tool:<permission>"; writes the tool result to outputPath.',
        example: { server: 'fetch', tool: 'fetch', args: { url: '{{input.url}}' }, permission: 'network', outputPath: 'mcp.result' }
    },
    validate(node, issue) {
        validateBlockConfig(mcpBlock, node, issue);
        const config = node.mcp;
        if (!config) return;
        if (typeof config.server === 'string' && config.server && !MCP_SERVER_ID.test(config.server)) {
            issue('error', 'mcp.server', t('blocks.mcp.serverId', { nodeId: node.id, server: config.server }), 'mcp.server');
        }
        for (const name of Object.keys(config.args || {})) {
            if (name.includes('{{')) issue('error', 'mcp.args', t('blocks.mcp.argDynamicKey', { nodeId: node.id, name }), `mcp.args.${name}`);
        }
    },
    async execute(node, context, runtime) {
        const config = node.mcp as FlowStudioMcpConfig;
        const service = runtime.services.mcp;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'mcp', service: 'mcp' }));
        const args: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(config.args || {})) args[name] = runtime.resolveTemplate(value, context);
        await runtime.authorize(mcpPermission(config));
        const kind: FlowStudioEffectKind = config.permission;
        const result = await runtime.withEffect(
            kind,
            `mcp:${runtime.runId}:${node.id}:${shortDigest({ server: config.server, tool: config.tool, args })}`,
            async () => service ? service.call(config.server, config.tool, args, runtime.signal) : simulatedMcpResult(config.server, config.tool, args)
        );
        return { context: writeStatePath(context, config.outputPath, result) };
    }
};
