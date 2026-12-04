/**
 * The "Generated" mark and "Keep this screen" of a screen an agent step generated (ADR-0002): keeping it adds a Dialog
 * or Panel node with that surface after the step, and a note links to the editor. Flow's markup, drawn outside the
 * jgenui scope.
 */
import { useState } from 'react';
import { errorText } from '../../api/client';
import { href, navigate } from '../../app/router';
import { Button, Pill } from '../../design';
import { t } from '../../i18n';
import { keepScreen, type KeepScreenAnswer } from './screens-api';

export function KeepScreenButton({ runId, useId }: { runId: string; useId: string }) {
    const [busy, setBusy] = useState(false);
    const [kept, setKept] = useState<KeepScreenAnswer>();
    const [error, setError] = useState<string>();
    const keep = async () => {
        setBusy(true);
        setError(undefined);
        try {
            setKept(await keepScreen(runId, useId));
        } catch (failure) {
            setError(t('run.screens.keepFailed', { detail: errorText(failure) }));
        } finally {
            setBusy(false);
        }
    };
    const editorPath = kept ? `/editor?path=${encodeURIComponent(kept.graphPath)}` : '';
    return (
        <div className="fs-run-generated" data-testid="generated-screen">
            <Pill tone="violet" icon="sparkles" testId="generated-mark">{t('run.screens.generated')}</Pill>
            {kept ? (
                <p className="fs-run-note" role="status" data-testid="screen-kept">
                    {t('run.screens.kept', { nodeId: kept.nodeId, graphPath: kept.graphPath })}{' '}
                    <a
                        href={href(editorPath)}
                        data-testid="screen-kept-editor"
                        onClick={event => {
                            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                            event.preventDefault();
                            navigate(editorPath);
                        }}
                    >
                        {t('run.screens.openEditor')}
                    </a>
                </p>
            ) : (
                <Button icon="sparkles" disabled={busy} onClick={() => void keep()} data-testid="keep-screen">
                    {busy ? t('run.screens.keeping') : t('run.screens.keep')}
                </Button>
            )}
            {error ? <p className="fs-run-note fs-run-note--error" role="alert">{error}</p> : null}
        </div>
    );
}
