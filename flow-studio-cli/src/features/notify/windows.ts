import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from 'flow-studio-shared';
import { defaultFlowConfigRoot } from '../../standalone-provider';
import { workspaceKey } from '../schedule/registry';

/** Header carrying the host token on every bridge call. */
export const HOST_TOKEN_HEADER = 'x-flow-host-token';
const HOST_REQUEST_TIMEOUT_MS = 10_000;
const TOAST_TIMEOUT_MS = 15_000;

export interface FlowHostEndpoint {
    endpoint: string;
    token: string;
    source: 'environment' | 'registry';
}

/** The per-user host registry: `{ <workspace>: { endpoint, token } }`, written by each host at start. */
export function hostRegistryFile(): string {
    return path.join(defaultFlowConfigRoot(), 'hosts.json');
}

/** Hosts listen on this machine; a token is never sent to another computer over plain HTTP. */
function hostEndpointAllowed(value: string): boolean {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:') return true;
        return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    } catch {
        return false;
    }
}

/**
 * Finds the host of a workspace: `FLOW_HOST_ENDPOINT` and `FLOW_HOST_TOKEN` (embedded mode), else the entry of
 * the workspace in `hosts.json` (shared mode). Undefined when no host serves this workspace.
 */
export async function resolveHostEndpoint(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<FlowHostEndpoint | undefined> {
    const fromEnv = env.FLOW_HOST_ENDPOINT?.trim();
    if (fromEnv) {
        return hostEndpointAllowed(fromEnv) ? { endpoint: fromEnv.replace(/\/+$/, ''), token: env.FLOW_HOST_TOKEN?.trim() || '', source: 'environment' } : undefined;
    }
    let registry: unknown;
    try {
        registry = JSON.parse(await fs.readFile(hostRegistryFile(), 'utf8'));
    } catch {
        return undefined;
    }
    if (!registry || typeof registry !== 'object') return undefined;
    const wanted = workspaceKey(workspaceRoot);
    for (const [workspace, entry] of Object.entries(registry as Record<string, unknown>)) {
        if (workspaceKey(workspace) !== wanted || !entry || typeof entry !== 'object') continue;
        const { endpoint, token } = entry as { endpoint?: unknown; token?: unknown };
        if (typeof endpoint !== 'string' || !hostEndpointAllowed(endpoint)) return undefined;
        return { endpoint: endpoint.replace(/\/+$/, ''), token: typeof token === 'string' ? token : '', source: 'registry' };
    }
    return undefined;
}

/** Body of `POST /notify` on the host bridge. */
export interface FlowHostNotification {
    title: string;
    body: string;
    imagePath?: string;
    actions: Array<{ id: string; label: string }>;
    tag: string;
}

/** Posts to the host bridge (`/notify`, `/dialog-open`, `/panel-open`); the host answers 204. */
export async function postToHost(host: FlowHostEndpoint, route: '/notify' | '/dialog-open' | '/panel-open', payload: unknown): Promise<void> {
    const response = await fetch(`${host.endpoint}${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [HOST_TOKEN_HEADER]: host.token },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(HOST_REQUEST_TIMEOUT_MS)
    });
    await response.arrayBuffer().catch(() => undefined);
    if (!response.ok) throw new Error(t('notify.hostFailed', { status: String(response.status) }));
}

/** A desktop session can show toasts; services and SSH sessions cannot. */
export function isDesktopSession(env: NodeJS.ProcessEnv = process.env): boolean {
    if (process.platform !== 'win32') return false;
    const session = env.SESSIONNAME?.trim();
    return Boolean(session) && session !== 'Services' && env.FLOW_NOTIFY_TOAST !== '0';
}

/** Title and text travel in environment variables, so nothing from the flow is parsed as PowerShell. */
const TOAST_SCRIPT = [
    '$ErrorActionPreference = "Stop"',
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null',
    '$template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
    '$texts = $template.GetElementsByTagName("text")',
    '$texts.Item(0).InnerText = $env:FLOW_TOAST_TITLE',
    '$texts.Item(1).InnerText = $env:FLOW_TOAST_BODY',
    '$appId = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($template))'
].join('; ');

/** A basic Windows toast without actions, through Windows PowerShell. */
export function showPowerShellToast(title: string, body: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', TOAST_SCRIPT], {
            env: { ...process.env, FLOW_TOAST_TITLE: title.slice(0, 200), FLOW_TOAST_BODY: body.slice(0, 1000) },
            stdio: 'ignore',
            windowsHide: true
        });
        const timer = setTimeout(() => { child.kill(); reject(new Error(t('notify.toastFailed'))); }, TOAST_TIMEOUT_MS);
        child.on('error', error => { clearTimeout(timer); reject(error); });
        child.on('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(t('notify.toastFailed'))); });
    });
}

export interface FlowWindowsNotifierOptions {
    workspaceRoot: string;
    env?: NodeJS.ProcessEnv;
    /** Shows a PowerShell toast when no host is found; defaults to `isDesktopSession()`. */
    toast?: boolean;
    /** Where the console notice goes; defaults to standard error, so JSON output on standard output stays clean. */
    console?: (line: string) => void;
}

/**
 * Windows channel: the host bridge when a host serves the workspace (registered app identity, actions);
 * otherwise a console notice and, on a desktop session, a PowerShell toast without actions.
 */
export async function sendWindowsNotification(notification: FlowHostNotification, options: FlowWindowsNotifierOptions): Promise<{ via: 'host' | 'toast' | 'console' }> {
    const env = options.env || process.env;
    const host = await resolveHostEndpoint(options.workspaceRoot, env);
    if (host) {
        await postToHost(host, '/notify', notification);
        return { via: 'host' };
    }
    const write = options.console || ((line: string) => process.stderr.write(`${line}\n`));
    write(t('notify.consoleNotice', { title: notification.title, body: notification.body }));
    if (options.toast ?? isDesktopSession(env)) {
        try {
            await showPowerShellToast(notification.title, notification.body);
            return { via: 'toast' };
        } catch {
            return { via: 'console' };
        }
    }
    return { via: 'console' };
}
