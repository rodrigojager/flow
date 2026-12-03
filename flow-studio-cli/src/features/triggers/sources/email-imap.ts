import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FlowStudioEmailTriggerConfig } from 'flow-studio-shared';
import type * as ImapFlowModule from 'imapflow';
import type { FlowEmailEventPayload } from '../types';

/** imapflow is loaded when a mailbox is first checked, so that starting the CLI does not load it. */
function imapflow(): typeof ImapFlowModule {
    return require('imapflow') as typeof ImapFlowModule;
}

/** One attachment as it came from the server, decoded. */
export interface FlowMailAttachment { name: string; contentType: string; content: Buffer }

/** A new message that passed the trigger's filters, with its plain text and attachments. */
export interface FlowMailMessage {
    uid: number;
    uidValidity: number;
    messageId: string;
    from: string;
    to: string[];
    cc: string[];
    subject: string;
    date: string;
    text: string;
    attachments: FlowMailAttachment[];
}

type MailStructure = ImapFlowModule.MessageStructureObject;
type MailAddress = ImapFlowModule.MessageAddressObject;

/** Larger attachments are cut by the server read; a trigger is no place for big files. */
const MAX_PART_BYTES = 25 * 1024 * 1024;

const lower = (value: string | undefined): string => (value || '').toLowerCase();
const address = (item: MailAddress): string => item.name && item.address ? `${item.name} <${item.address}>` : item.address || item.name || '';
const addresses = (items: MailAddress[] | undefined): string[] => (items || []).map(address).filter(Boolean);
const matches = (value: string, filter: string | undefined): boolean => !filter || lower(value).includes(lower(filter));

function isoDate(value: Date | string | undefined): string {
    const date = value instanceof Date ? value : value ? new Date(value) : undefined;
    return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
}

async function connect(config: FlowStudioEmailTriggerConfig, password: string): Promise<ImapFlowModule.ImapFlow> {
    const { ImapFlow } = imapflow();
    const client = new ImapFlow({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.user, pass: password },
        logger: false,
        disableAutoIdle: true,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 60_000
    });
    // A dropped socket also surfaces as the failure of the pending command; the event alone must not end the daemon.
    client.on('error', () => undefined);
    await client.connect();
    return client;
}

async function close(client: ImapFlowModule.ImapFlow): Promise<void> {
    await client.logout().catch(() => client.close());
}

async function readAll(stream: Readable): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks);
}

/** The leaf parts of a body structure; a single-part message is its own leaf, part `1`. */
function leaves(node: MailStructure): MailStructure[] {
    if (node.childNodes?.length) return node.childNodes.flatMap(leaves);
    return [{ ...node, part: node.part || '1' }];
}

const fileNameOf = (node: MailStructure): string | undefined => node.dispositionParameters?.filename || node.parameters?.name;
const isAttachment = (node: MailStructure): boolean => lower(node.disposition) === 'attachment' || (Boolean(fileNameOf(node)) && !lower(node.type).startsWith('text/'));

/** Plain text of an HTML body: tags, scripts and styles removed, common entities decoded, whitespace tidied. */
export function htmlToText(html: string): string {
    return html
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

async function download(client: ImapFlowModule.ImapFlow, uid: number, part: string): Promise<{ content: Buffer; filename?: string; contentType?: string } | undefined> {
    const result = await client.download(String(uid), part, { uid: true, maxBytes: MAX_PART_BYTES });
    if (!result.content) return undefined;
    return { content: await readAll(result.content), filename: result.meta.filename || undefined, contentType: result.meta.contentType };
}

async function readMessage(client: ImapFlowModule.ImapFlow, message: ImapFlowModule.FetchMessageObject, uidValidity: number): Promise<FlowMailMessage> {
    const envelope = message.envelope || {};
    const parts = message.bodyStructure ? leaves(message.bodyStructure) : [];
    const plain = parts.find(node => lower(node.type) === 'text/plain' && !isAttachment(node));
    const html = parts.find(node => lower(node.type) === 'text/html' && !isAttachment(node));
    let text = '';
    if (plain) text = (await download(client, message.uid, plain.part!))?.content.toString('utf8') || '';
    else if (html) text = htmlToText((await download(client, message.uid, html.part!))?.content.toString('utf8') || '');
    const attachments: FlowMailAttachment[] = [];
    for (const node of parts.filter(isAttachment)) {
        const body = await download(client, message.uid, node.part!);
        if (!body) continue;
        attachments.push({ name: body.filename || fileNameOf(node) || `attachment-${node.part}`, contentType: lower(node.type) || body.contentType || 'application/octet-stream', content: body.content });
    }
    return {
        uid: message.uid,
        uidValidity,
        messageId: envelope.messageId || '',
        from: addresses(envelope.from)[0] || '',
        to: addresses(envelope.to),
        cc: addresses(envelope.cc),
        subject: envelope.subject || '',
        date: isoDate(envelope.date) || isoDate(message.internalDate),
        text,
        attachments
    };
}

/**
 * The messages of the trigger's mailbox with a UID at or above `after.uidNext` that pass the `from` and `subject`
 * filters, read without changing their flags. Without a cursor, or when the mailbox's UIDVALIDITY changed, nothing is
 * returned and the answer carries the mailbox's current `uidNext`: the messages present start nothing.
 */
export async function fetchNewMessages(config: FlowStudioEmailTriggerConfig, password: string, after: { uidValidity?: number; uidNext?: number }): Promise<{ uidValidity: number; uidNext: number; messages: FlowMailMessage[] }> {
    const client = await connect(config, password);
    try {
        const lock = await client.getMailboxLock(config.mailbox || 'INBOX', { readOnly: true });
        try {
            const mailbox = client.mailbox;
            if (!mailbox) throw new Error(`mailbox not open: ${config.mailbox || 'INBOX'}`);
            const uidValidity = Number(mailbox.uidValidity);
            const uidNext = mailbox.uidNext;
            const from = after.uidNext;
            if (after.uidValidity !== uidValidity || from === undefined || uidNext <= from || mailbox.exists === 0) return { uidValidity, uidNext, messages: [] };
            const found = await client.fetchAll(`${from}:*`, { uid: true, envelope: true, bodyStructure: true, internalDate: true }, { uid: true });
            const messages: FlowMailMessage[] = [];
            // `n:*` also answers the last message when n is past it, so the UID is checked again.
            for (const item of found.filter(entry => entry.uid >= from).sort((a, b) => a.uid - b.uid)) {
                const sender = addresses(item.envelope?.from).join(', ');
                if (!matches(sender, config.from) || !matches(item.envelope?.subject || '', config.subject)) continue;
                messages.push(await readMessage(client, item, uidValidity));
            }
            return { uidValidity, uidNext: Math.max(uidNext, ...found.map(entry => entry.uid + 1)), messages };
        } finally {
            lock.release();
        }
    } finally {
        await close(client);
    }
}

/** Flags the given messages `\Seen`; no other message changes. */
export async function markSeen(config: FlowStudioEmailTriggerConfig, password: string, uids: number[]): Promise<void> {
    if (!uids.length) return;
    const client = await connect(config, password);
    try {
        const lock = await client.getMailboxLock(config.mailbox || 'INBOX');
        try {
            await client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true });
        } finally {
            lock.release();
        }
    } finally {
        await close(client);
    }
}

/** A name safe for every file system: no path separators, reserved characters, control characters or trailing dots. */
function safeName(name: string, fallback: string): string {
    const cleaned = path.basename(name.replace(/\\/g, '/'))
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/, '')
        .trim()
        .slice(0, 180);
    return !cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned) ? fallback : cleaned;
}

/** Writes the attachments under `.flow-studio/inbox/<key>/` of the workspace and answers their paths. */
export async function saveAttachments(workspaceRoot: string, key: string, message: FlowMailMessage): Promise<FlowEmailEventPayload['attachments']> {
    if (!message.attachments.length) return [];
    const folder = path.join(workspaceRoot, '.flow-studio', 'inbox', key);
    await fs.mkdir(folder, { recursive: true });
    const used = new Set<string>();
    const saved: FlowEmailEventPayload['attachments'] = [];
    for (const [index, attachment] of message.attachments.entries()) {
        let name = safeName(attachment.name, `attachment-${index + 1}`);
        const { name: stem, ext } = path.parse(name);
        for (let copy = 2; used.has(name.toLowerCase()); copy++) name = `${stem} (${copy})${ext}`;
        used.add(name.toLowerCase());
        const file = path.join(folder, name);
        await fs.writeFile(file, attachment.content);
        saved.push({ name, path: file, size: attachment.content.length, contentType: attachment.contentType });
    }
    return saved;
}
