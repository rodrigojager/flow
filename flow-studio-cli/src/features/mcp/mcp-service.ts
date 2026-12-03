import fs from 'node:fs/promises';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type * as McpStdio from '@modelcontextprotocol/sdk/client/stdio.js';
import { t, type FlowStudioMcpService } from 'flow-studio-shared';
import type { FlowFeatureSecrets } from '../types';

/** An env value is literal text or a reference to a Flow secret, resolved when the server starts. */
export type FlowMcpEnvValue = string | { secret: string };

export interface FlowMcpServerConfig {
    command: string;
    args?: string[];
    env?: Record<string, FlowMcpEnvValue>;
}

/** `.flow-studio/mcp.json` of a workspace. */
export interface FlowMcpWorkspaceConfig {
    servers: Record<string, FlowMcpServerConfig>;
}

export interface FlowMcpToolInfo {
    name: string;
    description?: string;
    inputSchema?: unknown;
}

export const MCP_CONFIG_FILE = path.join('.flow-studio', 'mcp.json');

const CLIENT_INFO = { name: 'flow', version: '1' };

export function mcpConfigPath(workspaceRoot: string): string {
    return path.join(workspaceRoot, MCP_CONFIG_FILE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Reads the workspace servers; a missing file is an empty list, a malformed one fails with its path. */
export async function readMcpConfig(workspaceRoot: string): Promise<FlowMcpWorkspaceConfig> {
    const file = mcpConfigPath(workspaceRoot);
    let text: string;
    try {
        text = await fs.readFile(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: {} };
        throw error;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new Error(t('mcp.configInvalid', { file, detail: error instanceof Error ? error.message : String(error) }));
    }
    if (!isRecord(parsed) || (parsed.servers !== undefined && !isRecord(parsed.servers))) {
        throw new Error(t('mcp.configInvalid', { file, detail: 'servers' }));
    }
    return { ...parsed, servers: (parsed.servers || {}) as Record<string, FlowMcpServerConfig> };
}

export async function writeMcpConfig(workspaceRoot: string, config: FlowMcpWorkspaceConfig): Promise<void> {
    const file = mcpConfigPath(workspaceRoot);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, file);
}

/** The command line shown to the user before a server is added, exactly as it will be started. */
export function mcpCommandLine(server: Pick<FlowMcpServerConfig, 'command' | 'args'>): string {
    return [server.command, ...(server.args || [])].map(part => /[\s"]/.test(part) ? JSON.stringify(part) : part).join(' ');
}

/** Env names and how each is given; values of secrets are never returned. */
export function describeMcpEnv(env: FlowMcpServerConfig['env']): Array<{ name: string; secret?: string }> {
    return Object.entries(env || {}).map(([name, value]) => typeof value === 'string' ? { name } : { name, secret: value.secret });
}

async function resolveEnv(server: string, env: FlowMcpServerConfig['env'], secrets: FlowFeatureSecrets): Promise<Record<string, string>> {
    const resolved: Record<string, string> = {};
    for (const [name, value] of Object.entries(env || {})) {
        if (typeof value === 'string') {
            resolved[name] = value;
            continue;
        }
        const secret = isRecord(value) && typeof value.secret === 'string' ? await secrets.get(value.secret) : undefined;
        if (!secret) throw new Error(t('mcp.secretMissing', { server, name: isRecord(value) ? String(value.secret) : name }));
        resolved[name] = secret;
    }
    return resolved;
}

/**
 * What a block writes to state from a tool result: `structuredContent` when the tool gives it, else the text of a
 * single text item (parsed when it is JSON), else the content list. A result flagged `isError` fails the call.
 */
export function mcpToolOutput(server: string, tool: string, result: Record<string, unknown>): unknown {
    const content = Array.isArray(result.content) ? result.content as Array<Record<string, unknown>> : [];
    const texts = content.filter(item => item.type === 'text').map(item => String(item.text ?? ''));
    if (result.isError) throw new Error(t('mcp.toolFailed', { server, tool, detail: texts.join('\n') || 'error' }));
    if (result.structuredContent !== undefined) return result.structuredContent;
    if ('toolResult' in result) return result.toolResult;
    if (content.length === 1 && texts.length === 1) {
        try {
            return JSON.parse(texts[0]);
        } catch {
            return texts[0];
        }
    }
    return content;
}

export interface FlowStdioMcpServiceOptions {
    workspaceRoot: string;
    secrets: FlowFeatureSecrets;
}

/**
 * The MCP service of one run: one stdio client per server, started on the first call and kept for the rest of the
 * run; `endRun()` closes them (the run manager calls it when the run leaves the running state). Servers come from
 * the workspace's `.flow-studio/mcp.json`; secret env values are read from the vault at start and given only to the
 * server process.
 */
export class FlowStdioMcpService implements FlowStudioMcpService {
    private readonly clients = new Map<string, Promise<Client>>();

    constructor(private readonly options: FlowStdioMcpServiceOptions) {}

    async call(server: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
        const client = await this.client(server);
        const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal });
        return mcpToolOutput(server, tool, result as Record<string, unknown>);
    }

    async listTools(server: string, signal?: AbortSignal): Promise<FlowMcpToolInfo[]> {
        const client = await this.client(server);
        const tools: FlowMcpToolInfo[] = [];
        let cursor: string | undefined;
        do {
            const page = await client.listTools(cursor ? { cursor } : undefined, signal ? { signal } : undefined);
            for (const item of page.tools) tools.push({ name: item.name, ...(item.description ? { description: item.description } : {}), inputSchema: item.inputSchema });
            cursor = page.nextCursor;
        } while (cursor);
        return tools;
    }

    /** Closes every client of the run; later calls start new ones. */
    async endRun(): Promise<void> {
        const pending = [...this.clients.values()];
        this.clients.clear();
        await Promise.all(pending.map(async client => (await client.catch(() => undefined))?.close().catch(() => undefined)));
    }

    /** Number of servers with a started (or starting) client. */
    get openClients(): number {
        return this.clients.size;
    }

    private client(server: string): Promise<Client> {
        let client = this.clients.get(server);
        if (!client) {
            client = this.connect(server);
            this.clients.set(server, client);
            client.catch(() => {
                if (this.clients.get(server) === client) this.clients.delete(server);
            });
        }
        return client;
    }

    private async connect(server: string): Promise<Client> {
        const config = (await readMcpConfig(this.options.workspaceRoot)).servers[server];
        if (!config || typeof config.command !== 'string' || !config.command) {
            throw new Error(t('mcp.serverUnknown', { server, file: MCP_CONFIG_FILE }));
        }
        const env = await resolveEnv(server, config.env, this.options.secrets);
        // The SDK is loaded on the first connection, so that starting the CLI does not load it.
        const { getDefaultEnvironment, StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js') as typeof McpStdio;
        const { Client } = require('@modelcontextprotocol/sdk/client/index.js') as typeof import('@modelcontextprotocol/sdk/client/index.js');
        const transport = new StdioClientTransport({
            command: config.command,
            args: config.args || [],
            env: { ...getDefaultEnvironment(), ...env },
            cwd: this.options.workspaceRoot,
            stderr: 'ignore'
        });
        const client = new Client(CLIENT_INFO);
        try {
            await client.connect(transport);
        } catch (error) {
            await client.close().catch(() => undefined);
            throw new Error(t('mcp.startFailed', { server, command: mcpCommandLine(config), detail: error instanceof Error ? error.message : String(error) }));
        }
        return client;
    }
}
