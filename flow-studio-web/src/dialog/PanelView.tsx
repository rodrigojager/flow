/**
 * One panel of a run (G3): jgenui's `RecipeView`, with jgenui's base catalog and renderers, draws the panel's
 * dashboard recipe and run result inside a `ThemedScope`, in the Studio's look and mode. A panel has no actions and
 * nothing of Flow's sits inside the scope. A person's "Group by" and "Order by" choices re-run that entry here, over
 * the rows the run recorded; the run itself is never changed.
 */
import { useEffect, useState } from 'react';
import { createOperationRegistry, runEntry, type Recipe, type RunResult, type ViewState } from '@jgenui/core';
import { RecipeView } from '@jgenui/react';
import type { FlowStudioPanelShown } from 'flow-studio-shared';
import { useLocale } from '../i18n';
import { ThemedScope } from './ThemedScope';
import './dialog.css';

export interface PanelViewProps {
    shown: Pick<FlowStudioPanelShown, 'recipe' | 'run'>;
    headingLevel?: 1 | 2 | 3 | 4;
}

/** The run with one entry re-run under a person's view, when its recorded rows are the source rows (no fixed transform or view). */
function withView(recipe: Recipe, recorded: RunResult, current: RunResult, name: string, view: ViewState): RunResult {
    const entry = recipe.data?.[name];
    const base = recorded.data[name];
    if (!entry || !base || entry.transform?.length || entry.view) return current;
    const result = runEntry(entry, { result: base.rows, truncated: base.truncated }, view, {
        params: current.params, now: new Date(), operations: createOperationRegistry(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    });
    return { ...current, data: { ...current.data, [name]: result } };
}

export function PanelView({ shown, headingLevel = 2 }: PanelViewProps) {
    const lang = useLocale();
    const [run, setRun] = useState<RunResult>(shown.run);
    useEffect(() => setRun(shown.run), [shown.run]);
    return (
        <ThemedScope className="fs-dialog__scope">
            {portal => (
                <RecipeView
                    recipe={shown.recipe}
                    run={run}
                    lang={lang}
                    headingLevel={headingLevel}
                    onViewChange={(name, view) => setRun(current => withView(shown.recipe, shown.run, current, name, view))}
                    portalContainer={portal}
                />
            )}
        </ThemedScope>
    );
}
