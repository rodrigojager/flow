import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from '@cybervinci/flow-shared';

/** Telegram channel: `botSecret` names the vault secret with the bot token; only `chatId` is answered. */
export interface FlowTelegramSettings {
    botSecret: string;
    chatId: string;
    /** Bot API root, for tests and self-hosted Bot API servers. */
    apiRoot?: string;
}

/** SMTP channel: `passwordSecret` names the vault secret with the password. */
export interface FlowSmtpSettings {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    passwordSecret?: string;
    from: string;
}

export interface FlowChannelSettings {
    telegram?: FlowTelegramSettings;
    smtp?: FlowSmtpSettings;
}

const SECRET_NAME = /^[A-Za-z0-9._-]{1,128}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** `<workspace>/.flow-studio/settings.json`, shared with other workspace settings; channels live under its keys. */
export function workspaceSettingsFile(workspaceRoot: string): string {
    return path.join(path.resolve(workspaceRoot), '.flow-studio', 'settings.json');
}

async function readSettingsFile(workspaceRoot: string): Promise<Record<string, unknown>> {
    try {
        const parsed = JSON.parse(await fs.readFile(workspaceSettingsFile(workspaceRoot), 'utf8')) as unknown;
        return isRecord(parsed) ? parsed : {};
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw new Error(t('notify.settingsUnreadable', { file: workspaceSettingsFile(workspaceRoot), detail: (error as Error).message }));
    }
}

function text(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function secretName(value: unknown, field: string): string {
    const name = text(value);
    if (!name || !SECRET_NAME.test(name)) throw new Error(t('notify.secretNameInvalid', { field }));
    return name;
}

function apiRootOf(value: unknown): string | undefined {
    const root = text(value);
    if (!root) return undefined;
    let parsed: URL;
    try { parsed = new URL(root); } catch { throw new Error(t('notify.fieldInvalid', { field: 'telegram.apiRoot' })); }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(t('notify.fieldInvalid', { field: 'telegram.apiRoot' }));
    return root.replace(/\/+$/, '');
}

/** Checks one Telegram section; throws a message naming the bad field. */
export function parseTelegramSettings(value: unknown): FlowTelegramSettings {
    if (!isRecord(value)) throw new Error(t('notify.fieldInvalid', { field: 'telegram' }));
    const chatId = text(value.chatId);
    if (!chatId || !/^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(chatId)) throw new Error(t('notify.fieldInvalid', { field: 'telegram.chatId' }));
    const apiRoot = apiRootOf(value.apiRoot);
    return { botSecret: secretName(value.botSecret, 'telegram.botSecret'), chatId, ...(apiRoot ? { apiRoot } : {}) };
}

/** Checks one SMTP section; throws a message naming the bad field. */
export function parseSmtpSettings(value: unknown): FlowSmtpSettings {
    if (!isRecord(value)) throw new Error(t('notify.fieldInvalid', { field: 'smtp' }));
    const host = text(value.host);
    if (!host) throw new Error(t('notify.fieldInvalid', { field: 'smtp.host' }));
    const port = Number(value.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t('notify.fieldInvalid', { field: 'smtp.port' }));
    const from = text(value.from);
    if (!from || !from.includes('@')) throw new Error(t('notify.fieldInvalid', { field: 'smtp.from' }));
    const user = text(value.user);
    const passwordSecret = value.passwordSecret === undefined || value.passwordSecret === '' ? undefined : secretName(value.passwordSecret, 'smtp.passwordSecret');
    if (passwordSecret && !user) throw new Error(t('notify.fieldInvalid', { field: 'smtp.user' }));
    return { host, port, secure: value.secure === true, ...(user ? { user } : {}), ...(passwordSecret ? { passwordSecret } : {}), from };
}

/** Channel settings of the workspace; a missing file or section means the channel is not configured. */
export async function readChannelSettings(workspaceRoot: string): Promise<FlowChannelSettings> {
    const file = await readSettingsFile(workspaceRoot);
    return {
        ...(file.telegram !== undefined ? { telegram: parseTelegramSettings(file.telegram) } : {}),
        ...(file.smtp !== undefined ? { smtp: parseSmtpSettings(file.smtp) } : {})
    };
}

/**
 * Writes the given sections (a `null` section removes it) and keeps every other key of settings.json.
 * Only secret names are stored; values stay in the vault.
 */
export async function writeChannelSettings(workspaceRoot: string, patch: { telegram?: unknown; smtp?: unknown }): Promise<FlowChannelSettings> {
    const file = await readSettingsFile(workspaceRoot);
    const next: Record<string, unknown> = { ...file };
    if (patch.telegram === null) delete next.telegram;
    else if (patch.telegram !== undefined) next.telegram = parseTelegramSettings(patch.telegram);
    if (patch.smtp === null) delete next.smtp;
    else if (patch.smtp !== undefined) next.smtp = parseSmtpSettings(patch.smtp);
    const target = workspaceSettingsFile(workspaceRoot);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await fs.rename(temporary, target);
    return readChannelSettings(workspaceRoot);
}
