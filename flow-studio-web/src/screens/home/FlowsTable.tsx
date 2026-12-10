import type { GraphListing } from '../../api/client';
import { Button, Pill, type PillTone } from '../../design';
import { currentLocale, t } from '../../i18n';
import { openFlowInEditor } from './editor-draft';
import { InputKindPill } from './InputKindPill';

const STATUS_TONE: Record<string, PillTone> = { completed: 'green', running: 'blue', waiting: 'amber', failed: 'rose', cancelled: 'neutral' };

function formatDate(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(currentLocale(), { dateStyle: 'short', timeStyle: 'short' });
}

/** The first enabled trigger's rule ("Every 30m", "Webhook"), and how many more there are. */
function triggerText(flow: GraphListing): string {
    const enabled = flow.triggers.filter(trigger => trigger.enabled !== false);
    if (!enabled.length) return t('home.trigger.manual');
    const first = enabled[0];
    const schedule = first.kind === 'schedule' ? first.schedule : undefined;
    const rule = first.kind !== 'schedule'
        ? t(`home.trigger.kind.${first.kind}`)
        : schedule?.every ? t('home.trigger.every', { every: schedule.every }) : schedule?.cron ? t('home.trigger.cron', { cron: schedule.cron }) : t('home.trigger.scheduled');
    return enabled.length > 1 ? t('home.trigger.more', { rule, count: enabled.length - 1 }) : rule;
}

export interface FlowsTableProps {
    flows: GraphListing[];
    /** Average cost in USD of the flow's recent runs, by graph id. */
    averageCost: Map<string, number>;
    /** Path of the flow whose one-click run is starting. */
    starting?: string;
    onRun(flow: GraphListing): void;
    onRunWithOptions(flow: GraphListing): void;
}

/** The workspace's flows (`GET /api/graphs`): input kind, trigger, last and next run, average cost, Run and Edit. */
export function FlowsTable({ flows, averageCost, starting, onRun, onRunWithOptions }: FlowsTableProps) {
    return (
        <div className="fs-table-wrap">
            <table className="fs-table fs-home-flows" data-testid="flows-table">
                <thead>
                    <tr>
                        <th scope="col">{t('home.flows.name')}</th>
                        <th scope="col">{t('home.flows.input')}</th>
                        <th scope="col">{t('home.flows.trigger')}</th>
                        <th scope="col">{t('home.flows.lastRun')}</th>
                        <th scope="col" className="fs-home-flows__next">{t('home.flows.nextRun')}</th>
                        <th scope="col" className="fs-home-flows__cost">{t('home.flows.averageCost')}</th>
                        <th scope="col"><span className="sr-only">{t('home.flows.actions')}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {flows.map(flow => {
                        const cost = averageCost.get(flow.id);
                        const oneClick = flow.inputKind === 'one-click';
                        return (
                            <tr key={flow.path} data-testid={`flow-row-${flow.id}`} data-input-kind={flow.inputKind}>
                                <th scope="row">
                                    <div className="fs-home-flow__name">{flow.name}</div>
                                    <div className="fs-home-flow__path mono">{flow.path}</div>
                                </th>
                                <td><InputKindPill kind={flow.inputKind} /></td>
                                <td data-testid="flow-trigger">{triggerText(flow)}</td>
                                <td data-testid="flow-last-run">
                                    {flow.lastRun ? (
                                        <span className="fs-home-flow__last">
                                            <Pill tone={STATUS_TONE[flow.lastRun.status] ?? 'neutral'}>{t(`home.status.${flow.lastRun.status}`)}</Pill>
                                            <span>{formatDate(flow.lastRun.at)}</span>
                                        </span>
                                    ) : t('home.flows.never')}
                                </td>
                                <td className="fs-home-flows__next">{flow.nextRun ? formatDate(flow.nextRun) : t('home.flows.none')}</td>
                                <td className="fs-home-flows__cost">{cost === undefined ? t('home.flows.none') : t('home.flows.cost', { cost: cost.toFixed(cost > 0 && cost < 0.01 ? 4 : 2) })}</td>
                                <td>
                                    <div className="fs-home-flow__actions">
                                        {oneClick ? (
                                            <>
                                                <Button size="sm" variant="primary" icon="play" disabled={starting === flow.path} onClick={() => onRun(flow)} aria-label={t('home.flows.runNamed', { name: flow.name })}>
                                                    <span className="fs-home-flow__label">{starting === flow.path ? t('home.flows.starting') : t('home.flows.run')}</span>
                                                </Button>
                                                <Button size="sm" variant="ghost" icon="sliders" iconOnly onClick={() => onRunWithOptions(flow)} aria-label={t('home.flows.runOptionsNamed', { name: flow.name })} />
                                            </>
                                        ) : (
                                            <>
                                                <Button size="sm" variant="primary" icon="play" onClick={() => onRunWithOptions(flow)} aria-label={t('home.flows.runDialogNamed', { name: flow.name })}>
                                                    <span className="fs-home-flow__label">{t('home.flows.runDialog')}</span>
                                                </Button>
                                                {/* Keeps Edit in the same place on every row. */}
                                                <span className="fs-home-flow__slot" aria-hidden="true" />
                                            </>
                                        )}
                                        <Button size="sm" icon="pencil" onClick={() => openFlowInEditor(flow.path)} aria-label={t('home.flows.editNamed', { name: flow.name })}>
                                            <span className="fs-home-flow__label">{t('home.flows.edit')}</span>
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
