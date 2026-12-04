/** `GET /api/agent-tools`: the tools an agent step may list (ADR-0017). */
import { api } from '../../app/session';

export type AgentToolEffect = 'none' | 'read' | 'write' | 'command' | 'network' | 'message' | 'deploy' | 'custom';

export interface AgentToolInfo {
    use: string;
    name: string;
    description: string;
    source: 'block' | 'mcp' | 'screen';
    effect: AgentToolEffect;
    requiredConfig?: string[];
}

export interface AgentToolsAnswer {
    ok: boolean;
    tools: AgentToolInfo[];
    servers: Array<{ id: string; error?: string }>;
}

/** Without `server`: the block and screen tools and the workspace's MCP server ids; with it: that server's tools. */
export function fetchAgentTools(server?: string): Promise<AgentToolsAnswer> {
    return api().request<AgentToolsAnswer>('GET', '/api/agent-tools', { query: { server } });
}
