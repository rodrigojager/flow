/**
 * The Panels tab of the run view and the list of the `/panels/<runId>` page (G3): the panels a run showed, the last
 * `panel.shown` per panel id, newest first. Each one has its node's label in Flow's markup above its `PanelView`,
 * outside the jgenui scope.
 */
import type { FlowStudioPanelShown, FlowStudioRunEvent } from 'flow-studio-shared';
import type { RunRecord } from '../../api/client';
import { PanelView } from '../../dialog';
import { t } from '../../i18n';
import { KeepScreenButton } from './KeepScreenButton';

/** The last `panel.shown` per panel id, newest first (as `latestPanels` of the shared package). */
export function runPanels(events: readonly FlowStudioRunEvent[]): FlowStudioPanelShown[] {
    const byId = new Map<string, FlowStudioPanelShown>();
    for (const event of events) {
        const detail = event.detail as Partial<FlowStudioPanelShown> | undefined;
        if (event.kind !== 'panel.shown' || typeof detail?.panelId !== 'string' || !detail.recipe || !detail.run) continue;
        byId.delete(detail.panelId);
        byId.set(detail.panelId, detail as FlowStudioPanelShown);
    }
    return [...byId.values()].reverse();
}

export function RunPanels({ record, headingLevel = 2 }: { record: RunRecord; headingLevel?: 1 | 2 | 3 | 4 }) {
    const panels = runPanels(record.events);
    const labelOf = (id: string) => record.graph.nodes.find(node => node.id === id)?.label || id;
    if (!panels.length) return <p className="fs-run-note" data-testid="run-panels-empty">{t('run.panels.empty')}</p>;
    return (
        <ul className="fs-run-panels" data-testid="run-panels">
            {panels.map(panel => (
                <li key={panel.panelId} className="fs-dialog" data-testid="run-panel" data-panel-id={panel.panelId}>
                    <p className="fs-run-section">{t('run.panels.from', { node: labelOf(panel.nodeId) })}</p>
                    {panel.generated && panel.useId ? <KeepScreenButton runId={record.id} useId={panel.useId} /> : null}
                    <PanelView shown={panel} headingLevel={headingLevel} />
                </li>
            ))}
        </ul>
    );
}
