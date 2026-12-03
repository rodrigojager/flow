import { isRecord, registerMessages, t, type FlowStudioEmailTrigger } from 'flow-studio-shared';
import { triggerKey } from '../../schedule/registry';
import type { FlowEmailEventPayload, FlowTriggerEvent, FlowTriggerHost, FlowTriggerSource, FlowTriggerTarget } from '../types';
import { fetchNewMessages, markSeen, saveAttachments, type FlowMailMessage } from './email-imap';

registerMessages('triggers', {
    en: {
        'email.summary': 'From {from}: {subject}',
        'email.noPassword': 'the password secret {name} is not in the vault',
        'email.markFailed': 'could not mark messages as read: {reason}'
    },
    'pt-BR': {
        'email.summary': 'De {from}: {subject}',
        'email.noPassword': 'o segredo de senha {name} não está no cofre',
        'email.markFailed': 'não foi possível marcar mensagens como lidas: {reason}'
    }
});

/** Each enabled trigger's mailbox is checked at most this often, by the host clock. */
const CHECK_MS = 60_000;

type EmailTarget = FlowTriggerTarget<FlowStudioEmailTrigger>;
/** `target.state.cursor` of an e-mail trigger. */
interface EmailCursor {
    uidValidity: number;
    uidNext: number;
    /** False while the trigger is disabled; enabling it again takes the mailbox's `uidNext`, so present messages start nothing. */
    active: boolean;
}

const keyOf = (target: EmailTarget): string => triggerKey(target.workspaceRoot, target.graphPath, target.trigger.id);

let host: FlowTriggerHost | undefined;
/** Host-clock time of the last check per trigger key. */
const checkedAt = new Map<string, number>();
/** The last error per trigger subject, cleared by the next good check. */
const errors = new Map<string, string>();

/** The text of an error without the password: imapflow's server answer when it has one, else the message. */
function errorText(error: unknown, password: string | undefined): string {
    const record = isRecord(error) ? error : {};
    const text = typeof record.responseText === 'string' && record.responseText
        ? record.responseText
        : error instanceof Error ? error.message : String(error);
    return password ? text.split(password).join('***') : text;
}

function readCursor(target: EmailTarget): EmailCursor | undefined {
    const cursor = target.state.cursor;
    if (!isRecord(cursor) || typeof cursor.uidValidity !== 'number' || typeof cursor.uidNext !== 'number') return undefined;
    return cursor as unknown as EmailCursor;
}

function emailEvent(message: FlowMailMessage, attachments: FlowEmailEventPayload['attachments']): FlowTriggerEvent {
    const payload: FlowEmailEventPayload = {
        messageId: message.messageId,
        from: message.from,
        to: message.to,
        cc: message.cc,
        subject: message.subject,
        date: message.date,
        text: message.text,
        attachments
    };
    return { payload: { ...payload }, summary: t('triggers.email.summary', { from: message.from, subject: message.subject }) };
}

/** Reads the new matching messages of one enabled trigger, starts one run per message and keeps the cursor. */
async function checkTarget(current: FlowTriggerHost, target: EmailTarget): Promise<void> {
    const config = target.trigger.email;
    let password: string | undefined;
    try {
        password = await current.secrets.get(config.passwordSecret);
        if (!password) throw new Error(t('triggers.email.noPassword', { name: config.passwordSecret }));
        const known = readCursor(target);
        const after = known?.active ? known : {};
        const found = await fetchNewMessages(config, password, after);
        target.state.cursor = { uidValidity: found.uidValidity, uidNext: found.uidNext, active: true } satisfies EmailCursor as unknown as Record<string, unknown>;
        errors.delete(target.subject);
        const read: number[] = [];
        for (const message of found.messages) {
            const attachments = await saveAttachments(target.workspaceRoot, `${message.uidValidity}-${message.uid}`, message);
            const result = await current.fire(target, emailEvent(message, attachments));
            if (result.decision === 'ran' || result.decision === 'queued') read.push(message.uid);
        }
        if (config.markRead !== false && read.length) {
            await markSeen(config, password, read).catch(async error => {
                await current.log('error', target.subject, t('triggers.email.markFailed', { reason: errorText(error, password) }));
            });
        }
    } catch (error) {
        const reason = errorText(error, password);
        errors.set(target.subject, reason);
        await current.record(target, { decision: 'error', reason });
    }
}

/** Marks a disabled trigger's cursor inactive, so enabling it again starts from the mailbox's `uidNext`. */
function deactivate(target: EmailTarget): void {
    checkedAt.delete(keyOf(target));
    const cursor = readCursor(target);
    if (cursor) cursor.active = false;
}

/**
 * E-mail: each enabled trigger's mailbox is checked once a minute by the host clock over IMAP (imapflow, loaded on
 * first use). Messages present when the trigger is enabled start nothing; a new message that passes the `from` and
 * `subject` filters starts one run with the message in `input.event` and, when the run started or was queued, is marked
 * as read (`markRead`, default true). Errors go to the trigger's history; the next check is a minute later.
 */
export const emailSource: FlowTriggerSource<'email'> = {
    name: 'email',
    kind: 'email',
    async start(current: FlowTriggerHost) {
        host = current;
    },
    async tick(current: FlowTriggerHost, now: Date) {
        host = current;
        const targets = current.targets('email');
        const present = new Set(targets.map(keyOf));
        for (const key of checkedAt.keys()) if (!present.has(key)) checkedAt.delete(key);
        for (const target of targets) {
            if (target.trigger.enabled === false) {
                deactivate(target);
                errors.delete(target.subject);
                continue;
            }
            // While paused nothing is fetched; the check happens on the first tick after resume.
            if (current.paused()) continue;
            const key = keyOf(target);
            const last = checkedAt.get(key);
            if (last !== undefined && now.getTime() - last < CHECK_MS && now.getTime() >= last) continue;
            checkedAt.set(key, now.getTime());
            await checkTarget(current, target);
        }
    },
    async stop() {
        checkedAt.clear();
        errors.clear();
        host = undefined;
    },
    status() {
        const checking = host ? host.targets('email').filter(target => target.trigger.enabled !== false).length : 0;
        const failing = [...errors].map(([trigger, reason]) => ({ trigger, reason }));
        // A trigger's failure is that trigger's (its history); the module itself keeps running.
        return { state: 'on', checking, errors: failing, ...(failing.length ? { detail: failing.map(item => `${item.trigger}: ${item.reason}`).join('; ') } : {}) };
    }
};
