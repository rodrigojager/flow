import { registerMessages, t } from 'flow-studio-shared';
import type { FlowStudioGraph, FlowStudioTrigger } from 'flow-studio-shared';
import type {
    FlowEmailEventPayload,
    FlowFolderEventPayload,
    FlowGitEventPayload,
    FlowLogonEventPayload,
    FlowRunEventPayload,
    FlowScheduleEventPayload,
    FlowTelegramEventPayload,
    FlowTriggerEvent,
    FlowWebhookEventPayload
} from './types';

registerMessages('triggers', {
    en: {
        'sample.schedule': 'sample: scheduled for {at}',
        'sample.webhook': 'sample: {method} webhook call',
        'sample.folder': 'sample: new file {name}',
        'sample.run': 'sample: run of {graph} {status}',
        'sample.email': 'sample: e-mail from {from}',
        'sample.git': 'sample: 1 new commit on {branch}',
        'sample.logon': 'sample: sign-in of {user}',
        'sample.telegram': 'sample: /run {command}'
    },
    'pt-BR': {
        'sample.schedule': 'exemplo: agendado para {at}',
        'sample.webhook': 'exemplo: chamada de webhook {method}',
        'sample.folder': 'exemplo: arquivo novo {name}',
        'sample.run': 'exemplo: execução de {graph} {status}',
        'sample.email': 'exemplo: e-mail de {from}',
        'sample.git': 'exemplo: 1 commit novo em {branch}',
        'sample.logon': 'exemplo: entrada de {user}',
        'sample.telegram': 'exemplo: /run {command}'
    }
});

/** The fixed time of every sample, so that a Test run is reproducible. */
export const SAMPLE_TIME = '2026-01-05T09:00:00.000Z';

const event = <T extends object>(payload: T, summary: string): FlowTriggerEvent => ({ payload: payload as unknown as Record<string, unknown>, summary, at: SAMPLE_TIME });

/** One sample event of the trigger's kind, built from its fields; the Test button and `flow triggers test` use it. */
export function sampleEvent(trigger: FlowStudioTrigger, graph: FlowStudioGraph): FlowTriggerEvent {
    switch (trigger.kind) {
        case 'schedule':
            return event<FlowScheduleEventPayload>({ scheduledFor: SAMPLE_TIME }, t('triggers.sample.schedule', { at: SAMPLE_TIME }));
        case 'webhook':
            return event<FlowWebhookEventPayload>({
                method: trigger.webhook?.methods?.[0] || 'POST',
                path: `/hooks/sample/${graph.id}/${trigger.id}`,
                headers: { 'content-type': 'application/json', 'user-agent': 'flow-sample' },
                query: {},
                body: { sample: true, message: 'Hello from a sample webhook call' },
                bodyType: 'json',
                receivedAt: SAMPLE_TIME
            }, t('triggers.sample.webhook', { method: trigger.webhook?.methods?.[0] || 'POST' }));
        case 'folder': {
            const folder = trigger.folder?.path || 'inbox';
            return event<FlowFolderEventPayload>({
                path: `${folder.replace(/[\\/]+$/, '')}/sample.txt`,
                relativePath: 'sample.txt',
                name: 'sample.txt',
                size: 42,
                modifiedAt: SAMPLE_TIME
            }, t('triggers.sample.folder', { name: 'sample.txt' }));
        }
        case 'run': {
            const graphId = trigger.run?.graph || 'other-flow';
            const status = trigger.run?.statuses?.[0] || 'completed';
            return event<FlowRunEventPayload>({
                runId: 'sample-run',
                graphId,
                status,
                ...(status === 'failed' ? { error: 'Sample failure' } : {}),
                result: { finishedAt: SAMPLE_TIME, durationMs: 1200, costUsd: 0 },
                state: { sample: true },
                chain: [graphId]
            }, t('triggers.sample.run', { graph: graphId, status }));
        }
        case 'email':
            return event<FlowEmailEventPayload>({
                messageId: '<sample@flow.local>',
                from: 'sender@example.com',
                to: [trigger.email?.user || 'me@example.com'],
                cc: [],
                subject: trigger.email?.subject ? `Sample: ${trigger.email.subject}` : 'Sample message',
                date: SAMPLE_TIME,
                text: 'This is a sample e-mail.',
                attachments: []
            }, t('triggers.sample.email', { from: 'sender@example.com' }));
        case 'git': {
            const branch = trigger.git?.branch || 'main';
            return event<FlowGitEventPayload>({
                repository: trigger.git?.repository || '.',
                branch,
                oldHead: '0000000000000000000000000000000000000000',
                newHead: '1111111111111111111111111111111111111111',
                commits: [{ hash: '1111111111111111111111111111111111111111', author: 'Sample Author', date: SAMPLE_TIME, subject: 'Sample commit' }]
            }, t('triggers.sample.git', { branch }));
        }
        case 'logon':
            return event<FlowLogonEventPayload>({ at: SAMPLE_TIME, user: 'sample-user' }, t('triggers.sample.logon', { user: 'sample-user' }));
        case 'telegram': {
            const command = trigger.telegram?.command || graph.id;
            return event<FlowTelegramEventPayload>({
                command,
                text: 'sample text',
                from: { id: 1, username: 'sample', name: 'Sample User' },
                chatId: '1',
                messageId: 1
            }, t('triggers.sample.telegram', { command }));
        }
    }
}
