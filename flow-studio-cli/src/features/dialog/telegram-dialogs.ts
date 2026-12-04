import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Lang, Script, ScriptStep } from '@jgenui/core';
import type { TelegramPayload } from '@jgenui/text';
import { processLocale, t, withLocale, type FlowStudioDialogAnswer, type FlowStudioDialogRequest } from 'flow-studio-shared';
import { jgenuiText } from '../../jgenui';
import type { FlowTelegramButton, FlowTelegramCallback, FlowTelegramGateway, FlowTelegramMessage, FlowTelegramPolling } from '../notify/telegram';
import type { FlowDialogSubmitResult } from './answer';
import { dialogScript } from './terminal';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

type AskStep = Extract<ScriptStep, { kind: 'ask' }>;

interface TelegramDialogSession {
    key: string;
    runId: string;
    nodeId: string;
    title: string;
    lang: Lang;
    script: Script;
    /** The value of each answered step, by step id; unanswered steps keep their default. */
    values: Record<string, unknown>;
    /** Message id of each step's buttons, by step index. */
    buttonMessages: Map<number, number>;
    /** Step index of each force-reply message, by message id. */
    replies: Map<number, number>;
    /** Step index of each "Other…" force-reply message (its reply is a typed choice value), by message id. */
    typedReplies: Map<number, number>;
}

export type FlowTelegramDialogSubmit = (runId: string, nodeId: string, action: string, data: Record<string, unknown>, by: string) => Promise<FlowDialogSubmitResult>;

export interface FlowTelegramDialogsOptions {
    /** Resolves the gateway of the workspace; undefined when Telegram is not configured. */
    gateway(): Promise<FlowTelegramGateway | undefined>;
    submit: FlowTelegramDialogSubmit;
    workspaceRoot: string;
    pollTimeoutSeconds?: number;
}

const isAsk = (step: ScriptStep | undefined): step is AskStep => step?.kind === 'ask';

/**
 * jgenui's callback data (`o:<step id>:<index>`, `y:<step id>:<0|1>`, `t:<step id>`, `n:<step id>`, `a:<index>`) as
 * Flow's `<kind>:<session>:<step index>[:<index>]`: short whatever the step ids, and it names the dialog it belongs to.
 */
function flowCallbackData(data: string, session: string, stepIndex: number): string {
    const parts = data.split(':');
    const kind = parts[0];
    const index = kind === 'a' ? parts[1] : kind === 'o' || kind === 'y' ? parts[parts.length - 1] : undefined;
    return [kind, session, String(stepIndex), ...(index !== undefined ? [index] : [])].join(':');
}

/** The inline keyboard of a payload, its callback data rewritten; undefined when the payload has none. */
function keyboardOf(payload: TelegramPayload, session: string, stepIndex: number): FlowTelegramButton[][] | undefined {
    const markup = payload.reply_markup;
    if (!markup || !('inline_keyboard' in markup)) return undefined;
    return markup.inline_keyboard.map(row => row.map(button => ({ text: button.text, data: flowCallbackData(button.callback_data, session, stepIndex) })));
}

/**
 * Telegram channel of dialogs (PLAN-interaction.md) on jgenui's text channel. One message with the title, message and
 * text viewers, then each step of the dialog's script as `formatTelegram` payloads: buttons for choices, yes or no and
 * short sliders, a forced reply for typed answers, "Other…" (callback kind `t`) asking for a typed value with
 * `formatTelegramTyped`, and the actions keyboard. Presses and replies (read with `parseReply` and `parseTypedValue`)
 * fold into the step values; an action submits the answer `collectAnswer` builds, which the server validates.
 * The chat keeps the server's language.
 */
export class FlowTelegramDialogs {
    private readonly sessions = new Map<string, TelegramDialogSession>();
    private gatewayValue?: FlowTelegramGateway;
    private polling?: Promise<FlowTelegramPolling | undefined>;

    constructor(private readonly options: FlowTelegramDialogsOptions) {}

    /** Sends the dialog and starts listening for answers. */
    async announce(request: FlowStudioDialogRequest): Promise<void> {
        // A run's request language never reaches the chat: Telegram keeps the server's language.
        return withLocale(processLocale(), async () => {
            const gateway = await this.gateway();
            for (const session of this.sessions.values()) if (session.runId === request.runId && session.nodeId === request.nodeId) this.sessions.delete(session.key);
            const lang = processLocale();
            const session: TelegramDialogSession = {
                key: randomBytes(4).toString('base64url'),
                runId: request.runId, nodeId: request.nodeId, title: request.resolved.title, lang,
                script: dialogScript(request.dialog, lang), values: {},
                buttonMessages: new Map(), replies: new Map(), typedReplies: new Map()
            };
            this.sessions.set(session.key, session);
            await this.ensurePolling();
            await gateway.sendMessage(this.introText(request));
            for (const viewer of request.resolved.show) {
                const file = viewer.url && !/^https?:/i.test(viewer.url) && 'path' in viewer && typeof viewer.path === 'string' ? path.resolve(this.options.workspaceRoot, viewer.path) : undefined;
                if (file && (viewer.kind === 'image' || viewer.kind === 'chart') && IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()) && await fs.stat(file).then(stat => stat.isFile(), () => false)) {
                    await gateway.sendPhoto(file, viewer.title);
                }
            }
            // The intro above carries the title and message; the script starts after them.
            for (let index = 0; index < session.script.steps.length; index += 1) await this.sendStep(gateway, session, index);
        });
    }

    /** Tells the chat that the dialog was answered elsewhere and forgets it. */
    async closed(runId: string, nodeId: string, answer: FlowStudioDialogAnswer): Promise<void> {
        // Telegram keeps the server's language, whichever request answered the dialog.
        return withLocale(processLocale(), async () => {
            const matching = [...this.sessions.values()].filter(session => session.runId === runId && session.nodeId === nodeId);
            for (const session of matching) this.sessions.delete(session.key);
            if (!matching.length || answer.channel === 'telegram') return;
            const gateway = await this.gateway().catch(() => undefined);
            await gateway?.sendMessage(t('dialog.telegram.closed', { title: matching[0].title, by: answer.by, channel: answer.channel, action: answer.action })).catch(() => undefined);
        });
    }

    async stop(): Promise<void> {
        const polling = await this.polling?.catch(() => undefined);
        this.polling = undefined;
        await polling?.stop();
    }

    private async gateway(): Promise<FlowTelegramGateway> {
        this.gatewayValue ??= await this.options.gateway();
        if (!this.gatewayValue) throw new Error(t('dialog.telegram.notConfigured'));
        return this.gatewayValue;
    }

    private async ensurePolling(): Promise<void> {
        this.polling ??= this.gateway().then(gateway => gateway.startPolling({
            onCallback: callback => this.onCallback(callback),
            onMessage: message => this.onMessage(message)
        }, { timeoutSeconds: this.options.pollTimeoutSeconds ?? 30 }));
        await this.polling;
    }

    private introText(request: FlowStudioDialogRequest): string {
        const lines = [request.resolved.title];
        if (request.resolved.message) lines.push('', request.resolved.message);
        for (const viewer of request.resolved.show) {
            if (typeof viewer.text === 'string' && viewer.text) lines.push('', ...(viewer.title ? [viewer.title] : []), viewer.text);
            else lines.push('', t('dialog.telegram.onComputer', { what: viewer.title || viewer.kind }));
        }
        return lines.join('\n');
    }

    /** The value of a step so far: what was answered, else the step's default. */
    private valueOf(session: TelegramDialogSession, step: AskStep): unknown {
        return Object.prototype.hasOwnProperty.call(session.values, step.id) ? session.values[step.id] : step.default;
    }

    /** Sends one step as its payloads; buttons and forced replies are remembered for the presses and replies to come. */
    private async sendStep(gateway: FlowTelegramGateway, session: TelegramDialogSession, index: number): Promise<void> {
        const step = session.script.steps[index];
        const selected = isAsk(step) ? this.valueOf(session, step) : undefined;
        for (const payload of jgenuiText().formatTelegram(step, selected, { lang: session.lang })) {
            const buttons = keyboardOf(payload, session.key, index);
            const forceReply = Boolean(payload.reply_markup && 'force_reply' in payload.reply_markup);
            const sent = await gateway.sendMessage(payload.text, { html: true, ...(buttons ? { buttons } : {}), ...(forceReply ? { forceReply } : {}) });
            if (buttons) session.buttonMessages.set(index, sent.messageId);
            if (forceReply) session.replies.set(sent.messageId, index);
        }
    }

    /** Redraws a step's buttons after a press, with the chosen ones marked. */
    private async redraw(gateway: FlowTelegramGateway, session: TelegramDialogSession, index: number, fallbackMessageId?: number): Promise<void> {
        const step = session.script.steps[index];
        if (!isAsk(step)) return;
        const messageId = session.buttonMessages.get(index) ?? fallbackMessageId;
        const payload = jgenuiText().formatTelegram(step, this.valueOf(session, step), { lang: session.lang }).at(-1);
        const buttons = payload ? keyboardOf(payload, session.key, index) : undefined;
        if (messageId !== undefined && buttons) await gateway.editButtons(messageId, buttons).catch(() => undefined);
    }

    private async onCallback(callback: FlowTelegramCallback): Promise<void> {
        const [kind, key, rawStep, rawIndex] = callback.data.split(':');
        const session = this.sessions.get(key);
        const gateway = await this.gateway();
        if (!session) {
            await gateway.answerCallback(callback.id, t('dialog.telegram.expired'));
            return;
        }
        const index = Number(rawStep);
        const step = session.script.steps[index];
        const option = Number(rawIndex);
        if (kind === 'a') {
            const action = step?.kind === 'actions' ? step.actions[option] : undefined;
            if (!action) return gateway.answerCallback(callback.id);
            const by = callback.from.username ? `@${callback.from.username}` : callback.from.name;
            const answer = jgenuiText().collectAnswer(session.script, session.values, action.id);
            const result = await this.options.submit(session.runId, session.nodeId, action.id, answer.data, by).catch(error => ({ status: 'conflict' as const, message: error instanceof Error ? error.message : String(error) }));
            if (result.status === 'accepted') {
                this.sessions.delete(session.key);
                await gateway.answerCallback(callback.id, t('dialog.telegram.recorded', { action: action.label }));
                await gateway.sendMessage(t('dialog.telegram.recorded', { action: action.label }));
            } else if (result.status === 'invalid') {
                await gateway.answerCallback(callback.id, t('dialog.telegram.invalid'));
                await gateway.sendMessage([t('dialog.telegram.invalid'), ...result.errors.map(error => `- ${error.message}`)].join('\n'));
            } else {
                this.sessions.delete(session.key);
                await gateway.answerCallback(callback.id, result.message);
            }
            return;
        }
        if (!isAsk(step)) return gateway.answerCallback(callback.id);
        if (kind === 'n') {
            await gateway.answerCallback(callback.id, t('dialog.telegram.saved', { label: step.label }));
            return;
        }
        if (kind === 't') {
            if (step.acceptTypedValue === false) return gateway.answerCallback(callback.id);
            await gateway.answerCallback(callback.id);
            await this.askTyped(gateway, session, index);
            return;
        }
        if (kind === 'y') session.values[step.id] = option === 1;
        else if (kind === 'o') {
            const value = step.options?.[option]?.value;
            if (value === undefined) return gateway.answerCallback(callback.id);
            if (step.type === 'many') {
                const current = this.valueOf(session, step);
                const chosen = Array.isArray(current) ? current.map(String) : [];
                session.values[step.id] = chosen.includes(value) ? chosen.filter(item => item !== value) : [...chosen, value];
            } else if (step.type === 'number') session.values[step.id] = Number(value);
            else session.values[step.id] = [value];
        } else return gateway.answerCallback(callback.id);
        await gateway.answerCallback(callback.id, t('dialog.telegram.saved', { label: step.label }));
        await this.redraw(gateway, session, index, callback.messageId);
    }

    /** "Other…": a forced reply whose answer is the person's own value for a choice. */
    private async askTyped(gateway: FlowTelegramGateway, session: TelegramDialogSession, index: number): Promise<void> {
        const payload = jgenuiText().formatTelegramTyped(session.script.steps[index], { lang: session.lang });
        const sent = await gateway.sendMessage(payload.text, { html: true, forceReply: true });
        session.typedReplies.set(sent.messageId, index);
    }

    private async onMessage(message: FlowTelegramMessage): Promise<void> {
        if (message.replyToMessageId === undefined) return;
        for (const session of this.sessions.values()) {
            const typedIndex = session.typedReplies.get(message.replyToMessageId);
            const index = typedIndex ?? session.replies.get(message.replyToMessageId);
            if (index === undefined) continue;
            const step = session.script.steps[index];
            if (!isAsk(step)) return;
            const gateway = await this.gateway();
            const options = { lang: session.lang };
            const reply = typedIndex !== undefined
                ? jgenuiText().parseTypedValue(step, message.text, this.valueOf(session, step), options)
                : jgenuiText().parseReply(step, message.text, options);
            if (!reply.ok) {
                await gateway.sendMessage(reply.message);
                if (typedIndex !== undefined) await this.askTyped(gateway, session, index);
                else await this.sendStep(gateway, session, index);
                return;
            }
            if (reply.askTyped) {
                session.values[step.id] = reply.value;
                await this.askTyped(gateway, session, index);
                return;
            }
            session.values[step.id] = reply.value;
            await gateway.sendMessage(t('dialog.telegram.saved', { label: step.label }));
            if (typedIndex !== undefined) await this.redraw(gateway, session, index);
            return;
        }
    }
}
