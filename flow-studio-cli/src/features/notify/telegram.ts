import path from 'node:path';
import type * as Grammy from 'grammy';

/** grammY, loaded when a gateway is created or a keyboard built, so that starting the CLI does not load it. */
function grammy(): typeof Grammy {
    return require('grammy') as typeof Grammy;
}

/** One inline button: `data` answers through a callback query, `url` opens a link. */
export type FlowTelegramButton = { text: string; data: string } | { text: string; url: string };

export interface FlowTelegramSendOptions {
    /** Rows of inline buttons. */
    buttons?: FlowTelegramButton[][];
    /** Asks the user to reply to this message (used by dialog text fields). */
    forceReply?: boolean;
}

export interface FlowTelegramCallback {
    id: string;
    data: string;
    messageId?: number;
    from: { id: number; username?: string; name: string };
}

export interface FlowTelegramMessage {
    messageId: number;
    text: string;
    replyToMessageId?: number;
    from: { id: number; username?: string; name: string };
}

export interface FlowTelegramHandlers {
    onCallback?(callback: FlowTelegramCallback): Promise<void> | void;
    onMessage?(message: FlowTelegramMessage): Promise<void> | void;
}

export interface FlowTelegramPolling {
    stop(): Promise<void>;
}

export interface FlowTelegramGateway {
    sendMessage(text: string, options?: FlowTelegramSendOptions): Promise<{ messageId: number }>;
    sendPhoto(file: string, caption?: string, options?: FlowTelegramSendOptions): Promise<{ messageId: number }>;
    sendDocument(file: string, caption?: string, options?: FlowTelegramSendOptions): Promise<{ messageId: number }>;
    answerCallback(callbackId: string, text?: string): Promise<void>;
    editButtons(messageId: number, buttons: FlowTelegramButton[][]): Promise<void>;
    /** Long polling; updates from other chats are dropped before any handler runs. */
    startPolling(handlers: FlowTelegramHandlers, options?: { timeoutSeconds?: number }): Promise<FlowTelegramPolling>;
}

/** Resolved settings: the token comes from the vault, never from settings.json. */
export interface FlowTelegramGatewaySettings {
    token: string;
    chatId: string;
    apiRoot?: string;
}

/** Telegram limits: 4096 characters per message, 1024 per caption, 64 bytes per callback data. */
export const TELEGRAM_TEXT_LIMIT = 4096;
export const TELEGRAM_CAPTION_LIMIT = 1024;
export const TELEGRAM_CALLBACK_DATA_BYTES = 64;

export function truncateText(value: string, limit: number): string {
    return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function keyboardOf(buttons: FlowTelegramButton[][]): Grammy.InlineKeyboard {
    const keyboard = new (grammy().InlineKeyboard)();
    buttons.forEach((row, index) => {
        if (index > 0) keyboard.row();
        for (const button of row) {
            if ('url' in button) keyboard.url(button.text, button.url);
            else keyboard.text(button.text, Buffer.from(button.data).subarray(0, TELEGRAM_CALLBACK_DATA_BYTES).toString());
        }
    });
    return keyboard;
}

function replyMarkup(options?: FlowTelegramSendOptions): { reply_markup?: Grammy.InlineKeyboard | { force_reply: true } } {
    if (options?.buttons?.length) return { reply_markup: keyboardOf(options.buttons) };
    if (options?.forceReply) return { reply_markup: { force_reply: true } };
    return {};
}

function person(from: { id: number; username?: string; first_name: string; last_name?: string }): FlowTelegramCallback['from'] {
    return { id: from.id, ...(from.username ? { username: from.username } : {}), name: [from.first_name, from.last_name].filter(Boolean).join(' ') };
}

/**
 * Telegram gateway on grammY. Messages are sent as plain text (no parse mode, so nothing needs escaping);
 * `apiRoot` points grammY at another Bot API server (tests use a local fake).
 */
export function createTelegramGateway(settings: FlowTelegramGatewaySettings): FlowTelegramGateway {
    const { Bot, InputFile } = grammy();
    const bot = new Bot(settings.token, settings.apiRoot ? { client: { apiRoot: settings.apiRoot } } : undefined);
    const chatId = settings.chatId;
    const sameChat = (id: number | string | undefined): boolean => id !== undefined && String(id) === chatId;
    return {
        async sendMessage(text, options) {
            const sent = await bot.api.sendMessage(chatId, truncateText(text, TELEGRAM_TEXT_LIMIT), replyMarkup(options));
            return { messageId: sent.message_id };
        },
        async sendPhoto(file, caption, options) {
            const sent = await bot.api.sendPhoto(chatId, new InputFile(file, path.basename(file)), {
                ...(caption ? { caption: truncateText(caption, TELEGRAM_CAPTION_LIMIT) } : {}), ...replyMarkup(options)
            });
            return { messageId: sent.message_id };
        },
        async sendDocument(file, caption, options) {
            const sent = await bot.api.sendDocument(chatId, new InputFile(file, path.basename(file)), {
                ...(caption ? { caption: truncateText(caption, TELEGRAM_CAPTION_LIMIT) } : {}), ...replyMarkup(options)
            });
            return { messageId: sent.message_id };
        },
        async answerCallback(callbackId, text) {
            await bot.api.answerCallbackQuery(callbackId, text ? { text } : undefined);
        },
        async editButtons(messageId, buttons) {
            await bot.api.editMessageReplyMarkup(chatId, messageId, { reply_markup: keyboardOf(buttons) });
        },
        async startPolling(handlers, options) {
            bot.on('callback_query:data', async ctx => {
                if (!sameChat(ctx.callbackQuery.message?.chat.id)) return;
                await handlers.onCallback?.({
                    id: ctx.callbackQuery.id, data: ctx.callbackQuery.data,
                    ...(ctx.callbackQuery.message ? { messageId: ctx.callbackQuery.message.message_id } : {}),
                    from: person(ctx.from)
                });
            });
            bot.on('message:text', async ctx => {
                if (!sameChat(ctx.chat.id) || !ctx.from) return;
                await handlers.onMessage?.({
                    messageId: ctx.message.message_id, text: ctx.message.text,
                    ...(ctx.message.reply_to_message ? { replyToMessageId: ctx.message.reply_to_message.message_id } : {}),
                    from: person(ctx.from)
                });
            });
            bot.catch(() => undefined);
            await bot.init();
            const running = bot.start({ timeout: options?.timeoutSeconds ?? 30 }).catch(() => undefined);
            return {
                async stop() {
                    if (bot.isRunning()) await bot.stop();
                    await running;
                }
            };
        }
    };
}
