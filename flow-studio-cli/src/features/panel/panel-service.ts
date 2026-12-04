import type { FlowStudioPanelService, FlowStudioPanelShown } from 'flow-studio-shared';
import type { FlowFeatureContext } from '../types';
import { postToHost, resolveHostEndpoint } from '../notify/windows';

/** Run and panel ids already announced to the host in this process; the oldest are forgotten past the limit. */
const ANNOUNCED_LIMIT = 2000;
const announced = new Set<string>();

function firstAnnouncement(runId: string, panelId: string): boolean {
    const key = `${runId}\n${panelId}`;
    if (announced.has(key)) return false;
    announced.add(key);
    if (announced.size > ANNOUNCED_LIMIT) announced.delete(announced.values().next().value as string);
    return true;
}

/**
 * Panel channels: the Studio reads `panel.shown` from the run record, so only the `app` channel acts here. The first
 * time a run shows a panel id, the host of the workspace gets `POST /panel-open`, whose notification opens the panel
 * window on that run's panels. Without a host nothing is announced; a host failure is thrown for the block's warning.
 */
export class FlowPanelChannelService implements FlowStudioPanelService {
    constructor(private readonly ctx: FlowFeatureContext) {}

    async shown(runId: string, panel: FlowStudioPanelShown): Promise<void> {
        if (!panel.channels.includes('app')) return;
        const host = await resolveHostEndpoint(this.ctx.workspaceRoot).catch(() => undefined);
        if (!host || !firstAnnouncement(runId, panel.panelId)) return;
        try {
            await postToHost(host, '/panel-open', { runId, panelId: panel.panelId, title: panel.title });
        } catch (error) {
            announced.delete(`${runId}\n${panel.panelId}`);
            throw error;
        }
    }
}
