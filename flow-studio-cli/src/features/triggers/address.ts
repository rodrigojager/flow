import { createHash } from 'node:crypto';
import { workspaceKey } from '../schedule/registry';

export const WEBHOOK_PATH_PREFIX = '/hooks/';

/** First 12 hex characters of the SHA-256 of the workspace key: moving the folder changes the address. */
export function workspaceId(workspaceRoot: string): string {
    return createHash('sha256').update(workspaceKey(workspaceRoot)).digest('hex').slice(0, 12);
}

/** `/hooks/<workspace id>/<graph id>/<trigger id>`. */
export function webhookPath(workspaceRoot: string, graphId: string, triggerId: string): string {
    return `${WEBHOOK_PATH_PREFIX}${workspaceId(workspaceRoot)}/${encodeURIComponent(graphId)}/${encodeURIComponent(triggerId)}`;
}

export function localWebhookUrl(port: number, path: string): string {
    return `http://127.0.0.1:${port}${path}`;
}
