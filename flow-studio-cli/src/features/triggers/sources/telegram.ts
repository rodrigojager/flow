import { processLocale, registerMessages, t, withLocale, type FlowStudioTelegramTrigger } from 'flow-studio-shared';
import { readChannelSettings } from '../../notify/settings';
import {
    claimTelegramPolling, createTelegramGateway, telegramPollingBots,
    type FlowTelegramGateway, type FlowTelegramGatewaySettings, type FlowTelegramMessage, type FlowTelegramPolling
} from '../../notify/telegram';
import type { FlowDaemonModuleStatus, FlowTelegramEventPayload, FlowTriggerHost, FlowTriggerSource, FlowTriggerTarget } from '../types';

registerMessages('triggers', {
    en: {
        'telegram.summary': '/run {command} from {name}',
        'telegram.started': '{flow}: started, run {runId}',
        'telegram.notStarted': '{flow}: not started ({reason})',
        'telegram.failed': '{flow}: not started ({error})',
        'telegram.unknown': 'No flow answers /run {command}. Send /flows for the list.',
        'telegram.usage': 'Send /run <command> [text]. Send /flows for the commands.',
        'telegram.paused': 'Triggers are paused on this computer; nothing was started.',
        'telegram.flows': 'Commands:',
        'telegram.flowLine': '/run {command} - {flow}',
        'telegram.noFlows': 'No flow has a Telegram command.',
        'telegram.expired': 'This button is no longer active here. Answer in the Flow Studio.',
        'telegram.settingsFailed': 'Telegram settings of {workspace}: {error}'
    },
    'pt-BR': {
        'telegram.summary': '/run {command} de {name}',
        'telegram.started': '{flow}: iniciado, execução {runId}',
        'telegram.notStarted': '{flow}: não iniciado ({reason})',
        'telegram.failed': '{flow}: não iniciado ({error})',
        'telegram.unknown': 'Nenhum fluxo responde a /run {command}. Envie /flows para ver a lista.',
        'telegram.usage': 'Envie /run <comando> [texto]. Envie /flows para ver os comandos.',
        'telegram.paused': 'Os gatilhos estão pausados neste computador; nada foi iniciado.',
        'telegram.flows': 'Comandos:',
        'telegram.flowLine': '/run {command} - {flow}',
        'telegram.noFlows': 'Nenhum fluxo tem um comando do Telegram.',
        'telegram.expired': 'Este botão não está mais ativo aqui. Responda no Flow Studio.',
        'telegram.settingsFailed': 'Configurações do Telegram de {workspace}: {error}'
    }
});

type TelegramTarget = FlowTriggerTarget<FlowStudioTelegramTrigger>;

/** One bot and chat, shared by the workspaces whose channel settings name them. */
interface CommandSubscription {
    gateway: FlowTelegramGateway;
    chatId: string;
    workspaces: Set<string>;
    polling?: FlowTelegramPolling;
}

const COMMAND = /^\/(run|flows)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i;

const subscriptions = new Map<string, CommandSubscription>();
/** The last problem logged per workspace, so that a lasting one is logged once. */
const problems = new Map<string, string>();

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const commandOf = (target: TelegramTarget): string => target.trigger.telegram?.command?.trim() || target.graph.id;
const flowName = (target: TelegramTarget): string => target.graph.name || target.graph.id;
const keyOf = (settings: FlowTelegramGatewaySettings): string => `${settings.apiRoot ?? ''}\n${settings.token}\n${settings.chatId}`;

async function reportProblem(host: FlowTriggerHost, workspaceRoot: string, problem: string | undefined): Promise<void> {
    if (problems.get(workspaceRoot) === problem) return;
    if (problem === undefined) problems.delete(workspaceRoot);
    else {
        problems.set(workspaceRoot, problem);
        await host.log('failed', workspaceRoot, t('triggers.telegram.settingsFailed', { workspace: workspaceRoot, error: problem }));
    }
}

/** The gateway settings of a workspace's Telegram channel; throws when it is not configured. */
async function settingsOf(host: FlowTriggerHost, workspaceRoot: string): Promise<FlowTelegramGatewaySettings> {
    const settings = (await readChannelSettings(workspaceRoot)).telegram;
    if (!settings) throw new Error(t('dialog.telegram.notConfigured'));
    const token = await host.secrets.get(settings.botSecret);
    if (!token) throw new Error(t('notify.secretMissing', { name: settings.botSecret }));
    return { token, chatId: settings.chatId, ...(settings.apiRoot ? { apiRoot: settings.apiRoot } : {}) };
}

function enabledTargets(host: FlowTriggerHost, subscription: CommandSubscription): TelegramTarget[] {
    return host.targets('telegram').filter(target => target.trigger.enabled !== false && subscription.workspaces.has(target.workspaceRoot));
}

async function runCommand(host: FlowTriggerHost, subscription: CommandSubscription, message: FlowTelegramMessage, rest: string): Promise<string> {
    const command = rest.trim().split(/\s+/)[0] ?? '';
    if (!command) return t('triggers.telegram.usage');
    const text = rest.trim().slice(command.length).trim();
    const matching = enabledTargets(host, subscription).filter(target => commandOf(target).toLowerCase() === command.toLowerCase());
    if (!matching.length) return t('triggers.telegram.unknown', { command });
    if (host.paused()) return t('triggers.telegram.paused');
    const lines: string[] = [];
    for (const target of matching) {
        const payload: FlowTelegramEventPayload = { command: commandOf(target), text, from: message.from, chatId: subscription.chatId, messageId: message.messageId };
        try {
            const entry = await host.fire(target, { payload: { ...payload }, summary: t('triggers.telegram.summary', { command: payload.command, name: message.from.name }) });
            lines.push(entry.decision === 'ran' && entry.runId
                ?t('triggers.telegram.started', { flow: flowName(target), runId: entry.runId })
                : t('triggers.telegram.notStarted', { flow: flowName(target), reason: entry.reason ?? entry.decision }));
        } catch (error) {
            lines.push(t('triggers.telegram.failed', { flow: flowName(target), error: errorText(error) }));
        }
    }
    return lines.join('\n');
}

function listFlows(host: FlowTriggerHost, subscription: CommandSubscription): string {
    const targets = enabledTargets(host, subscription);
    if (!targets.length) return t('triggers.telegram.noFlows');
    const lines = [...new Map(targets.map(target => [`${commandOf(target)}\n${flowName(target)}`, t('triggers.telegram.flowLine', { command: commandOf(target), flow: flowName(target) })])).values()];
    return [t('triggers.telegram.flows'), ...lines].join('\n');
}

async function onMessage(host: FlowTriggerHost, subscription: CommandSubscription, message: FlowTelegramMessage): Promise<void> {
    // Replies belong to dialogs; only commands are read here.
    if (message.replyToMessageId !== undefined) return;
    const match = COMMAND.exec(message.text.trim());
    if (!match) return;
    // Replies use the process's language, as the dialog channel does.
    await withLocale(processLocale(), async () => {
        const answer = match[1].toLowerCase() === 'flows' ? listFlows(host, subscription) : await runCommand(host, subscription, message, match[2] ?? '');
        await subscription.gateway.sendMessage(answer);
    });
}

/** Subscribes one command listener per bot and chat named by the workspaces with an enabled Telegram trigger. */
async function sync(host: FlowTriggerHost): Promise<void> {
    const workspaces = new Set(host.targets('telegram').filter(target => target.trigger.enabled !== false).map(target => target.workspaceRoot));
    const wanted = new Map<string, { settings: FlowTelegramGatewaySettings; workspaces: Set<string> }>();
    for (const workspaceRoot of workspaces) {
        try {
            const settings = await settingsOf(host, workspaceRoot);
            const key = keyOf(settings);
            const entry = wanted.get(key) ?? { settings, workspaces: new Set<string>() };
            entry.workspaces.add(workspaceRoot);
            wanted.set(key, entry);
            await reportProblem(host, workspaceRoot, undefined);
        } catch (error) {
            await reportProblem(host, workspaceRoot, errorText(error));
        }
    }
    for (const [key, subscription] of subscriptions) {
        if (wanted.has(key)) continue;
        subscriptions.delete(key);
        await subscription.polling?.stop();
    }
    for (const [key, { settings, workspaces: names }] of wanted) {
        const existing = subscriptions.get(key);
        if (existing) {
            existing.workspaces = names;
            continue;
        }
        const subscription: CommandSubscription = { gateway: createTelegramGateway(settings), chatId: settings.chatId, workspaces: names };
        subscriptions.set(key, subscription);
        try {
            subscription.polling = await subscription.gateway.startPolling({
                // Not awaited: `fire` waits for the daemon's serial queue, and a tick there may be stopping this poller.
                onMessage: message => { void onMessage(host, subscription, message).catch(error => host.log('failed', 'telegram', errorText(error))); },
                onCallback: callback => withLocale(processLocale(), () => subscription.gateway.answerCallback(callback.id, t('triggers.telegram.expired')))
            }, { timeoutSeconds: Number(process.env.FLOW_TELEGRAM_POLL_SECONDS) || 30, fallbackCallbacks: true });
        } catch (error) {
            // Tried again on the next tick.
            subscriptions.delete(key);
            for (const workspaceRoot of names) await reportProblem(host, workspaceRoot, errorText(error));
        }
    }
}

/**
 * Telegram commands: from the configured chat, `/run <command> [text]` starts every enabled trigger whose command
 * matches (default: the graph id) across the workspaces sharing that bot and chat, and answers one line per flow;
 * `/flows` lists the commands. The daemon owns the bots it polls; other processes leave them to it.
 */
export const telegramSource: FlowTriggerSource<'telegram'> = {
    name: 'telegram',
    kind: 'telegram',
    async start(host) {
        claimTelegramPolling();
        await sync(host);
    },
    async tick(host) {
        await sync(host);
    },
    async stop() {
        const all = [...subscriptions.values()];
        subscriptions.clear();
        problems.clear();
        for (const subscription of all) await subscription.polling?.stop().catch(() => undefined);
    },
    status(): FlowDaemonModuleStatus {
        return { state: subscriptions.size ? 'on' : 'off', bots: telegramPollingBots() };
    }
};
