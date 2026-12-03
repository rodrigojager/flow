import { isRecord, registerMessages, t } from 'flow-studio-shared';
import { print, printJson } from '../../../print';
import { daemonRequest } from '../../schedule/control';
import { findTrigger, resolveGraph, workspaceOf } from '../../schedule/index';
import { localWebhookUrl, webhookPath } from '../address';
import { readDaemonSettings } from '../settings';
import type { FlowDaemonModuleStatus, FlowTriggerHost, FlowTriggerSource } from '../types';
import { handleWebhookRequest, startWebhookListener, webhookCheckHeader } from './webhook-listener';

registerMessages('triggers', {
    en: {
        'webhook.listening': 'listening on 127.0.0.1:{port}',
        'webhook.portBusy': 'cannot listen on 127.0.0.1:{port}: {detail}',
        'webhook.urlUsage': 'Usage: flow triggers url <graph> <trigger> [--json]',
        'webhook.notWebhook': 'The trigger "{trigger}" is not a webhook.',
        'webhook.urlLine': '{localUrl}  ({check}, header {header})'
    },
    'pt-BR': {
        'webhook.listening': 'ouvindo em 127.0.0.1:{port}',
        'webhook.portBusy': 'não foi possível ouvir em 127.0.0.1:{port}: {detail}',
        'webhook.urlUsage': 'Uso: flow triggers url <grafo> <gatilho> [--json]',
        'webhook.notWebhook': 'O gatilho "{trigger}" não é um webhook.',
        'webhook.urlLine': '{localUrl}  ({check}, cabeçalho {header})'
    }
});

const LOOPBACK = '127.0.0.1';

let listener: { port: number; close(): Promise<void> } | undefined;
let status: FlowDaemonModuleStatus = { state: 'off' };

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The port the listener is bound to, while it runs. */
export function webhookListenerPort(): number | undefined {
    return listener?.port;
}

/** The webhook port of the running daemon, else the one of the settings. */
async function currentWebhookPort(): Promise<number> {
    const daemon = await daemonRequest('GET', '/status');
    const modules = daemon?.status === 200 && isRecord(daemon.payload.modules) ? daemon.payload.modules : {};
    const webhook = isRecord(modules.webhook) ? modules.webhook : {};
    if (webhook.state === 'on' && typeof webhook.port === 'number') return webhook.port;
    return (await readDaemonSettings()).webhookPort;
}

/**
 * Webhooks: the daemon listens on the loopback address and the port of the daemon settings, answers only paths under
 * `/hooks/` and fires the trigger the path names once its secret or signature checks.
 */
export const webhookSource: FlowTriggerSource<'webhook'> = {
    name: 'webhook',
    kind: 'webhook',
    async start(host: FlowTriggerHost) {
        const { webhookPort } = await readDaemonSettings();
        try {
            listener = await startWebhookListener(webhookPort, (request, response) => handleWebhookRequest(request, response, host));
            status = { state: 'on', port: listener.port, address: LOOPBACK, detail: t('triggers.webhook.listening', { port: listener.port }) };
        } catch (error) {
            // A busy port leaves the daemon running; the reason goes to the log and the module status.
            const detail = t('triggers.webhook.portBusy', { port: webhookPort, detail: errorText(error) });
            status = { state: 'error', port: webhookPort, address: LOOPBACK, detail };
            await host.log('failed', 'webhook', detail);
        }
    },
    async stop() {
        const current = listener;
        listener = undefined;
        status = { state: 'off' };
        await current?.close();
    },
    status: () => status,
    actions: {
        /** `flow triggers url <graph> <trigger> [--json]`: `{ localUrl, path, check, header }`. */
        async url(remaining, ctx) {
            if (!remaining[1] || !remaining[2]) throw new Error(t('triggers.webhook.urlUsage'));
            const { file, graph } = await resolveGraph(remaining[1], ctx);
            const trigger = findTrigger(graph, remaining[2]);
            if (trigger.kind !== 'webhook') throw new Error(t('triggers.webhook.notWebhook', { trigger: trigger.id }));
            const path = webhookPath(workspaceOf(file, ctx), graph.id, trigger.id);
            const localUrl = localWebhookUrl(await currentWebhookPort(), path);
            const check = trigger.webhook.check;
            const header = webhookCheckHeader(trigger.webhook);
            if (ctx.options.json) printJson({ ok: true, localUrl, path, check, header });
            else print(t('triggers.webhook.urlLine', { localUrl, check, header }));
        }
    }
};
