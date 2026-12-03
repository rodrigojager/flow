import { isRecord, registerMessages, t } from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { isSea } from '../../sea';
import { getSecret, listSecretNames } from '../../secrets';
import { daemonRequest } from '../schedule/control';
import { listTriggers, readRegistry, readState } from '../schedule/registry';
import type { FlowFeatureCommand, FlowRouteHandler } from '../types';
import { readDaemonSettings, writeDaemonSettings, type FlowDaemonSettings } from './settings';
import type * as WebhookSource from './sources/webhook';
import { findNgrokAgent, startNgrokAgent } from './tunnel-agent';
import { ngrokSdkInstalled, startNgrokSdk } from './tunnel-sdk';
import type { FlowDaemonModule, FlowDaemonModuleStatus, FlowTriggerHost } from './types';

registerMessages('triggers', {
    en: {
        'tunnel.unavailable': 'Receiving webhooks from the internet is not available in this version.',
        'tunnel.usage': 'Usage: flow tunnel status|start|stop [--way agent|sdk] [--json]',
        'tunnel.badWay': 'Unknown way "{way}": use agent or sdk.',
        'tunnel.neither': 'No ngrok agent was found and the vault has no NGROK_AUTHTOKEN: install the agent, or save your ngrok token in the vault as NGROK_AUTHTOKEN.',
        'tunnel.noAgent': 'No ngrok agent was found on the PATH or in its usual install folders.',
        'tunnel.noToken': 'The vault has no NGROK_AUTHTOKEN.',
        'tunnel.noSdk': 'The ngrok SDK is not installed with this copy of Flow.',
        'tunnel.noListener': 'The webhook listener is not running, so there is nothing to expose.',
        'tunnel.agentExited': 'The ngrok agent stopped: {detail}',
        'tunnel.openFailed': 'Could not open the tunnel ({way}): {detail}',
        'tunnel.open': 'Webhooks are reachable at {url}',
        'tunnel.daemonOff': 'The background service is not running; the tunnel opens when it starts.',
        'tunnel.stateLine': 'Tunnel: {state}; way: {way}; agent: {agent}; NGROK_AUTHTOKEN: {token}',
        'tunnel.state.on': 'on',
        'tunnel.state.off': 'off',
        'tunnel.state.error': 'error',
        'tunnel.way.agent': 'installed agent',
        'tunnel.way.sdk': 'SDK',
        'tunnel.way.none': 'none',
        'tunnel.agentNone': 'not found',
        'tunnel.tokenSet': 'set',
        'tunnel.tokenMissing': 'missing',
        'tunnel.publicUrl': 'Public address: {url}'
    },
    'pt-BR': {
        'tunnel.unavailable': 'Receber webhooks da internet não está disponível nesta versão.',
        'tunnel.usage': 'Uso: flow tunnel status|start|stop [--way agent|sdk] [--json]',
        'tunnel.badWay': 'Forma desconhecida "{way}": use agent ou sdk.',
        'tunnel.neither': 'Nenhum agente do ngrok foi encontrado e o cofre não tem NGROK_AUTHTOKEN: instale o agente ou salve seu token do ngrok no cofre como NGROK_AUTHTOKEN.',
        'tunnel.noAgent': 'Nenhum agente do ngrok foi encontrado no PATH nem nas pastas de instalação usuais.',
        'tunnel.noToken': 'O cofre não tem NGROK_AUTHTOKEN.',
        'tunnel.noSdk': 'O SDK do ngrok não está instalado com esta cópia do Flow.',
        'tunnel.noListener': 'O receptor de webhooks não está rodando, então não há o que expor.',
        'tunnel.agentExited': 'O agente do ngrok parou: {detail}',
        'tunnel.openFailed': 'Não foi possível abrir o túnel ({way}): {detail}',
        'tunnel.open': 'Os webhooks podem ser acessados em {url}',
        'tunnel.daemonOff': 'O serviço em segundo plano não está rodando; o túnel abre quando ele iniciar.',
        'tunnel.stateLine': 'Túnel: {state}; forma: {way}; agente: {agent}; NGROK_AUTHTOKEN: {token}',
        'tunnel.state.on': 'ligado',
        'tunnel.state.off': 'desligado',
        'tunnel.state.error': 'erro',
        'tunnel.way.agent': 'agente instalado',
        'tunnel.way.sdk': 'SDK',
        'tunnel.way.none': 'nenhuma',
        'tunnel.agentNone': 'não encontrado',
        'tunnel.tokenSet': 'salvo',
        'tunnel.tokenMissing': 'ausente',
        'tunnel.publicUrl': 'Endereço público: {url}'
    }
});

export type FlowTunnelWay = 'agent' | 'sdk';

/** The vault name of the token the SDK way uses (the agent keeps its own configured token). */
export const NGROK_TOKEN_SECRET = 'NGROK_AUTHTOKEN';
/** How long a client waits for an action that opens a tunnel. */
const TUNNEL_ACTION_TIMEOUT_MS = 40_000;

/** What the tunnel reports: `GET /status` `modules.tunnel`, `flow tunnel --json` and `/api/tunnel`. */
export interface FlowTunnelStatus extends FlowDaemonModuleStatus {
    /** The way in use, or the one `start` would use; null when neither is available. */
    way: FlowTunnelWay | null;
    agent: { found: true; version: string } | null;
    /** Whether the SDK is installed. */
    sdk: boolean;
    /** Whether NGROK_AUTHTOKEN is in the vault. */
    tokenSet: boolean;
    publicUrl: string | null;
}

interface TunnelDetection {
    agent?: { path: string; version: string };
    sdk: boolean;
    tokenSet: boolean;
}

/**
 * The port of the running webhook listener. Required when a tunnel opens rather than imported: the webhook source
 * imports the schedule feature, which leads back to the `triggers` feature and to this file.
 */
const webhookListenerPort = (): number | undefined => (require('./sources/webhook') as typeof WebhookSource).webhookListenerPort();

const isWay = (value: unknown): value is FlowTunnelWay => value === 'agent' || value === 'sdk';
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

async function detect(): Promise<TunnelDetection> {
    const [agent, names] = await Promise.all([findNgrokAgent(process.env), listSecretNames().catch(() => [] as string[])]);
    return { agent, sdk: ngrokSdkInstalled(), tokenSet: names.includes(NGROK_TOKEN_SECRET) };
}

/** Why a way cannot be used now; undefined when it can. */
function wayProblem(way: FlowTunnelWay, detection: TunnelDetection): string | undefined {
    if (way === 'agent') return detection.agent ? undefined : t('triggers.tunnel.noAgent');
    if (!detection.sdk) return t('triggers.tunnel.noSdk');
    return detection.tokenSet ? undefined : t('triggers.tunnel.noToken');
}

/** The chosen way when it can be used, else the agent when found, else the SDK when the token is in the vault. */
function chooseWay(preferred: FlowTunnelWay | undefined, detection: TunnelDetection): FlowTunnelWay | undefined {
    if (preferred && !wayProblem(preferred, detection)) return preferred;
    if (!wayProblem('agent', detection)) return 'agent';
    return wayProblem('sdk', detection) ? undefined : 'sdk';
}

function describe(state: FlowTunnelStatus['state'], way: FlowTunnelWay | undefined, detection: TunnelDetection, publicUrl?: string, detail?: string): FlowTunnelStatus {
    return {
        state,
        way: way ?? null,
        agent: detection.agent ? { found: true, version: detection.agent.version } : null,
        sdk: detection.sdk,
        tokenSet: detection.tokenSet,
        publicUrl: publicUrl ?? null,
        ...(detail ? { detail } : {})
    };
}

/** Writes the `tunnel` key of the daemon settings, keeping every other key. */
async function saveTunnelSettings(patch: Partial<FlowDaemonSettings['tunnel']>): Promise<FlowDaemonSettings['tunnel']> {
    const settings = await readDaemonSettings();
    const tunnel = { ...settings.tunnel, ...patch };
    await writeDaemonSettings({ ...settings, tunnel });
    return tunnel;
}

// State of the tunnel inside the daemon.
let detection: TunnelDetection = { sdk: false, tokenSet: false };
let preferredWay: FlowTunnelWay | undefined;
let open: { way: FlowTunnelWay; url: string; close(): Promise<void> } | undefined;
let failure: string | undefined;
let log: FlowTriggerHost['log'] | undefined;

function currentStatus(): FlowTunnelStatus {
    if (open) return describe('on', open.way, detection, open.url, t('triggers.tunnel.open', { url: open.url }));
    const way = chooseWay(preferredWay, detection);
    if (failure) return describe('error', way, detection, undefined, failure);
    return describe('off', way, detection, undefined, way ? undefined : t('triggers.tunnel.neither'));
}

async function closeTunnel(): Promise<void> {
    const current = open;
    open = undefined;
    await current?.close();
}

/** Opens the tunnel to the webhook listener (never to anything else); a failure is kept as the module's error. */
async function openTunnel(way: FlowTunnelWay): Promise<void> {
    await closeTunnel();
    failure = undefined;
    try {
        const port = webhookListenerPort();
        if (port === undefined) throw new Error(t('triggers.tunnel.noListener'));
        const problem = wayProblem(way, detection);
        if (problem) throw new Error(problem);
        if (way === 'agent') {
            const holder: { handle?: { url: string; close(): Promise<void> } } = {};
            holder.handle = await startNgrokAgent(detection.agent!.path, port, detail => {
                if (!open || open.close !== holder.handle?.close) return;
                open = undefined;
                failure = t('triggers.tunnel.agentExited', { detail });
                void log?.('failed', 'tunnel', failure);
            });
            open = { way, ...holder.handle };
        } else {
            const token = await getSecret(NGROK_TOKEN_SECRET);
            if (!token) throw new Error(t('triggers.tunnel.noToken'));
            open = { way, ...await startNgrokSdk(port, token) };
        }
    } catch (error) {
        failure = t('triggers.tunnel.openFailed', { way, detail: errorText(error) });
        await log?.('failed', 'tunnel', failure);
    }
}

const answer = (): Record<string, unknown> => {
    const status = currentStatus();
    return { ok: status.state !== 'error', ...status };
};

/**
 * Exposes the webhook listener (and only it) through ngrok: the installed agent or the SDK, chosen per user in the
 * daemon settings. Opens at start when `tunnel.enabled`.
 */
export const tunnelModule: FlowDaemonModule = {
    name: 'tunnel',
    async start(host: FlowTriggerHost) {
        log = (decision, subject, message) => host.log(decision, subject, message);
        const settings = await readDaemonSettings();
        preferredWay = settings.tunnel.way;
        detection = await detect();
        if (!settings.tunnel.enabled) return;
        const way = chooseWay(preferredWay, detection);
        if (way) await openTunnel(way);
        else {
            failure = t('triggers.tunnel.neither');
            await host.log('failed', 'tunnel', failure);
        }
    },
    async stop() {
        failure = undefined;
        await closeTunnel();
    },
    status: () => currentStatus(),
    control: {
        async status() {
            detection = await detect();
            return answer();
        },
        async start(body) {
            if (body.way !== undefined && !isWay(body.way)) return { ok: false, error: t('triggers.tunnel.badWay', { way: String(body.way) }), ...currentStatus() };
            detection = await detect();
            if (isWay(body.way)) {
                const problem = wayProblem(body.way, detection);
                if (problem) return { ok: false, error: problem, ...currentStatus() };
                preferredWay = body.way;
            }
            const way = chooseWay(preferredWay, detection);
            if (!way) return { ok: false, error: t('triggers.tunnel.neither'), ...currentStatus() };
            await saveTunnelSettings({ enabled: true, ...(preferredWay ? { way: preferredWay } : {}) });
            if (!open || open.way !== way) await openTunnel(way);
            return failure ? { ...answer(), error: failure } : answer();
        },
        async stop() {
            await saveTunnelSettings({ enabled: false });
            failure = undefined;
            await closeTunnel();
            return answer();
        },
        async way(body) {
            if (!isWay(body.way)) return { ok: false, error: t('triggers.tunnel.badWay', { way: String(body.way ?? '') }), ...currentStatus() };
            detection = await detect();
            const problem = wayProblem(body.way, detection);
            if (problem) return { ok: false, error: problem, ...currentStatus() };
            preferredWay = body.way;
            await saveTunnelSettings({ way: body.way });
            if (open && open.way !== body.way) await openTunnel(body.way);
            return failure ? { ...answer(), error: failure } : answer();
        }
    }
};

/** An action without a running daemon: the settings change, and the status as this process sees it. */
async function offlineAction(action: string, way: FlowTunnelWay | undefined): Promise<Record<string, unknown>> {
    const settings = await readDaemonSettings();
    const local = await detect();
    if (way) {
        const problem = wayProblem(way, local);
        if (problem && action !== 'stop') return { ok: false, daemon: false, error: problem, ...describe('off', chooseWay(settings.tunnel.way, local), local) };
    }
    let tunnel = settings.tunnel;
    if (action === 'start') tunnel = await saveTunnelSettings({ enabled: true, ...(way ? { way } : {}) });
    else if (action === 'stop') tunnel = await saveTunnelSettings({ enabled: false });
    else if (action === 'way' && way) tunnel = await saveTunnelSettings({ way });
    const chosen = chooseWay(tunnel.way, local);
    const detail = !chosen ? t('triggers.tunnel.neither') : tunnel.enabled ? t('triggers.tunnel.daemonOff') : undefined;
    return { ok: action !== 'start' || Boolean(chosen), daemon: false, ...describe('off', chosen, local, undefined, detail) };
}

/** Runs a tunnel action in the daemon, or on the settings when no daemon runs. */
async function tunnelAction(action: string, way: FlowTunnelWay | undefined): Promise<Record<string, unknown>> {
    const reply = await daemonRequest('POST', `/modules/tunnel/${action}`, way ? { way } : {}, TUNNEL_ACTION_TIMEOUT_MS);
    if (!reply) return offlineAction(action, way);
    if (reply.status !== 200) return { ok: false, daemon: true, error: String(reply.payload.error ?? reply.status) };
    return { ...reply.payload, daemon: true };
}

const TUNNEL_ACTIONS = ['status', 'start', 'stop'];

/** `flow tunnel status|start|stop [--way agent|sdk] [--json]`. */
export const tunnelCommand: FlowFeatureCommand = async (remaining, ctx) => {
    const action = (remaining[0] || 'status').toLowerCase();
    if (!TUNNEL_ACTIONS.includes(action)) throw new Error(t('triggers.tunnel.usage'));
    if (isSea()) throw new Error(t('triggers.tunnel.unavailable'));
    const way = ctx.options.way;
    if (way !== undefined && !isWay(way)) throw new Error(t('triggers.tunnel.badWay', { way }));
    const result = await tunnelAction(action, way);
    if (result.ok === false) process.exitCode = 1;
    if (ctx.options.json) {
        printJson(result);
        return;
    }
    const agent = isRecord(result.agent) ? String(result.agent.version) : t('triggers.tunnel.agentNone');
    print(t('triggers.tunnel.stateLine', {
        state: t(`triggers.tunnel.state.${result.state === 'on' || result.state === 'error' ? result.state : 'off'}`),
        way: t(`triggers.tunnel.way.${isWay(result.way) ? result.way : 'none'}`),
        agent,
        token: t(result.tokenSet ? 'triggers.tunnel.tokenSet' : 'triggers.tunnel.tokenMissing')
    }));
    if (typeof result.publicUrl === 'string') print(t('triggers.tunnel.publicUrl', { url: result.publicUrl }));
    if (typeof result.error === 'string') print(result.error);
    else if (typeof result.detail === 'string') print(result.detail);
};

/** The public URL of each webhook of the Studio's workspace and the registered ones. */
async function publicWebhooks(workspaceRoot: string, publicUrl: unknown): Promise<Array<{ workspace: string; graph: string; trigger: string; publicUrl: string | null }>> {
    const registry = await readRegistry();
    const listed = await listTriggers([workspaceRoot, ...registry.workspaces], await readState(), new Date(), 0);
    const base = typeof publicUrl === 'string' ? publicUrl.replace(/\/+$/, '') : undefined;
    return listed.filter(item => item.kind === 'webhook' && item.address).map(item => ({
        workspace: item.workspace,
        graph: item.graph,
        trigger: item.triggerId,
        publicUrl: base ? `${base}${item.address!.path}` : null
    }));
}

/** `GET /api/tunnel`, `POST /api/tunnel/start|stop|way`: `{ available, ...status, webhooks }`; packaged apps answer `available: false`. */
const tunnelRoute: FlowRouteHandler = async ({ method, pathname, body, sendJson, feature }) => {
    const match = /^\/api\/tunnel(?:\/(start|stop|way))?$/.exec(pathname);
    if (!match) return false;
    const action = match[1];
    if (action ? method !== 'POST' : method !== 'GET') return false;
    if (isSea()) {
        sendJson(200, { ok: true, available: false });
        return true;
    }
    const payload = action ? await body() || {} : {};
    if ((action === 'way' || payload.way !== undefined) && !isWay(payload.way)) {
        sendJson(400, { ok: false, available: true, error: t('triggers.tunnel.badWay', { way: String(payload.way ?? '') }) });
        return true;
    }
    const result = await tunnelAction(action || 'status', isWay(payload.way) ? payload.way : undefined);
    sendJson(200, { ...result, available: true, webhooks: await publicWebhooks(feature.workspaceRoot, result.publicUrl) });
    return true;
};

/** `/api/tunnel`. */
export const tunnelRoutes: FlowRouteHandler[] = [tunnelRoute];
