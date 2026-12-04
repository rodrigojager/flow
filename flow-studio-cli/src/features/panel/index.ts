import path from 'node:path';
import { latestPanels, t } from 'flow-studio-shared';
import { print, printJson } from '../../print';
import { FlowStudioFileRunStore } from '../../run-store';
import type { FlowFeature, FlowFeatureContext } from '../types';
import { FlowPanelChannelService } from './panel-service';

/**
 * `flow panels <runId> [--json]`: the panels of a run, the last version per panel id, newest first, read from the
 * workspace's run store without a server. A run that does not exist exits 1.
 */
const panelsCommand = async (remaining: string[], ctx: FlowFeatureContext): Promise<void> => {
    const runId = remaining[0];
    if (!runId) throw new Error(t('panel.command.usage'));
    const store = new FlowStudioFileRunStore(path.join(path.resolve(ctx.workspaceRoot), '.flow-studio', 'runs'));
    const record = await store.get(runId);
    if (!record) throw new Error(t('panel.runNotFound', { id: runId }));
    const panels = latestPanels(record.events || []);
    if (ctx.options.json) {
        printJson({ ok: true, runId, panels });
        return;
    }
    if (!panels.length) {
        print(t('panel.list.empty', { id: runId }));
        return;
    }
    print(panels.map(panel => t('panel.list.line', {
        panelId: panel.panelId, title: panel.title, nodeId: panel.nodeId,
        entries: String(Object.keys(panel.run.data || {}).length)
    })).join('\n'));
};

/** Panels: the panel service (the `app` channel's host notice) and `flow panels`. */
export const panelFeature: FlowFeature = {
    id: 'panel',
    messages: {
        en: {
            usage: '  flow panels <runId> [--json] [--workspace <folder>]',
            'command.usage': 'Usage: flow panels <runId> [--json] [--workspace <folder>]',
            runNotFound: 'The run {id} was not found.',
            'list.empty': 'The run {id} shows no panel.',
            'list.line': '{panelId}  "{title}"  (node {nodeId}, {entries} data entries)'
        },
        'pt-BR': {
            usage: '  flow panels <runId> [--json] [--workspace <pasta>]',
            'command.usage': 'Uso: flow panels <runId> [--json] [--workspace <pasta>]',
            runNotFound: 'A execução {id} não foi encontrada.',
            'list.empty': 'A execução {id} não mostra nenhum painel.',
            'list.line': '{panelId}  "{title}"  (nó {nodeId}, {entries} entradas de dados)'
        }
    },
    services: ctx => ({ panel: new FlowPanelChannelService(ctx) }),
    commands: { panels: panelsCommand }
};
