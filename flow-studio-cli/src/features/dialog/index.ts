import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
    initialDialogData, t, toQuestions, writePointer,
    type FlowStudioDialogAnswer, type FlowStudioDialogRequest, type FlowStudioDialogService
} from 'flow-studio-shared';
import type { FlowStudioRunRecord } from '../../run-store';
import { readChannelSettings } from '../notify/settings';
import { createTelegramGateway } from '../notify/telegram';
import { postToHost, resolveHostEndpoint } from '../notify/windows';
import type { FlowFeature, FlowFeatureContext, FlowRouteHandler, FlowRunWaitingMode } from '../types';
import { FlowDialogAnswerDesk, LOCAL_USER, lastDialogAnswer, openDialogOf, type FlowDialogServer, type FlowDialogSubmitResult, type FlowOpenDialog } from './answer';
import { FlowTelegramDialogs } from './telegram-dialogs';
import { askDialogInTerminal } from './terminal';

/** A due dialog that is still running (its pause not saved yet) is retried this often, this many times. */
const EXPIRE_RETRY_MS = 250;
const EXPIRE_RETRIES = 40;
/** Waiting runs scanned when a server or daemon starts, to bring their dialogs back. */
const RESTORE_SCAN_LIMIT = 500;

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * Dialog channels of one workspace inside this process: the answer desk (first answer wins), the timeout timers
 * and the Telegram channel. A server or the daemon attaches its run manager; without one (plain `flow run`) only
 * the terminal and the host window are announced.
 */
class FlowDialogHub {
    readonly desk = new FlowDialogAnswerDesk();
    server?: FlowDialogServer;
    private telegramValue?: FlowTelegramDialogs;
    private readonly timers = new Map<string, NodeJS.Timeout>();

    constructor(readonly ctx: FlowFeatureContext) {}

    telegram(): FlowTelegramDialogs {
        this.telegramValue ??= new FlowTelegramDialogs({
            workspaceRoot: this.ctx.workspaceRoot,
            gateway: async () => {
                const settings = await readChannelSettings(this.ctx.workspaceRoot);
                if (!settings.telegram) return undefined;
                const token = await this.ctx.secrets.get(settings.telegram.botSecret);
                if (!token) throw new Error(t('notify.secretMissing', { name: settings.telegram.botSecret }));
                return createTelegramGateway({ token, chatId: settings.telegram.chatId, ...(settings.telegram.apiRoot ? { apiRoot: settings.telegram.apiRoot } : {}) });
            },
            submit: (runId, nodeId, action, data, by) => this.submit(runId, { action, data, by, channel: 'telegram', nodeId }),
            pollTimeoutSeconds: Number(process.env.FLOW_TELEGRAM_POLL_SECONDS) || undefined
        });
        return this.telegramValue;
    }

    async submit(runId: string, submission: Parameters<FlowDialogAnswerDesk['submit']>[2]): Promise<FlowDialogSubmitResult> {
        if (!this.server) throw new Error(t('dialog.noServer'));
        return this.desk.submit(this.server, runId, submission);
    }

    async opened(request: FlowStudioDialogRequest): Promise<void> {
        const failures: string[] = [];
        if (request.dialog.timeoutMs) this.scheduleExpiry(request.runId, Date.now() + request.dialog.timeoutMs);
        if (request.dialog.channels.includes('telegram') && this.server) {
            await this.telegram().announce(request).catch(error => failures.push(`telegram: ${errorText(error)}`));
        }
        if (request.dialog.channels.includes('app')) {
            const host = await resolveHostEndpoint(this.ctx.workspaceRoot).catch(() => undefined);
            if (host) await postToHost(host, '/dialog-open', { runId: request.runId, nodeId: request.nodeId, title: request.resolved.title }).catch(error => failures.push(`app: ${errorText(error)}`));
        }
        if (failures.length) throw new Error(failures.join('; '));
    }

    async closed(runId: string, nodeId: string, answer: FlowStudioDialogAnswer): Promise<void> {
        const timer = this.timers.get(runId);
        if (timer) clearTimeout(timer);
        this.timers.delete(runId);
        await this.telegramValue?.closed(runId, nodeId, answer);
    }

    /** At the due time the run is resumed without an answer, and the engine applies `onTimeout`. */
    scheduleExpiry(runId: string, dueAt: number, attempt = 0): void {
        const previous = this.timers.get(runId);
        if (previous) clearTimeout(previous);
        const timer = setTimeout(async () => {
            this.timers.delete(runId);
            const server = this.server;
            const record = server ? await server.manager.status(runId).catch(() => undefined) : undefined;
            const open = record ? openDialogOf(record) : undefined;
            if (!server || !record) return;
            if (!open) {
                if (record.status === 'running' && attempt < EXPIRE_RETRIES) this.scheduleExpiry(runId, Date.now() + EXPIRE_RETRY_MS, attempt + 1);
                return;
            }
            const outcome = await this.desk.expire(server, runId, open.checkpointId);
            if (outcome === 'not-due' && attempt < EXPIRE_RETRIES) this.scheduleExpiry(runId, open.dueAt ? Math.max(Date.parse(open.dueAt), Date.now() + EXPIRE_RETRY_MS) : Date.now() + EXPIRE_RETRY_MS, attempt + 1);
        }, Math.max(0, dueAt - Date.now()));
        timer.unref?.();
        this.timers.set(runId, timer);
    }

    /** Brings back the dialogs of runs that were waiting when the server or daemon stopped. */
    async restore(): Promise<void> {
        if (!this.server) return;
        const runs = await this.server.manager.list(RESTORE_SCAN_LIMIT).catch(() => [] as FlowStudioRunRecord[]);
        for (const record of runs) {
            const open = openDialogOf(record);
            if (!open) continue;
            if (open.dueAt) this.scheduleExpiry(open.runId, Date.parse(open.dueAt));
            if (open.config.channels.includes('telegram')) await this.telegram().announce(requestOf(open)).catch(() => undefined);
        }
    }

    async stop(): Promise<void> {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
        await this.telegramValue?.stop();
        this.telegramValue = undefined;
        this.server = undefined;
    }
}

const hubs = new Map<string, FlowDialogHub>();

function hubFor(ctx: FlowFeatureContext): FlowDialogHub {
    const key = path.resolve(ctx.workspaceRoot);
    let hub = hubs.get(key);
    if (!hub) {
        hub = new FlowDialogHub(ctx);
        hubs.set(key, hub);
    }
    return hub;
}

function requestOf(open: FlowOpenDialog): FlowStudioDialogRequest {
    return {
        runId: open.runId, nodeId: open.nodeId, graphId: open.graphId, dialog: open.dialog,
        resolved: { title: open.dialog.title, ...(open.dialog.message !== undefined ? { message: open.dialog.message } : {}), show: open.show }
    };
}

/** The dialog service given to every run: Telegram and the host window announce, timers apply timeouts. */
export class FlowDialogChannelService implements FlowStudioDialogService {
    constructor(private readonly ctx: FlowFeatureContext) {}
    opened(request: FlowStudioDialogRequest): Promise<void> { return hubFor(this.ctx).opened(request); }
    closed(runId: string, nodeId: string, answer: FlowStudioDialogAnswer): Promise<void> { return hubFor(this.ctx).closed(runId, nodeId, answer); }
}

/** Attaches a server's (or the daemon's) run manager: answers are taken, timeouts run, Telegram listens. */
export async function startDialogChannels(server: FlowDialogServer, ctx: FlowFeatureContext): Promise<void> {
    const hub = hubFor(ctx);
    hub.server = server;
    await hub.restore();
}

/** Stops the timers and the Telegram polling of a workspace. */
export async function stopDialogChannels(workspaceRoot: string): Promise<void> {
    const key = path.resolve(workspaceRoot);
    await hubs.get(key)?.stop();
    hubs.delete(key);
}

/** Submits an answer through the workspace's hub (the API route, `flow answer` and tests use it). */
export function submitDialogAnswer(ctx: FlowFeatureContext, server: FlowDialogServer, runId: string, submission: Parameters<FlowDialogAnswerDesk['submit']>[2]): Promise<FlowDialogSubmitResult> {
    return hubFor(ctx).desk.submit(server, runId, submission);
}

function sendSubmitResult(sendJson: (status: number, payload: unknown) => void, result: FlowDialogSubmitResult): void {
    if (result.status === 'accepted') sendJson(202, { ok: true, run: result.run, answer: result.answer });
    else if (result.status === 'invalid') sendJson(422, { ok: false, error: t('dialog.invalid'), errors: result.errors });
    else sendJson(409, { ok: false, error: result.message, ...(result.answered ? { answered: result.answered } : {}) });
}

/** The run, or a 404 answer when the workspace has no such run. */
async function runExists(manager: FlowDialogServer['manager'], runId: string, sendJson: (status: number, payload: unknown) => void): Promise<FlowStudioRunRecord | undefined> {
    const record = await manager.status(runId).catch(() => undefined);
    if (!record) sendJson(404, { ok: false, error: t('dialog.runNotFound', { id: runId }) });
    return record;
}

const RUN_DIALOG = /^\/api\/runs\/([a-zA-Z0-9:_-]+)\/(answer|dialog)$/;
const RUN_DIALOG_FILE = /^\/api\/runs\/([a-zA-Z0-9:_-]+)\/dialog\/files\/(\d+)$/;

/** `POST /api/runs/{id}/answer` `{ action, data, nodeId?, channel?: 'studio' | 'app' }`: 202, 422 with field errors, 409 when already answered. */
const answerRoute: FlowRouteHandler = async ({ method, pathname, manager, launch, feature, sendJson, body }) => {
    const match = RUN_DIALOG.exec(pathname);
    if (!match || match[2] !== 'answer' || method !== 'POST') return false;
    const payload = await body() || {};
    if (typeof payload.action !== 'string' || !payload.action) {
        sendJson(400, { ok: false, error: t('dialog.actionRequired') });
        return true;
    }
    const data = payload.data === undefined ? undefined : payload.data;
    if (data !== undefined && (!data || typeof data !== 'object' || Array.isArray(data))) {
        sendJson(422, { ok: false, error: t('dialog.invalid'), errors: [{ field: '', code: 'answer', message: t('dialog.check.answerObject') }] });
        return true;
    }
    if (!await runExists(manager, match[1], sendJson)) return true;
    const hub = hubFor(feature);
    hub.server ??= { manager, launch };
    const result = await hub.desk.submit({ manager, launch }, match[1], {
        action: payload.action,
        ...(data ? { data: data as Record<string, unknown> } : {}),
        channel: payload.channel === 'app' ? 'app' : 'studio',
        by: LOCAL_USER,
        ...(typeof payload.nodeId === 'string' ? { nodeId: payload.nodeId } : {})
    });
    sendSubmitResult(sendJson, result);
    return true;
};

/** `GET /api/runs/{id}/dialog`: the open dialog, resolved, with its questions and actions; 404 with the last answer otherwise. */
const dialogRoute: FlowRouteHandler = async ({ method, pathname, manager, sendJson }) => {
    const match = RUN_DIALOG.exec(pathname);
    if (!match || match[2] !== 'dialog' || method !== 'GET') return false;
    const record = await runExists(manager, match[1], sendJson);
    if (!record) return true;
    const open = openDialogOf(record);
    if (!open) {
        const answered = lastDialogAnswer(record);
        sendJson(404, { ok: false, error: t('dialog.notWaiting', { id: record.id, status: record.status }), status: record.status, ...(answered ? { answered } : {}) });
        return true;
    }
    sendJson(200, {
        ok: true,
        dialog: {
            runId: open.runId, nodeId: open.nodeId, checkpointId: open.checkpointId, graphId: open.graphId,
            title: open.dialog.title, message: open.dialog.message, show: open.show.map(({ path: _path, ...viewer }) => viewer),
            surface: open.dialog.surface, actions: open.dialog.actions, channels: open.dialog.channels,
            questions: toQuestions(open.dialog), openedAt: open.openedAt, dueAt: open.dueAt
        }
    });
    return true;
};

const MIME_TYPES: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
    '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8'
};

/**
 * `GET /api/runs/{id}/dialog/files/{index}`: the file of a media viewer of the open dialog, inside the workspace,
 * with range requests. HTML is served with a policy that blocks scripts and every network request.
 */
const dialogFileRoute: FlowRouteHandler = async ({ method, pathname, manager, feature, request, response, sendJson }) => {
    const match = RUN_DIALOG_FILE.exec(pathname);
    if (!match || method !== 'GET') return false;
    const record = await runExists(manager, match[1], sendJson);
    if (!record) return true;
    const open = openDialogOf(record);
    const viewer = open?.show[Number(match[2])];
    const root = await fs.realpath(path.resolve(feature.workspaceRoot));
    const file = viewer?.path ? await fs.realpath(path.resolve(root, viewer.path)).catch(() => undefined) : undefined;
    const stat = file ? await fs.stat(file).catch(() => undefined) : undefined;
    if (!file || !stat?.isFile() || (file !== root && !file.startsWith(`${root}${path.sep}`))) {
        sendJson(404, { ok: false, error: t('dialog.fileNotFound') });
        return true;
    }
    const type = MIME_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const headers: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    if (type.startsWith('text/html') || type === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || ''));
    if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) {
            response.writeHead(416, { 'content-range': `bytes */${stat.size}` });
            response.end();
            return true;
        }
        response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
        createReadStream(file, { start, end }).pipe(response);
        return true;
    }
    response.writeHead(200, { ...headers, 'content-length': stat.size });
    createReadStream(file).pipe(response);
    return true;
};

function parseSetValue(raw: string): unknown {
    try { return JSON.parse(raw) as unknown; } catch { return raw; }
}

const asList = (value: string | string[] | undefined): string[] => Array.isArray(value) ? value : value ? [value] : [];

/** The command's own `--data <json|@file>`, read from the command line after the command word (the shared option list does not carry it). */
function parseAnswerData(argv: string[]): string | undefined {
    const commandIndex = argv.findIndex((arg, index) => index >= 2 && arg.toLowerCase() === 'answer');
    const parsed = parseArgs({ args: argv.slice(commandIndex + 1), options: { data: { type: 'string' } }, strict: false, allowPositionals: true });
    return typeof parsed.values.data === 'string' ? parsed.values.data : undefined;
}

/** `--data` as an object: inline JSON, or `@file` holding JSON. */
async function readAnswerData(raw: string): Promise<Record<string, unknown>> {
    const text = raw.startsWith('@') ? await fs.readFile(path.resolve(raw.slice(1)), 'utf8') : raw;
    let parsed: unknown;
    try { parsed = JSON.parse(text) as unknown; } catch (error) { throw new Error(t('dialog.command.dataInvalid', { detail: errorText(error) })); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('dialog.check.answerObject'));
    return parsed as Record<string, unknown>;
}

/**
 * `flow answer <runId> --action <id> [--data <json|@file>] [--set path=value ...] [--json @answer.json | --json]`
 * answers a waiting dialog without prompts. `--json` with a file reads the answer from it; `--json` alone prints only
 * `{ runId, status, answer }` (or `{ runId, status: 'invalid', errors }` with a non-zero exit).
 */
const answerCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const runId = remaining[0];
    if (!runId) throw new Error(t('dialog.command.usage'));
    // Loaded lazily: launch.ts and the run manager import the feature list, which imports this module.
    const { createLaunchBuilder } = require('../../launch') as typeof import('../../launch');
    const { FlowStudioRunManager } = require('../../run-manager') as typeof import('../../run-manager');
    const { FlowStudioFileRunStore } = require('../../run-store') as typeof import('../../run-store');
    const workspaceRoot = path.resolve(ctx.workspaceRoot);
    const store = new FlowStudioFileRunStore(path.join(workspaceRoot, '.flow-studio', 'runs'));
    await store.initialize();
    const manager = new FlowStudioRunManager(store);
    const launch = createLaunchBuilder({ workspaceRoot, graphPath: path.join(workspaceRoot, 'flow.graph.json'), options: ctx.options });
    const record = await manager.status(runId);
    const open = openDialogOf(record);
    let file: Record<string, unknown> = {};
    const jsonFile = ctx.options['answer-json'];
    if (jsonFile) {
        const parsed = JSON.parse(await fs.readFile(path.resolve(jsonFile.replace(/^@/, '')), 'utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('dialog.check.answerObject'));
        file = parsed as Record<string, unknown>;
    }
    const action = ctx.options.action || (typeof file.action === 'string' ? file.action : undefined);
    if (!action) throw new Error(t('dialog.command.usage'));
    const fileData = file.data && typeof file.data === 'object' && !Array.isArray(file.data) ? file.data as Record<string, unknown> : typeof file.action === 'string' ? {} : file;
    const dataOption = parseAnswerData(process.argv);
    const optionData = dataOption !== undefined ? await readAnswerData(dataOption) : {};
    let data: Record<string, unknown> = { ...(open ? initialDialogData(open.config) : {}), ...fileData, ...optionData };
    for (const assignment of asList(ctx.options.set)) {
        const separator = assignment.indexOf('=');
        if (separator <= 0) throw new Error(t('dialog.command.setInvalid', { value: assignment }));
        const key = assignment.slice(0, separator).trim();
        data = writePointer(data, key.startsWith('/') ? key : `/${key.split('.').join('/')}`, parseSetValue(assignment.slice(separator + 1)));
    }
    const jsonOutput = ctx.options.json === true;
    const result = await submitDialogAnswer(ctx, { manager, launch }, runId, { action, data, channel: 'cli', by: LOCAL_USER });
    if (result.status === 'invalid') {
        const lines = [t('dialog.invalid'), ...result.errors.map(error => `- ${error.field ? `${error.field}: ` : ''}${error.message}`)].join('\n');
        if (!jsonOutput) throw new Error(lines);
        process.stdout.write(`${JSON.stringify({ runId, status: 'invalid', error: t('dialog.invalid'), errors: result.errors }, null, 2)}\n`);
        process.stderr.write(`${lines}\n`);
        process.exitCode = 1;
        return;
    }
    if (result.status === 'conflict') throw new Error(result.message);
    if (!jsonOutput) process.stdout.write(`${t('dialog.command.answered', { runId, action })}\n`);
    const finished = await manager.wait(runId);
    const payload = jsonOutput
        ? { runId, status: finished.status, answer: result.answer }
        : { runId, status: finished.status, answer: result.answer, ...(finished.error ? { error: finished.error } : {}) };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    if (finished.status === 'failed') process.exitCode = 1;
};

/** `flow run` in an interactive terminal asks the dialog's questions and resumes, dialog after dialog. */
async function answerInTerminal(record: FlowStudioRunRecord, mode: FlowRunWaitingMode): Promise<'answered' | 'not-handled'> {
    let open = openDialogOf(record);
    if (!mode.interactive || !mode.resume || !open || !open.config.channels.includes('cli')) return 'not-handled';
    while (open && open.config.channels.includes('cli')) {
        const answer = await askDialogInTerminal(open);
        const next = await mode.resume({ ...answer, channel: 'cli', by: LOCAL_USER, at: new Date().toISOString() });
        open = openDialogOf(next);
    }
    return 'answered';
}

export const dialogFeature: FlowFeature = {
    id: 'dialog',
    messages: {
        en: {
            usage: '  flow answer <runId> --action <id> [--data <json|@file>] [--set path=value ...] [--json @answer.json | --json] [--workspace <folder>]',
            title: 'Dialogs',
            invalid: 'The answer is not valid.',
            actionRequired: 'The body must contain "action", the id of one of the dialog actions.',
            alreadyAnswered: 'Already answered by {by} at {at} through {channel}.',
            notWaiting: 'The run {id} is not waiting for a dialog answer (status: {status}).',
            noServer: 'Dialog answers need a running Flow server or daemon.',
            fileNotFound: 'The dialog file was not found in the workspace.',
            runNotFound: 'Run {id} was not found.',
            'command.usage': 'Usage: flow answer <runId> --action <id> [--data <json|@file>] [--set path=value ...] [--json @answer.json | --json] [--workspace <folder>]',
            'command.dataInvalid': 'Invalid --data: {detail}',
            'command.setInvalid': 'Invalid --set "{value}": use path=value.',
            'command.answered': 'Answered the dialog of run {runId} with "{action}".',
            'terminal.action': 'Action',
            'terminal.other': 'Other…',
            'terminal.otherText': '{label}: type the value',
            'terminal.invalid': 'The answer is not valid:',
            'terminal.tooManyAttempts': 'The dialog was not answered after several attempts.',
            'telegram.notConfigured': 'Telegram is not configured for this workspace: save the bot secret name and chat id in the channel settings.',
            'telegram.actions': 'Answer "{title}":',
            'telegram.reply': '{label}: reply to this message with the text.',
            'telegram.adjustOnComputer': '{label}: {value} (adjust on the computer).',
            'telegram.onComputer': '{what}: open on the computer.',
            'telegram.yes': 'Yes',
            'telegram.no': 'No',
            'telegram.done': 'Done',
            'telegram.other': 'Other…',
            'telegram.otherReply': '{label}: reply to this message with your own value.',
            'telegram.saved': 'Saved: {label}.',
            'telegram.recorded': 'Answer recorded: {action}.',
            'telegram.invalid': 'The answer is not valid yet:',
            'telegram.expired': 'This dialog is no longer open.',
            'telegram.closed': '"{title}" was answered by {by} through {channel} ({action}).'
        },
        'pt-BR': {
            usage: '  flow answer <runId> --action <id> [--data <json|@arquivo>] [--set caminho=valor ...] [--json @resposta.json | --json] [--workspace <pasta>]',
            title: 'Diálogos',
            invalid: 'A resposta não é válida.',
            actionRequired: 'O body deve conter "action", o id de uma das ações do diálogo.',
            alreadyAnswered: 'Já respondido por {by} em {at} via {channel}.',
            notWaiting: 'A execução {id} não está aguardando resposta de diálogo (status: {status}).',
            noServer: 'As respostas de diálogo precisam de um servidor ou daemon do Flow em execução.',
            fileNotFound: 'O arquivo do diálogo não foi encontrado no workspace.',
            runNotFound: 'A execução {id} não foi encontrada.',
            'command.usage': 'Uso: flow answer <runId> --action <id> [--data <json|@arquivo>] [--set caminho=valor ...] [--json @resposta.json | --json] [--workspace <pasta>]',
            'command.dataInvalid': '--data inválido: {detail}',
            'command.setInvalid': '--set inválido "{value}": use caminho=valor.',
            'command.answered': 'Diálogo da execução {runId} respondido com "{action}".',
            'terminal.action': 'Ação',
            'terminal.other': 'Outro…',
            'terminal.otherText': '{label}: digite o valor',
            'terminal.invalid': 'A resposta não é válida:',
            'terminal.tooManyAttempts': 'O diálogo não foi respondido após várias tentativas.',
            'telegram.notConfigured': 'O Telegram não está configurado neste workspace: salve o nome do segredo do bot e o id do chat nas configurações de canais.',
            'telegram.actions': 'Responda "{title}":',
            'telegram.reply': '{label}: responda a esta mensagem com o texto.',
            'telegram.adjustOnComputer': '{label}: {value} (ajuste no computador).',
            'telegram.onComputer': '{what}: abra no computador.',
            'telegram.yes': 'Sim',
            'telegram.no': 'Não',
            'telegram.done': 'Pronto',
            'telegram.other': 'Outro…',
            'telegram.otherReply': '{label}: responda a esta mensagem com o seu próprio valor.',
            'telegram.saved': 'Salvo: {label}.',
            'telegram.recorded': 'Resposta registrada: {action}.',
            'telegram.invalid': 'A resposta ainda não é válida:',
            'telegram.expired': 'Este diálogo não está mais aberto.',
            'telegram.closed': '"{title}" foi respondido por {by} via {channel} ({action}).'
        }
    },
    services: ctx => ({ dialog: new FlowDialogChannelService(ctx) }),
    commands: { answer: answerCommand },
    routes: [answerRoute, dialogRoute, dialogFileRoute],
    onRunWaiting: (record, mode) => answerInTerminal(record, mode),
    onServerStart: (server, ctx) => startDialogChannels(server, ctx)
};

export { FlowDialogAnswerDesk, LOCAL_USER, lastDialogAnswer, openDialogOf } from './answer';
export type { FlowDialogServer, FlowDialogSubmitResult, FlowOpenDialog } from './answer';
export { FlowTelegramDialogs } from './telegram-dialogs';
export { askDialogInTerminal, setDialogAsker } from './terminal';
