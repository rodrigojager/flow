import { useCallback, useEffect, useState } from 'react';
import type { GraphListing, RunRecord, TemplateListing } from '../../api/client';
import { navigate } from '../../app/router';
import { api } from '../../app/session';
import { Button } from '../../design';
import { t } from '../../i18n';
import { AuthorBox } from './AuthorBox';
import { openDraftInEditor } from './editor-draft';
import { blankFlowGraph } from './new-flow';
import { FlowsTable } from './FlowsTable';
import { NewRunDialog } from './NewRunDialog';
import { TemplateCards } from './TemplateCards';
import './home.css';

/** How many recent runs feed the average cost column. */
const COST_SAMPLE = 200;

function averageCostByGraph(runs: RunRecord[]): Map<string, number> {
    const totals = new Map<string, { sum: number; count: number }>();
    for (const run of runs) {
        const cost = run.result?.usage?.costUsd;
        const graphId = run.graph?.id;
        if (!graphId || typeof cost !== 'number' || !Number.isFinite(cost)) continue;
        const total = totals.get(graphId) ?? { sum: 0, count: 0 };
        totals.set(graphId, { sum: total.sum + cost, count: total.count + 1 });
    }
    return new Map([...totals].map(([graphId, total]) => [graphId, total.sum / total.count]));
}

/** Opens the editor on an empty flow, to build block by block from the palette. */
function startBlankFlow(): void {
    const graph = blankFlowGraph({ name: t('home.blank.name'), start: t('home.blank.start'), end: t('home.blank.end') });
    openDraftInEditor({ graph, origin: 'blank' });
}

/** Flows home: the AI box, the template cards, the workspace's flows and the New run dialog. */
export default function HomeScreen() {
    const [flows, setFlows] = useState<GraphListing[]>();
    const [templates, setTemplates] = useState<TemplateListing[]>();
    const [averageCost, setAverageCost] = useState(new Map<string, number>());
    const [error, setError] = useState<string>();
    const [starting, setStarting] = useState<string>();
    const [dialogFlow, setDialogFlow] = useState<GraphListing>();

    const load = useCallback(() => {
        api().graphs().then(
            response => { setFlows(response.graphs); setError(undefined); },
            failure => setError(t('home.flows.loadFailed', { detail: failure instanceof Error ? failure.message : String(failure) }))
        );
        api().templates().then(response => setTemplates(response.templates), () => setTemplates([]));
        api().runs(COST_SAMPLE).then(response => setAverageCost(averageCostByGraph(response.runs)), () => undefined);
    }, []);

    useEffect(load, [load]);

    /** One-click flows start from the table and open the run view (decided in W2). */
    const runNow = async (flow: GraphListing) => {
        setStarting(flow.path);
        setError(undefined);
        try {
            const { graph } = await api().graph(flow.path);
            const { run } = await api().startRun({ graph, path: flow.path, input: {} });
            navigate(`/runs/${encodeURIComponent(run.id)}`);
        } catch (failure) {
            setStarting(undefined);
            setError(t('home.run.startFailed', { detail: failure instanceof Error ? failure.message : String(failure) }));
        }
    };

    return (
        <section className="fs-screen fs-home" data-testid="screen-home" aria-labelledby="screen-home-title">
            <header className="fs-screen__head">
                <h1 id="screen-home-title" className="fs-screen__title">{t('home.title')}</h1>
            </header>

            <AuthorBox />
            <TemplateCards templates={templates} />

            <section className="fs-section" aria-labelledby="home-flows-title">
                <div className="fs-home-flows__head">
                    <h2 id="home-flows-title" className="fs-section__title">{t('home.flows.title')}</h2>
                    <Button size="sm" icon="plus" data-testid="new-blank-flow" onClick={startBlankFlow}>{t('home.blank.button')}</Button>
                </div>
                {error ? <p className="fs-home-error" role="alert">{error}</p> : null}
                {!flows && !error ? <p className="fs-home-hint" role="status">{t('home.loading')}</p> : null}
                {flows && !flows.length ? <p className="fs-home-hint" data-testid="flows-empty">{t('home.flows.empty')}</p> : null}
                {flows?.length ? (
                    <FlowsTable flows={flows} averageCost={averageCost} starting={starting} onRun={flow => void runNow(flow)} onRunWithOptions={setDialogFlow} />
                ) : null}
            </section>

            <NewRunDialog flow={dialogFlow} onClose={() => setDialogFlow(undefined)} />
        </section>
    );
}
