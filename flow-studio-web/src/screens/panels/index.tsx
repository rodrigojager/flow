/**
 * The panels page `/panels/<runId>` (G3): the panels of one run alone, without the Studio chrome, kept current with
 * the run's events. The packaged host's panel window loads it from a panel notification; a link opens the run in the
 * Studio.
 */
import { href } from '../../app/router';
import type { ScreenProps } from '../../app/routes';
import { t } from '../../i18n';
import { RunPanels } from '../run/RunPanels';
import { useRun } from '../run/useRun';
import '../dialog/dialog-page.css';
import '../run/run.css';

export default function PanelsScreen({ params }: ScreenProps) {
    const runId = params.runId;
    const { record, error } = useRun(runId);
    return (
        <section className="fs-dialog-page fs-dialog" data-testid="screen-panels" aria-labelledby="screen-panels-title">
            <h1 id="screen-panels-title" className="fs-dialog__title">
                {record ? t('panels.title', { flow: record.graph.name || record.graph.id }) : t('panels.titleOfRun', { runId })}
            </h1>
            {record ? <RunPanels record={record} headingLevel={2} /> : (
                <p className="fs-run-note" role={error ? 'alert' : 'status'} data-testid="panels-status">
                    {error ? (error.notFound ? t('panels.notFound', { runId }) : t('panels.loadFailed', { detail: error.message })) : t('panels.loading')}
                </p>
            )}
            <p><a className="fs-btn fs-btn--ghost" href={href(`/runs/${encodeURIComponent(runId)}`)} data-testid="panels-open-run">{t('panels.openRun')}</a></p>
        </section>
    );
}
