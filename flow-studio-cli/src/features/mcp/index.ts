import { MCP_SERVER_ID, t } from '@cybervinci/flow-shared';
import type { FlowFeature, FlowRouteContext, FlowRouteHandler } from '../types';
import catalogEntries from './catalog.json';
import {
    describeMcpEnv,
    FlowStdioMcpService,
    mcpCommandLine,
    readMcpConfig,
    writeMcpConfig,
    type FlowMcpEnvValue,
    type FlowMcpServerConfig
} from './mcp-service';

/** One curated connector: nothing is installed by Flow; `npx`/`uvx` fetch the server on its first start. */
export interface FlowMcpCatalogEntry {
    id: string;
    name: string;
    description: string;
    command: string;
    /** `{workspace}` is replaced by the workspace folder when the server is added. */
    args: string[];
    /** Env names the server needs; each is read from the Flow secret of the same name unless the caller maps it. */
    env: string[];
    permission: 'read' | 'write' | 'network';
}

export const MCP_CATALOG: readonly FlowMcpCatalogEntry[] = catalogEntries as FlowMcpCatalogEntry[];

/** The workspace server a catalog entry becomes; secret names default to the env names. */
export function catalogServerConfig(entry: FlowMcpCatalogEntry, workspaceRoot: string, secretNames: Record<string, string> = {}): FlowMcpServerConfig {
    return {
        command: entry.command,
        args: entry.args.map(arg => arg.split('{workspace}').join(workspaceRoot)),
        ...(entry.env.length ? { env: Object.fromEntries(entry.env.map(name => [name, { secret: secretNames[name] || name }])) } : {})
    };
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.every(([, item]) => typeof item === 'string') ? Object.fromEntries(entries) as Record<string, string> : undefined;
}

/** A server the caller writes by hand: `{ command, args?, env? }`, env values literal or `{ secret }`. */
function customServerConfig(payload: Record<string, unknown>): FlowMcpServerConfig | undefined {
    if (typeof payload.command !== 'string' || !payload.command.trim()) return undefined;
    if (payload.args !== undefined && (!Array.isArray(payload.args) || !payload.args.every(arg => typeof arg === 'string'))) return undefined;
    const env: Record<string, FlowMcpEnvValue> = {};
    if (payload.env !== undefined) {
        if (!payload.env || typeof payload.env !== 'object' || Array.isArray(payload.env)) return undefined;
        for (const [name, value] of Object.entries(payload.env as Record<string, unknown>)) {
            if (typeof value === 'string') env[name] = value;
            else if (value && typeof value === 'object' && typeof (value as { secret?: unknown }).secret === 'string') env[name] = { secret: (value as { secret: string }).secret };
            else return undefined;
        }
    }
    return { command: payload.command, ...(payload.args ? { args: payload.args as string[] } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

function describeServer(id: string, config: FlowMcpServerConfig) {
    return { id, command: mcpCommandLine(config), env: describeMcpEnv(config.env) };
}

const CONNECTOR_PATH = /^\/api\/connectors\/([^/]+)(\/tools)?$/;

function connectorId(pathname: string): { id: string; tools: boolean } | undefined {
    const match = CONNECTOR_PATH.exec(pathname);
    if (!match) return undefined;
    let id: string;
    try {
        id = decodeURIComponent(match[1]);
    } catch {
        return undefined;
    }
    return { id, tools: Boolean(match[2]) };
}

/** `GET /api/connectors`: the catalog (with what this workspace already added) and the workspace servers. */
const listConnectorsRoute: FlowRouteHandler = async ({ method, pathname, feature, sendJson }) => {
    if (pathname !== '/api/connectors') return false;
    if (method !== 'GET') return false;
    try {
        const { servers } = await readMcpConfig(feature.workspaceRoot);
        sendJson(200, {
            ok: true,
            catalog: MCP_CATALOG.map(entry => {
                const translated = t(`mcp.catalog.${entry.id}`);
                return {
                    ...entry,
                    description: translated === `mcp.catalog.${entry.id}` ? entry.description : translated,
                    commandLine: mcpCommandLine(catalogServerConfig(entry, feature.workspaceRoot)),
                    added: Object.prototype.hasOwnProperty.call(servers, entry.id)
                };
            }),
            servers: Object.entries(servers).map(([id, config]) => describeServer(id, config))
        });
    } catch (error) {
        sendJson(500, { ok: false, error: errorText(error) });
    }
    return true;
};

/**
 * `POST /api/connectors/{id}`: adds a workspace server, from the catalog entry `id` or from `{ command, args, env }`.
 * The body must carry `confirm` equal to the command line shown to the user; otherwise nothing is written and the
 * answer (409) carries that command line to show. `secrets` maps a catalog env name to another Flow secret name.
 */
async function addConnector(ctx: FlowRouteContext, id: string): Promise<void> {
    const { feature, sendJson } = ctx;
    const payload = await ctx.body() || {};
    const entry = MCP_CATALOG.find(item => item.id === id);
    const server = entry
        ? catalogServerConfig(entry, feature.workspaceRoot, stringRecord(payload.secrets))
        : customServerConfig(payload);
    if (!server) {
        sendJson(entry ? 400 : 404, { ok: false, error: t(entry ? 'mcp.bodyInvalid' : 'mcp.catalogUnknown', { id }) });
        return;
    }
    const commandLine = mcpCommandLine(server);
    if (payload.confirm !== commandLine) {
        sendJson(409, { ok: false, confirmRequired: true, command: commandLine, env: describeMcpEnv(server.env), error: t('mcp.confirmRequired', { command: commandLine }) });
        return;
    }
    const config = await readMcpConfig(feature.workspaceRoot);
    if (Object.prototype.hasOwnProperty.call(config.servers, id) && payload.replace !== true) {
        sendJson(409, { ok: false, exists: true, error: t('mcp.serverExists', { server: id }) });
        return;
    }
    config.servers = { ...config.servers, [id]: server };
    await writeMcpConfig(feature.workspaceRoot, config);
    const missingSecrets: string[] = [];
    for (const value of Object.values(server.env || {})) {
        if (typeof value !== 'string' && !await feature.secrets.get(value.secret)) missingSecrets.push(value.secret);
    }
    sendJson(201, { ok: true, server: describeServer(id, server), missingSecrets });
}

/** `GET /api/connectors/{id}/tools`: starts the workspace server, lists its tools and stops it. */
async function listConnectorTools(ctx: FlowRouteContext, id: string): Promise<void> {
    const { feature, sendJson } = ctx;
    const { servers } = await readMcpConfig(feature.workspaceRoot);
    if (!Object.prototype.hasOwnProperty.call(servers, id)) {
        sendJson(404, { ok: false, error: t('mcp.serverUnknown', { server: id, file: '.flow-studio/mcp.json' }) });
        return;
    }
    const service = new FlowStdioMcpService({ workspaceRoot: feature.workspaceRoot, secrets: feature.secrets });
    try {
        sendJson(200, { ok: true, server: id, tools: await service.listTools(id) });
    } catch (error) {
        sendJson(502, { ok: false, error: errorText(error) });
    } finally {
        await service.endRun();
    }
}

const connectorRoute: FlowRouteHandler = async ctx => {
    const target = connectorId(ctx.pathname);
    if (!target) return false;
    if (!MCP_SERVER_ID.test(target.id)) {
        ctx.sendJson(400, { ok: false, error: t('mcp.serverIdInvalid', { server: target.id }) });
        return true;
    }
    try {
        if (target.tools && ctx.method === 'GET') await listConnectorTools(ctx, target.id);
        else if (!target.tools && ctx.method === 'POST') await addConnector(ctx, target.id);
        else return false;
    } catch (error) {
        ctx.sendJson(500, { ok: false, error: errorText(error) });
    }
    return true;
};

/** The `mcp` feature: workspace MCP servers, the curated connector catalog and the service behind the MCP block. */
export const mcpFeature: FlowFeature = {
    id: 'mcp',
    messages: {
        en: {
            title: 'MCP connectors',
            configInvalid: 'The MCP settings file {file} is not valid: {detail}.',
            serverUnknown: 'The MCP server "{server}" is not in {file}. Add it from the connector catalog first.',
            serverIdInvalid: '"{server}" is not a valid MCP server id; use letters, digits, ".", "_" and "-" only.',
            serverExists: 'The MCP server "{server}" is already in this workspace.',
            secretMissing: 'The MCP server "{server}" needs the secret "{name}", which is not in the Flow vault. Save it with: flow secrets set {name}',
            startFailed: 'The MCP server "{server}" did not start ({command}): {detail}',
            toolFailed: 'The tool "{tool}" of MCP server "{server}" failed: {detail}',
            catalogUnknown: '"{id}" is not in the connector catalog; send command, args and env to add your own server.',
            bodyInvalid: 'The request to add "{id}" is not valid: secrets must map env names to secret names.',
            confirmRequired: 'Confirm the command that will start this server: {command}',
            'catalog.fetch': 'Fetches a web page and returns it as Markdown.',
            'catalog.filesystem': 'Reads, writes and searches files inside the workspace folder.',
            'catalog.git': 'Reads the history, status and diffs of a Git repository.',
            'catalog.time': 'Gives the current time and converts between time zones.',
            'catalog.memory': 'Keeps a knowledge graph of entities and relations between calls.',
            'catalog.github': 'Reads and changes repositories, issues and pull requests on GitHub.',
            'catalog.slack': 'Reads channels and posts messages in a Slack workspace.',
            'catalog.brave-search': 'Searches the web and local businesses with the Brave Search API.',
            'catalog.wordpress': 'Reads and publishes posts and pages on a WordPress site.'
        },
        'pt-BR': {
            title: 'Conectores MCP',
            configInvalid: 'O arquivo de configurações MCP {file} não é válido: {detail}.',
            serverUnknown: 'O servidor MCP "{server}" não está em {file}. Adicione-o antes pelo catálogo de conectores.',
            serverIdInvalid: '"{server}" não é um id válido de servidor MCP; use apenas letras, dígitos, ".", "_" e "-".',
            serverExists: 'O servidor MCP "{server}" já está neste workspace.',
            secretMissing: 'O servidor MCP "{server}" precisa do segredo "{name}", que não está no cofre do Flow. Salve-o com: flow secrets set {name}',
            startFailed: 'O servidor MCP "{server}" não iniciou ({command}): {detail}',
            toolFailed: 'A ferramenta "{tool}" do servidor MCP "{server}" falhou: {detail}',
            catalogUnknown: '"{id}" não está no catálogo de conectores; envie command, args e env para adicionar seu próprio servidor.',
            bodyInvalid: 'O pedido para adicionar "{id}" não é válido: secrets deve mapear nomes de variáveis para nomes de segredos.',
            confirmRequired: 'Confirme o comando que vai iniciar este servidor: {command}',
            'catalog.fetch': 'Busca uma página da web e a devolve em Markdown.',
            'catalog.filesystem': 'Lê, grava e pesquisa arquivos dentro da pasta do workspace.',
            'catalog.git': 'Lê o histórico, o status e os diffs de um repositório Git.',
            'catalog.time': 'Informa a hora atual e converte entre fusos horários.',
            'catalog.memory': 'Mantém um grafo de conhecimento de entidades e relações entre chamadas.',
            'catalog.github': 'Lê e altera repositórios, issues e pull requests no GitHub.',
            'catalog.slack': 'Lê canais e publica mensagens em um workspace do Slack.',
            'catalog.brave-search': 'Pesquisa a web e negócios locais com a API do Brave Search.',
            'catalog.wordpress': 'Lê e publica posts e páginas em um site WordPress.'
        }
    },
    services: ctx => ({ mcp: new FlowStdioMcpService({ workspaceRoot: ctx.workspaceRoot, secrets: ctx.secrets }) }),
    routes: [listConnectorsRoute, connectorRoute]
};

export { describeMcpEnv, FlowStdioMcpService, mcpCommandLine, mcpConfigPath, mcpToolOutput, readMcpConfig, writeMcpConfig } from './mcp-service';
export type { FlowMcpServerConfig, FlowMcpToolInfo, FlowMcpWorkspaceConfig } from './mcp-service';
