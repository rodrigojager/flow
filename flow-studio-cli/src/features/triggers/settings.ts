import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isRecord } from 'flow-studio-shared';
import { flowConfigDir, writeJsonAtomic } from '../schedule/registry';

export const DEFAULT_WEBHOOK_PORT = 4785;

/** Per-user daemon settings: `daemon-settings.json` in the Flow config directory. */
export interface FlowDaemonSettings {
    /** 0 = any free port (tests). */
    webhookPort: number;
    tunnel: { enabled: boolean; way?: 'agent' | 'sdk' };
}

export const daemonSettingsFile = (): string => path.join(flowConfigDir(), 'daemon-settings.json');

const validPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535;

export async function readDaemonSettings(): Promise<FlowDaemonSettings> {
    let raw: unknown;
    try {
        raw = JSON.parse(await fs.readFile(daemonSettingsFile(), 'utf8')) as unknown;
    } catch {
        raw = undefined;
    }
    const settings = isRecord(raw) ? raw : {};
    const tunnel = isRecord(settings.tunnel) ? settings.tunnel : {};
    return {
        webhookPort: validPort(settings.webhookPort) ? settings.webhookPort : DEFAULT_WEBHOOK_PORT,
        tunnel: {
            enabled: tunnel.enabled === true,
            ...(tunnel.way === 'agent' || tunnel.way === 'sdk' ? { way: tunnel.way } : {})
        }
    };
}

export const writeDaemonSettings = (settings: FlowDaemonSettings): Promise<void> => writeJsonAtomic(daemonSettingsFile(), settings);

export const isValidWebhookPort = validPort;
