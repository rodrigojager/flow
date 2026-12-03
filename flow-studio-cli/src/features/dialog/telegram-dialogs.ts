import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
    applyQuestionAnswer, initialDialogData, processLocale, readPointer, t, toActionChoices, toQuestions, withLocale,
    type FlowDialogActionChoice, type FlowDialogQuestion, type FlowStudioDialogAnswer, type FlowStudioDialogRequest
} from 'flow-studio-shared';
import type { FlowTelegramButton, FlowTelegramCallback, FlowTelegramGateway, FlowTelegramMessage, FlowTelegramPolling } from '../notify/telegram';
import type { FlowDialogSubmitResult } from './answer';

/** A slider is asked with buttons when it has at most this many positions. */
const MAX_SLIDER_BUTTONS = 11;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

interface TelegramDialogSession {
    key: string;
    runId: string;
    nodeId: string;
    title: string;
    questions: FlowDialogQuestion[];
    actions: FlowDialogActionChoice[];
    data: Record<string, unknown>;
    /** Message id of each question's buttons, by question index. */
    buttonMessages: Map<number, number>;
    /** Question index of each force-reply message, by message id. */
    replies: Map<number, number>;
    /** Question index of each "Other…" force-reply message (its reply is a typed choice value), by message id. */
    typedReplies: Map<number, number>;
}

/** A choice question offers "Other…" unless its input turned typed values off. */
const offersOther = (question: FlowDialogQuestion): boolean => (question.kind === 'select' || question.kind === 'multiselect') && question.acceptTypedValue !== false;

export type FlowTelegramDialogSubmit = (runId: string, nodeId: string, action: string, data: Record<string, unknown>, by: string) => Promise<FlowDialogSubmitResult>;

export interface FlowTelegramDialogsOptions {
    /** Resolves the gateway of the workspace; undefined when Telegram is not configured. */
    gateway(): Promise<FlowTelegramGateway | undefined>;
    submit: FlowTelegramDialogSubmit;
    workspaceRoot: string;
    pollTimeoutSeconds?: number;
}

const sliderPositions = (question: FlowDialogQuestion): number[] => {
    if (!question.step || question.min === undefined || question.max === undefined) return [];
    const count = Math.round((question.max - question.min) / question.step) + 1;
    if (count > MAX_SLIDER_BUTTONS) return [];
    return Array.from({ length: count }, (_, index) => Number((question.min! + index * question.step!).toFixed(10)));
};

const shown = (value: unknown): string => Array.isArray(value) ? value.join(', ') : value === undefined || value === '' ? '-' : String(value);

/**
 * Telegram channel of declared dialogs (PLAN-interaction.md). One message with the title, message and text viewers,
 * then one message per field (buttons for choices, yes/no and short sliders; a forced reply for text; the default
 * value and "adjust on the computer" for date-time, file and long sliders), then the actions keyboard.
 * Button presses and replies fold into the dialog's data model; an action submits it for server validation.
 * Callback data is `<kind>:<session>:<index>[:<option>]`, well under Telegram's 64 bytes.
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
            const session: TelegramDialogSession = {
                key: randomBytes(4).toString('base64url'),
                runId: request.runId, nodeId: request.nodeId, title: request.resolved.title,
                questions: toQuestions(request.dialog), actions: toActionChoices(request.dialog), data: initialDialogData(request.dialog),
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
            for (const [index, question] of session.questions.entries()) await this.sendQuestion(gateway, session, index, question);
            await gateway.sendMessage(t('dialog.telegram.actions', { title: session.title }), {
                buttons: [session.actions.map((action, index) => ({ text: action.label, data: `a:${session.key}:${index}` }))]
            });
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

    private buttonsFor(session: TelegramDialogSession, index: number, question: FlowDialogQuestion): FlowTelegramButton[][] {
        const value = readPointer(session.data, question.pointer);
        const mark = (chosen: boolean, label: string): string => chosen ? `✓ ${label}` : label;
        if (question.kind === 'confirm') {
            return [[{ text: mark(value === true, t('dialog.telegram.yes')), data: `f:${session.key}:${index}:1` }, { text: mark(value === false, t('dialog.telegram.no')), data: `f:${session.key}:${index}:0` }]];
        }
        if (question.kind === 'select' || question.kind === 'multiselect') {
            const chosen = Array.isArray(value) ? value.map(String) : [];
            const rows: FlowTelegramButton[][] = (question.options || []).map((option, optionIndex) => [{ text: mark(chosen.includes(option.value), option.label), data: `f:${session.key}:${index}:${optionIndex}` }]);
            if (offersOther(question)) {
                const listed = new Set((question.options || []).map(option => option.value));
                const typed = chosen.filter(item => !listed.has(item));
                rows.push([{ text: mark(typed.length > 0, typed.length ? `${t('dialog.telegram.other')} (${typed.join(', ')})` : t('dialog.telegram.other')), data: `o:${session.key}:${index}` }]);
            }
            if (question.kind === 'multiselect') rows.push([{ text: t('dialog.telegram.done'), data: `d:${session.key}:${index}` }]);
            return rows;
        }
        return [sliderPositions(question).map((position, optionIndex) => ({ text: mark(value === position, String(position)), data: `f:${session.key}:${index}:${optionIndex}` }))];
    }

    private async sendQuestion(gateway: FlowTelegramGateway, session: TelegramDialogSession, index: number, question: FlowDialogQuestion): Promise<void> {
        const label = question.required ? `${question.label} *` : question.label;
        const withButtons = question.kind === 'confirm' || question.kind === 'select' || question.kind === 'multiselect' || (question.kind === 'slider' && sliderPositions(question).length > 0);
        if (withButtons) {
            const sent = await gateway.sendMessage(label, { buttons: this.buttonsFor(session, index, question) });
            session.buttonMessages.set(index, sent.messageId);
        } else if (question.kind === 'text' || question.kind === 'multiline' || question.kind === 'number') {
            const sent = await gateway.sendMessage(t('dialog.telegram.reply', { label }), { forceReply: true });
            session.replies.set(sent.messageId, index);
        } else {
            await gateway.sendMessage(t('dialog.telegram.adjustOnComputer', { label, value: shown(question.initial) }));
        }
    }

    private async onCallback(callback: FlowTelegramCallback): Promise<void> {
        const [kind, key, rawIndex, rawOption] = callback.data.split(':');
        const session = this.sessions.get(key);
        const gateway = await this.gateway();
        if (!session) {
            await gateway.answerCallback(callback.id, t('dialog.telegram.expired'));
            return;
        }
        const index = Number(rawIndex);
        if (kind === 'a') {
            const action = session.actions[index];
            if (!action) return gateway.answerCallback(callback.id);
            const by = callback.from.username ? `@${callback.from.username}` : callback.from.name;
            const result = await this.options.submit(session.runId, session.nodeId, action.id, session.data, by).catch(error => ({ status: 'conflict' as const, message: error instanceof Error ? error.message : String(error) }));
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
        const question = session.questions[index];
        if (!question) return gateway.answerCallback(callback.id);
        if (kind === 'd') {
            await gateway.answerCallback(callback.id, t('dialog.telegram.saved', { label: question.label }));
            return;
        }
        if (kind === 'o') {
            if (!offersOther(question)) return gateway.answerCallback(callback.id);
            await gateway.answerCallback(callback.id);
            const sent = await gateway.sendMessage(t('dialog.telegram.otherReply', { label: question.label }), { forceReply: true });
            session.typedReplies.set(sent.messageId, index);
            return;
        }
        const option = Number(rawOption);
        if (question.kind === 'confirm') session.data = applyQuestionAnswer(session.data, question, option === 1);
        else if (question.kind === 'select') session.data = applyQuestionAnswer(session.data, question, question.options?.[option]?.value);
        else if (question.kind === 'multiselect') {
            const value = question.options?.[option]?.value;
            const current = readPointer(session.data, question.pointer);
            const chosen = Array.isArray(current) ? current.map(String) : [];
            const next = value === undefined ? chosen : chosen.includes(value) ? chosen.filter(item => item !== value) : [...chosen, value];
            session.data = applyQuestionAnswer(session.data, question, next);
        } else if (question.kind === 'slider') session.data = applyQuestionAnswer(session.data, question, sliderPositions(question)[option]);
        await gateway.answerCallback(callback.id, t('dialog.telegram.saved', { label: question.label }));
        const messageId = session.buttonMessages.get(index) ?? callback.messageId;
        if (messageId !== undefined) await gateway.editButtons(messageId, this.buttonsFor(session, index, question)).catch(() => undefined);
    }

    private async onMessage(message: FlowTelegramMessage): Promise<void> {
        if (message.replyToMessageId === undefined) return;
        for (const session of this.sessions.values()) {
            const typedIndex = session.typedReplies.get(message.replyToMessageId);
            if (typedIndex !== undefined) {
                await this.applyTypedValue(session, typedIndex, message.text.trim());
                return;
            }
            const index = session.replies.get(message.replyToMessageId);
            if (index === undefined) continue;
            const question = session.questions[index];
            session.data = applyQuestionAnswer(session.data, question, question.kind === 'number' ? message.text.trim() : message.text);
            const gateway = await this.gateway();
            await gateway.sendMessage(t('dialog.telegram.saved', { label: question.label }));
            return;
        }
    }

    /**
     * The reply to "Other…" becomes a typed value of a choice question: it replaces a single choice, it is added to a
     * multiple choice (replacing an earlier typed value). The server checks it when an action submits the answer.
     */
    private async applyTypedValue(session: TelegramDialogSession, index: number, text: string): Promise<void> {
        const question = session.questions[index];
        const listed = new Set((question.options || []).map(option => option.value));
        if (question.kind === 'select') session.data = applyQuestionAnswer(session.data, question, [text]);
        else {
            const current = readPointer(session.data, question.pointer);
            const chosen = (Array.isArray(current) ? current.map(String) : []).filter(item => listed.has(item));
            session.data = applyQuestionAnswer(session.data, question, [...chosen, text]);
        }
        const gateway = await this.gateway();
        await gateway.sendMessage(t('dialog.telegram.saved', { label: question.label }));
        const messageId = session.buttonMessages.get(index);
        if (messageId !== undefined) await gateway.editButtons(messageId, this.buttonsFor(session, index, question)).catch(() => undefined);
    }
}
