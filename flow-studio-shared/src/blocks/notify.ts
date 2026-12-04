import { registerMessages, t } from '../i18n';
import type {
    FlowStudioBlockHandler,
    FlowStudioBlockRuntime,
    FlowStudioContext,
    FlowStudioNode,
    FlowStudioNotifyConfig,
    FlowStudioNotifyMessage
} from '../types';
import { pickDefined, validateBlockConfig } from './common';
import { readStatePath } from './store';
import { isRecord } from '../guards';

registerMessages('blocks', {
    en: {
        'notify.summary': 'Sends a Windows, Telegram or email notification',
        'notify.changesFromRequired': 'The Notify node "{nodeId}" sends only when there is news (when "changes") and needs "changesFrom", the state path to check.',
        'notify.changesFromUnused': 'The Notify node "{nodeId}" sets "changesFrom", which is used only when "when" is "changes" or "failure".',
        'notify.emailRecipients': 'The Notify node "{nodeId}" sends email and needs "email.to" with at least one address.',
        'notify.emailUnused': 'The Notify node "{nodeId}" sets "email" but does not list the "email" channel.',
        'notify.actionUrl': 'The Notify node "{nodeId}" action "{actionId}" opens a URL and needs an http or https "url".',
        'notify.actionDuplicate': 'The Notify node "{nodeId}" has more than one action with id "{actionId}".',
        'notify.skipped': 'Notify "{label}" sent nothing: {path} holds no news.',
        'notify.sent': 'Notify "{label}" sent through {channels}.',
        'notify.partial': 'Notify "{label}" could not send through {channels}: {errors}.',
        'notify.failed': 'Notify "{label}" could not send any notification: {errors}.'
    },
    'pt-BR': {
        'notify.summary': 'Envia uma notificação no Windows, no Telegram ou por e-mail',
        'notify.changesFromRequired': 'O nó Notify "{nodeId}" só envia quando há novidade (when "changes") e precisa de "changesFrom", o caminho do estado a conferir.',
        'notify.changesFromUnused': 'O nó Notify "{nodeId}" define "changesFrom", que só é usado quando "when" é "changes" ou "failure".',
        'notify.emailRecipients': 'O nó Notify "{nodeId}" envia e-mail e precisa de "email.to" com pelo menos um endereço.',
        'notify.emailUnused': 'O nó Notify "{nodeId}" define "email", mas não lista o canal "email".',
        'notify.actionUrl': 'A ação "{actionId}" do nó Notify "{nodeId}" abre uma URL e precisa de uma "url" http ou https.',
        'notify.actionDuplicate': 'O nó Notify "{nodeId}" tem mais de uma ação com o id "{actionId}".',
        'notify.skipped': 'O Notify "{label}" não enviou nada: {path} não tem novidades.',
        'notify.sent': 'O Notify "{label}" enviou por {channels}.',
        'notify.partial': 'O Notify "{label}" não conseguiu enviar por {channels}: {errors}.',
        'notify.failed': 'O Notify "{label}" não conseguiu enviar nenhuma notificação: {errors}.'
    }
});

export const NOTIFY_CONFIG_SCHEMA: Record<string, unknown> = {
    type: 'object', additionalProperties: false, required: ['channels', 'title', 'body', 'when'],
    properties: {
        channels: { type: 'array', minItems: 1, items: { enum: ['windows', 'telegram', 'email'] }, uniqueItems: true },
        title: { type: 'string', minLength: 1 },
        body: { type: 'string' },
        attach: { type: 'array', items: { type: 'string', minLength: 1 } },
        actions: {
            type: 'array',
            items: {
                type: 'object', additionalProperties: false, required: ['id', 'label', 'opens'],
                properties: { id: { type: 'string', minLength: 1 }, label: { type: 'string', minLength: 1 }, opens: { enum: ['panel', 'dialog', 'url'] }, url: { type: 'string' } }
            }
        },
        when: { enum: ['always', 'changes', 'failure'] },
        changesFrom: { type: 'string', minLength: 1 },
        email: {
            type: 'object', additionalProperties: false, required: ['to'],
            properties: { to: { type: 'array', minItems: 1, items: { type: 'string', minLength: 3 } } }
        }
    }
};


/** "News" is any value except undefined, null, false, an empty string, an empty list and an empty object. */
export function hasNews(value: unknown): boolean {
    if (value === undefined || value === null || value === false) return false;
    if (typeof value === 'string') return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    if (isRecord(value)) return Object.keys(value).length > 0;
    return true;
}

/**
 * `always` sends every time. `changes` sends only when `changesFrom` holds news. `failure` is meant for a node on a
 * failure route: it sends when reached, and when `changesFrom` is set (for example the path of an error list) only
 * when that path holds news.
 */
function newsPath(config: FlowStudioNotifyConfig): string | undefined {
    if (config.when === 'always') return undefined;
    return config.changesFrom;
}

/** File paths found in one attachment value: a path, an object with `path`, `file` or `uri`, or a list of those. */
function attachmentPaths(value: unknown): string[] {
    if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
    if (Array.isArray(value)) return value.flatMap(attachmentPaths);
    if (isRecord(value)) {
        for (const key of ['path', 'file', 'uri']) if (typeof value[key] === 'string' && (value[key] as string).trim()) return [(value[key] as string).trim()];
        if (Array.isArray(value.files)) return attachmentPaths(value.files);
    }
    return [];
}

/**
 * Each `attach` entry is a state path (for example the `outputPath` of a Chart node) or a `{{placeholder}}` text.
 * A state value is turned into the artifact paths it holds; a text resolves to one path. Duplicates are dropped.
 */
export function resolveNotifyAttachments(attach: string[] | undefined, context: FlowStudioContext, runtime: Pick<FlowStudioBlockRuntime, 'resolveTemplate'>): string[] {
    const paths: string[] = [];
    for (const entry of attach || []) {
        const value = entry.includes('{{') ? runtime.resolveTemplate(entry, context) : readStatePath(context, entry);
        for (const item of attachmentPaths(value)) if (!paths.includes(item)) paths.push(item);
    }
    return paths;
}

/** The idempotency key of one Notify node in one run: a replay or a resume never notifies twice. */
export function notifyIdempotencyKey(runId: string, nodeId: string): string {
    return `notify:${runId}:${nodeId}`;
}

function buildMessage(node: FlowStudioNode, config: FlowStudioNotifyConfig, context: FlowStudioContext, runtime: FlowStudioBlockRuntime): FlowStudioNotifyMessage {
    return {
        channels: [...config.channels],
        title: runtime.resolveTemplate(config.title, context),
        body: runtime.resolveTemplate(config.body, context),
        attachments: resolveNotifyAttachments(config.attach, context, runtime),
        actions: (config.actions || []).map(action => ({ ...action, ...(action.url ? { url: runtime.resolveTemplate(action.url, context) } : {}) })),
        ...(config.email ? { email: { to: config.email.to.map(address => runtime.resolveTemplate(address, context)) } } : {}),
        runId: runtime.runId,
        nodeId: node.id,
        idempotencyKey: notifyIdempotencyKey(runtime.runId, node.id)
    };
}

/**
 * Notify block (E6): one message to Windows, Telegram and/or email through `FlowStudioNotifyService`.
 * Placeholders resolve in the title, body, action URLs and recipients; `attach` entries resolve from state to
 * artifact paths. The send is one `message` effect with the key `notify:<runId>:<nodeId>`.
 * A channel that fails is reported as a warning while another channel delivered; when every channel fails the node
 * fails. Simulation without a service delivers nothing and reports every channel as sent.
 */
export const notifyBlock: FlowStudioBlockHandler = {
    type: 'notify',
    configKey: 'notify',
    configSchema: NOTIFY_CONFIG_SCHEMA,
    effect: 'message',
    tool: {
        name: 'notify',
        description: 'Sends one notification with a title and a body to the channels the author chose.',
        inputSchema: {
            type: 'object', additionalProperties: false, required: ['title', 'body'],
            properties: { title: { type: 'string', minLength: 1 }, body: { type: 'string' } }
        },
        // A notification has no output; the engine answers the model that it was sent.
        requiredConfig: ['channels'],
        toConfig(input, fixed) {
            const picked = pickDefined(input, ['title', 'body']);
            return { when: 'always', ...picked, ...fixed };
        }
    },
    authoring: {
        summary: 'Notify: sends title and body (placeholders allowed) to channels windows, telegram and/or email (email.to lists recipients); attach lists state paths holding files (for example a Chart outputPath); actions are buttons that open the panel, the dialog or a url; when "always", "changes" (only when the state path changesFrom holds news, such as a non-empty list) or "failure" (on a failure route).',
        example: { channels: ['windows', 'telegram'], title: 'News', body: '{{news.summary}}', attach: ['charts.bySource'], when: 'changes', changesFrom: 'news.fresh' }
    },
    validate(node, issue) {
        validateBlockConfig(notifyBlock, node, issue);
        const config = node.notify;
        if (!isRecord(config)) return;
        if (config.when === 'changes' && !config.changesFrom) issue('error', 'notify.changesFrom', t('blocks.notify.changesFromRequired', { nodeId: node.id }), 'notify.changesFrom');
        if (config.when === 'always' && config.changesFrom) issue('warning', 'notify.changesFrom', t('blocks.notify.changesFromUnused', { nodeId: node.id }), 'notify.changesFrom');
        const channels = Array.isArray(config.channels) ? config.channels : [];
        if (channels.includes('email') && !config.email?.to?.length) issue('error', 'notify.email', t('blocks.notify.emailRecipients', { nodeId: node.id }), 'notify.email.to');
        if (config.email && !channels.includes('email')) issue('warning', 'notify.email', t('blocks.notify.emailUnused', { nodeId: node.id }), 'notify.email');
        const seen = new Set<string>();
        (Array.isArray(config.actions) ? config.actions : []).forEach((action, index) => {
            if (!isRecord(action)) return;
            if (seen.has(action.id)) issue('error', 'notify.action', t('blocks.notify.actionDuplicate', { nodeId: node.id, actionId: action.id }), `notify.actions.${index}.id`);
            seen.add(action.id);
            if (action.opens === 'url' && !/^https?:\/\//i.test(action.url || '')) {
                issue('error', 'notify.action', t('blocks.notify.actionUrl', { nodeId: node.id, actionId: action.id }), `notify.actions.${index}.url`);
            }
        });
    },
    async execute(node, context, runtime) {
        const config = node.notify as FlowStudioNotifyConfig;
        const service = runtime.services.notify;
        if (!service && !runtime.simulation) throw new Error(runtime.t('blocks.serviceMissing', { type: 'notify', service: 'notify' }));
        const gate = newsPath(config);
        if (gate && !hasNews(readStatePath(context, gate))) {
            runtime.emit('node.output', runtime.t('blocks.notify.skipped', { label: node.label, path: gate }), { sent: false, reason: 'no-news', path: gate });
            return { context };
        }
        const message = buildMessage(node, config, context, runtime);
        const results = await runtime.withEffect('message', message.idempotencyKey, async () => service
            ? service.send(message)
            : message.channels.map(channel => ({ channel, ok: true as boolean, error: undefined as string | undefined })));
        const delivered = results.filter(result => result.ok).map(result => result.channel);
        const failed = results.filter(result => !result.ok);
        const errors = failed.map(result => `${result.channel}: ${result.error || 'error'}`).join('; ');
        if (!delivered.length && failed.length) throw new Error(runtime.t('blocks.notify.failed', { label: node.label, errors }));
        if (failed.length) {
            runtime.emit('node.output', runtime.t('blocks.notify.partial', { label: node.label, channels: failed.map(result => result.channel).join(', '), errors }), { sent: true, results });
        }
        runtime.emit('node.output', runtime.t('blocks.notify.sent', { label: node.label, channels: delivered.join(', ') }), { sent: true, results, attachments: message.attachments });
        return { context };
    }
};
