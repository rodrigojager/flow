import { api } from '../../app/session';

export type TunnelWay = 'agent' | 'sdk';

/** The public URL of one webhook through the tunnel; null while the tunnel is off. */
export interface TunnelWebhook {
    workspace: string;
    graph: string;
    trigger: string;
    publicUrl: string | null;
}

/**
 * What `/api/tunnel` answers (the CLI's `FlowTunnelStatus` plus `available` and `webhooks`). Packaged apps answer only
 * `available: false`. `ok: false` comes with `error` when an action was refused.
 */
export interface TunnelStatus {
    available: boolean;
    ok?: boolean;
    /** Whether the background service answered (the tunnel runs inside it). */
    daemon?: boolean;
    state?: 'off' | 'on' | 'error';
    way?: TunnelWay | null;
    agent?: { found: true; version: string } | null;
    /** Whether the SDK is installed. */
    sdk?: boolean;
    /** Whether NGROK_AUTHTOKEN is in the vault. */
    tokenSet?: boolean;
    publicUrl?: string | null;
    detail?: string;
    error?: string;
    webhooks?: TunnelWebhook[];
}

/** The vault name of the token the SDK way uses. */
export const NGROK_TOKEN_SECRET = 'NGROK_AUTHTOKEN';

/** Routes of the tunnel (`flow-studio-cli/src/features/triggers/tunnel.ts`). */
export const tunnelApi = {
    status: () => api().request<TunnelStatus>('GET', '/api/tunnel'),
    /** Opens the tunnel (with `way`, chooses it first) and keeps it on across restarts of the background service. */
    start: (way?: TunnelWay) => api().request<TunnelStatus>('POST', '/api/tunnel/start', { body: way ? { way } : {} }),
    stop: () => api().request<TunnelStatus>('POST', '/api/tunnel/stop', { body: {} }),
    /** Chooses the way; an open tunnel reopens through it. */
    way: (way: TunnelWay) => api().request<TunnelStatus>('POST', '/api/tunnel/way', { body: { way } })
};
