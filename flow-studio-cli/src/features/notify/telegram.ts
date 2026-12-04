import { createHash } from 'node:crypto';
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
    /** The text is Telegram HTML (dialog steps formatted by jgenui's text channel); otherwise plain text. */
    html?: boolean;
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
    /**
     * Long polling through the one poller of the bot in this process; updates from other chats are dropped before any
     * handler runs. `fallbackCallbacks`: button presses reach these handlers only when no other subscriber of the chat
     * takes them (the daemon's command source answering presses on dialogs it does not hold).
     */
    startPolling(handlers: FlowTelegramHandlers, options?: { timeoutSeconds?: number; fallbackCallbacks?: boolean }): Promise<FlowTelegramPolling>;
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
 * Telegram gateway on grammY. Messages are sent as plain text (no parse mode, so nothing needs escaping) unless
 * `html` says the text is already Telegram HTML;
 * `apiRoot` points grammY at another Bot API server (tests use a local fake).
 */
export function createTelegramGateway(settings: FlowTelegramGatewaySettings): FlowTelegramGateway {
    const { Bot, InputFile } = grammy();
    const bot = new Bot(settings.token, settings.apiRoot ? { client: { apiRoot: settings.apiRoot } } : undefined);
    const chatId = settings.chatId;
    return {
        async sendMessage(text, options) {
            const sent = await bot.api.sendMessage(chatId, truncateText(text, TELEGRAM_TEXT_LIMIT), { ...replyMarkup(options), ...(options?.html ? { parse_mode: 'HTML' as const } : {}) });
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
        startPolling(handlers, options) {
            return subscribe(settings, { chatId, handlers, fallback: options?.fallbackCallbacks === true }, options?.timeoutSeconds ?? 30);
        }
    };
}

interface FlowTelegramSubscriber {
    chatId: string;
    handlers: FlowTelegramHandlers;
    /** Gets the callbacks of its chat only when no other subscriber of that chat takes callbacks. */
    fallback: boolean;
}

/** Re-check of the daemon's ownership of a bot by a process that is not the daemon. */
const OWNER_CHECK_MS = 60_000;
/** How long the ownership check waits for the daemon's answer. */
const OWNER_REQUEST_MS = 2_000;
/** How long a poll loop that died waits before it starts again. */
const POLL_RESTART_DELAY_MS = 30_000;

let ownsPolling = false;
const pollers = new Map<string, FlowTelegramPoller>();

/** The daemon process owns every bot it polls: other processes leave those bots to it. Called by the daemon's Telegram source. */
export function claimTelegramPolling(): void {
    ownsPolling = true;
}

/** The id of a bot (token and API root) as other processes compare it; a hash, never the token. */
export function telegramBotId(settings: { token: string; apiRoot?: string }): string {
    return createHash('sha256').update(`${settings.apiRoot ?? ''}\n${settings.token}`).digest('hex').slice(0, 16);
}

/** The ids of the bots this process is polling right now. */
export function telegramPollingBots(): string[] {
    return [...pollers.values()].filter(poller => poller.polling).map(poller => poller.id);
}

function ownerCheckMs(): number {
    const override = Number(process.env.FLOW_TELEGRAM_OWNER_CHECK_MS);
    return process.env.FLOW_TEST_HOOKS === '1' && override > 0 ? override : OWNER_CHECK_MS;
}

/** True when another process, the running daemon, polls this bot. */
async function daemonPolls(botId: string): Promise<boolean> {
    if (ownsPolling) return false;
    const { daemonRequest, readControlInfo } = await import('../schedule/control');
    const info = await readControlInfo();
    if (!info || info.pid === process.pid) return false;
    const answer = await daemonRequest('GET', '/status', undefined, OWNER_REQUEST_MS);
    const modules = answer?.payload.modules as Record<string, { bots?: unknown }> | undefined;
    const bots = modules?.telegram?.bots;
    return Array.isArray(bots) && bots.includes(botId);
}

async function subscribe(settings: FlowTelegramGatewaySettings, subscriber: FlowTelegramSubscriber, timeoutSeconds: number): Promise<FlowTelegramPolling> {
    const id = telegramBotId(settings);
    let poller = pollers.get(id);
    if (!poller) pollers.set(id, poller = new FlowTelegramPoller(id, settings, timeoutSeconds));
    await poller.add(subscriber);
    const owner = poller;
    return { stop: () => owner.remove(subscriber) };
}

/**
 * One long-polling loop per bot (token and API root) per process, fanning updates out to every subscriber, each
 * filtered by its chat (Telegram allows one `getUpdates` per bot at a time). A process that is not the daemon does
 * not poll a bot the running daemon polls, and checks again every minute.
 */
class FlowTelegramPoller {
    private readonly subscribers = new Set<FlowTelegramSubscriber>();
    private bot?: Grammy.Bot;
    private running?: Promise<void>;
    private timer?: NodeJS.Timeout;
    private queue: Promise<void> = Promise.resolve();

    constructor(readonly id: string, private readonly settings: FlowTelegramGatewaySettings, private readonly timeoutSeconds: number) {}

    get polling(): boolean {
        return this.bot !== undefined;
    }

    /** Adds the subscriber; a bot that cannot start (a bad token) removes it again and throws. */
    async add(subscriber: FlowTelegramSubscriber): Promise<void> {
        this.subscribers.add(subscriber);
        try {
            await this.reconcile(true);
        } catch (error) {
            await this.remove(subscriber);
            throw error;
        }
        if (!ownsPolling && !this.timer) {
            this.timer = setInterval(() => void this.reconcile(false).catch(() => undefined), ownerCheckMs());
            this.timer.unref();
        }
    }

    async remove(subscriber: FlowTelegramSubscriber): Promise<void> {
        this.subscribers.delete(subscriber);
        if (this.subscribers.size) return;
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        // The idle poller stays in the map, so a later subscriber reuses it once this stop is done.
        await this.reconcile(false);
    }

    /** Starts or stops the loop: it runs while there are subscribers and the daemon does not poll this bot. */
    private reconcile(throwOnStart: boolean): Promise<void> {
        const next = this.queue.then(async () => {
            const wanted = this.subscribers.size > 0 && !await daemonPolls(this.id).catch(() => false);
            if (wanted && !this.bot) await this.start().catch(error => { if (throwOnStart) throw error; });
            else if (!wanted && this.bot) await this.stop();
        });
        this.queue = next.catch(() => undefined);
        return next;
    }

    private async start(): Promise<void> {
        const { Bot } = grammy();
        const bot = new Bot(this.settings.token, this.settings.apiRoot ? { client: { apiRoot: this.settings.apiRoot } } : undefined);
        bot.on('callback_query:data', async ctx => {
            const chat = ctx.callbackQuery.message?.chat.id;
            if (chat === undefined) return;
            await this.dispatchCallback(String(chat), {
                id: ctx.callbackQuery.id, data: ctx.callbackQuery.data,
                ...(ctx.callbackQuery.message ? { messageId: ctx.callbackQuery.message.message_id } : {}),
                from: person(ctx.from)
            });
        });
        bot.on('message:text', async ctx => {
            if (!ctx.from) return;
            const message: FlowTelegramMessage = {
                messageId: ctx.message.message_id, text: ctx.message.text,
                ...(ctx.message.reply_to_message ? { replyToMessageId: ctx.message.reply_to_message.message_id } : {}),
                from: person(ctx.from)
            };
            for (const subscriber of [...this.subscribers]) {
                if (subscriber.chatId === String(ctx.chat.id)) await Promise.resolve(subscriber.handlers.onMessage?.(message)).catch(() => undefined);
            }
        });
        bot.catch(() => undefined);
        await bot.init();
        this.bot = bot;
        this.running = bot.start({ timeout: this.timeoutSeconds }).catch(() => {
            // The loop died (a 409 when another program polls the same bot): forget it and try again later,
            // so the bot is never reported as polled while nobody polls it.
            if (this.bot !== bot) return;
            this.bot = undefined;
            setTimeout(() => void this.reconcile(false).catch(() => undefined), POLL_RESTART_DELAY_MS).unref();
        });
    }

    private async stop(): Promise<void> {
        const bot = this.bot;
        this.bot = undefined;
        if (bot?.isRunning()) await bot.stop().catch(() => undefined);
        await this.running;
        this.running = undefined;
    }

    private async dispatchCallback(chatId: string, callback: FlowTelegramCallback): Promise<void> {
        const ofChat = [...this.subscribers].filter(subscriber => subscriber.chatId === chatId && subscriber.handlers.onCallback);
        const primary = ofChat.filter(subscriber => !subscriber.fallback);
        for (const subscriber of primary.length ? primary : ofChat) {
            await Promise.resolve(subscriber.handlers.onCallback?.(callback)).catch(() => undefined);
        }
    }
}
