import fs from 'node:fs/promises';
import path from 'node:path';
import { t, type FlowStudioNotifyMessage, type FlowStudioNotifyService } from '@cybervinci/flow-shared';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler } from '../types';
import { readChannelSettings, writeChannelSettings, type FlowChannelSettings } from './settings';
import { createSmtpSender } from './smtp';
import { createTelegramGateway, TELEGRAM_CAPTION_LIMIT, type FlowTelegramButton } from './telegram';
import { sendWindowsNotification } from './windows';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

const isImage = (file: string): boolean => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Short callback data (Telegram allows 64 bytes): the action id and the end of the run id. */
export function notifyCallbackData(actionId: string, runId: string): string {
    return `n:${runId.slice(-8)}:${actionId}`;
}

export interface FlowNotifyServiceOptions {
    /** Shows a PowerShell toast when no host serves the workspace; defaults to a desktop-session check. */
    toast?: boolean;
    /** Where the console notice of the Windows channel goes. */
    console?: (line: string) => void;
    env?: NodeJS.ProcessEnv;
}

/**
 * The notify service: Windows (host bridge, else console notice and toast), Telegram (grammY) and email (SMTP).
 * Each channel is tried on its own; one failing channel never stops the others. Secrets are read by name from
 * the vault at send time and never returned or logged.
 */
export class FlowChannelNotifyService implements FlowStudioNotifyService {
    constructor(private readonly ctx: FlowFeatureContext, private readonly options: FlowNotifyServiceOptions = {}) {}

    async send(message: FlowStudioNotifyMessage): Promise<Array<{ channel: string; ok: boolean; error?: string }>> {
        const attachments = await this.existingFiles(message.attachments);
        let settings: FlowChannelSettings | undefined;
        const channelSettings = async () => settings ??= await readChannelSettings(this.ctx.workspaceRoot);
        const results: Array<{ channel: string; ok: boolean; error?: string }> = [];
        for (const channel of message.channels) {
            try {
                if (channel === 'windows') await this.sendWindows(message, attachments);
                else if (channel === 'telegram') await this.sendTelegram(message, attachments, await channelSettings());
                else await this.sendEmail(message, attachments, await channelSettings());
                results.push({ channel, ok: true });
            } catch (error) {
                results.push({ channel, ok: false, error: errorText(error) });
            }
        }
        return results;
    }

    /** Attachment paths resolve against the workspace; missing files are left out. */
    private async existingFiles(files: string[]): Promise<string[]> {
        const found: string[] = [];
        for (const file of files) {
            const resolved = path.resolve(this.ctx.workspaceRoot, file);
            const stat = await fs.stat(resolved).catch(() => undefined);
            if (stat?.isFile()) found.push(resolved);
        }
        return found;
    }

    private async secret(name: string): Promise<string> {
        const value = await this.ctx.secrets.get(name);
        if (!value) throw new Error(t('notify.secretMissing', { name }));
        return value;
    }

    private async sendWindows(message: FlowStudioNotifyMessage, attachments: string[]): Promise<void> {
        const imagePath = attachments.find(isImage);
        await sendWindowsNotification({
            title: message.title,
            body: message.body,
            ...(imagePath ? { imagePath } : {}),
            actions: message.actions.map(action => ({ id: action.id, label: action.label })),
            tag: `${message.runId}:${message.nodeId}`
        }, { workspaceRoot: this.ctx.workspaceRoot, ...this.options });
    }

    private async sendTelegram(message: FlowStudioNotifyMessage, attachments: string[], settings: FlowChannelSettings): Promise<void> {
        if (!settings.telegram) throw new Error(t('notify.telegramNotConfigured'));
        const gateway = createTelegramGateway({ token: await this.secret(settings.telegram.botSecret), chatId: settings.telegram.chatId, ...(settings.telegram.apiRoot ? { apiRoot: settings.telegram.apiRoot } : {}) });
        const buttons: FlowTelegramButton[][] = message.actions.length
            ? [message.actions.map(action => action.opens === 'url' && action.url ? { text: action.label, url: action.url } : { text: action.label, data: notifyCallbackData(action.id, message.runId) })]
            : [];
        const options = buttons.length ? { buttons } : undefined;
        const text = message.body ? `${message.title}\n\n${message.body}` : message.title;
        const [first, ...rest] = attachments;
        if (first && isImage(first) && text.length <= TELEGRAM_CAPTION_LIMIT) {
            await gateway.sendPhoto(first, text, options);
        } else {
            await gateway.sendMessage(text, options);
            if (first) rest.unshift(first);
        }
        for (const file of rest) {
            if (isImage(file)) await gateway.sendPhoto(file);
            else await gateway.sendDocument(file);
        }
    }

    private async sendEmail(message: FlowStudioNotifyMessage, attachments: string[], settings: FlowChannelSettings): Promise<void> {
        if (!settings.smtp) throw new Error(t('notify.smtpNotConfigured'));
        const to = message.email?.to || [];
        if (!to.length) throw new Error(t('notify.noRecipients'));
        const password = settings.smtp.passwordSecret ? await this.secret(settings.smtp.passwordSecret) : undefined;
        const links = message.actions.filter(action => action.opens === 'url' && action.url).map(action => `${action.label}: ${action.url}`);
        await createSmtpSender(settings.smtp, password).send({
            to,
            subject: message.title,
            text: [message.body, ...(links.length ? ['', ...links] : [])].join('\n'),
            attachments
        });
    }
}

/** What the routes show: settings with secret names and whether each secret is in the vault, never its value. */
async function describeChannels(ctx: FlowFeatureContext, settings: FlowChannelSettings): Promise<Record<string, unknown>> {
    const present = async (name?: string) => Boolean(name && await ctx.secrets.get(name).catch(() => undefined));
    return {
        telegram: settings.telegram ? { ...settings.telegram, botSecretPresent: await present(settings.telegram.botSecret) } : null,
        smtp: settings.smtp ? { ...settings.smtp, ...(settings.smtp.passwordSecret ? { passwordSecretPresent: await present(settings.smtp.passwordSecret) } : {}) } : null
    };
}

/** `GET /api/settings/channels` and `POST /api/settings/channels` (`{ telegram?, smtp? }`, `null` removes a section). */
const channelSettingsRoute: FlowRouteHandler = async ({ method, pathname, feature, sendJson, body }) => {
    if (pathname !== '/api/settings/channels' || (method !== 'GET' && method !== 'POST')) return false;
    try {
        if (method === 'GET') {
            sendJson(200, { ok: true, channels: await describeChannels(feature, await readChannelSettings(feature.workspaceRoot)) });
            return true;
        }
        const payload = await body();
        if (!payload || (payload.telegram === undefined && payload.smtp === undefined)) {
            sendJson(400, { ok: false, error: t('notify.bodyChannels') });
            return true;
        }
        const saved = await writeChannelSettings(feature.workspaceRoot, { telegram: payload.telegram, smtp: payload.smtp });
        sendJson(200, { ok: true, channels: await describeChannels(feature, saved) });
    } catch (error) {
        sendJson(400, { ok: false, error: errorText(error) });
    }
    return true;
};

/** The `notify` feature: the notify service behind the Notify block and the channel settings routes. */
export const notifyFeature: FlowFeature = {
    id: 'notify',
    messages: {
        en: {
            title: 'Notifications',
            settingsUnreadable: 'Could not read the workspace settings {file}: {detail}',
            fieldInvalid: 'The channel setting "{field}" is missing or invalid.',
            secretNameInvalid: 'The channel setting "{field}" must name a Flow secret (letters, digits, ".", "_" or "-").',
            secretMissing: 'The secret "{name}" is not in the Flow vault. Save it with: flow secrets set {name}',
            telegramNotConfigured: 'Telegram is not configured for this workspace: save the bot secret name and chat id in the channel settings.',
            smtpNotConfigured: 'Email is not configured for this workspace: save the SMTP settings in the channel settings.',
            noRecipients: 'The email has no recipients.',
            hostFailed: 'The Flow app did not accept the notification (status {status}).',
            toastFailed: 'Windows did not show the notification.',
            consoleNotice: '[Flow] {title}: {body}',
            bodyChannels: 'The body must contain "telegram" or "smtp" (null removes a section).'
        },
        'pt-BR': {
            title: 'Notificações',
            settingsUnreadable: 'Não foi possível ler as configurações do workspace {file}: {detail}',
            fieldInvalid: 'A configuração de canal "{field}" está ausente ou é inválida.',
            secretNameInvalid: 'A configuração de canal "{field}" deve nomear um segredo do Flow (letras, dígitos, ".", "_" ou "-").',
            secretMissing: 'O segredo "{name}" não está no cofre do Flow. Salve-o com: flow secrets set {name}',
            telegramNotConfigured: 'O Telegram não está configurado neste workspace: salve o nome do segredo do bot e o id do chat nas configurações de canais.',
            smtpNotConfigured: 'O e-mail não está configurado neste workspace: salve as configurações SMTP nas configurações de canais.',
            noRecipients: 'O e-mail não tem destinatários.',
            hostFailed: 'O app do Flow não aceitou a notificação (status {status}).',
            toastFailed: 'O Windows não mostrou a notificação.',
            consoleNotice: '[Flow] {title}: {body}',
            bodyChannels: 'O body deve conter "telegram" ou "smtp" (null remove uma seção).'
        }
    },
    services: ctx => ({ notify: new FlowChannelNotifyService(ctx) }),
    routes: [channelSettingsRoute]
};

export { readChannelSettings, writeChannelSettings, parseSmtpSettings, parseTelegramSettings, workspaceSettingsFile } from './settings';
export type { FlowChannelSettings, FlowSmtpSettings, FlowTelegramSettings } from './settings';
export { createTelegramGateway } from './telegram';
export type { FlowTelegramGateway, FlowTelegramButton, FlowTelegramCallback, FlowTelegramMessage, FlowTelegramHandlers } from './telegram';
export { createSmtpSender } from './smtp';
export { hostRegistryFile, isDesktopSession, postToHost, resolveHostEndpoint, sendWindowsNotification, HOST_TOKEN_HEADER } from './windows';
export type { FlowHostEndpoint, FlowHostNotification } from './windows';
