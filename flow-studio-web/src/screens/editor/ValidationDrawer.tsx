import type { FlowStudioGraph, FlowStudioValidationIssue, FlowStudioValidationResult } from '@cybervinci/flow-shared';
import { Button, Icon } from '../../design';
import { t } from '../../i18n';
import { issueTarget } from '../../graph';

export interface ValidationDrawerProps {
    graph: FlowStudioGraph;
    validation: FlowStudioValidationResult;
    onPick(target: { nodeId?: string; edgeKey?: string }): void;
    onClose(): void;
}

/** Errors and warnings of the last validation, with their paths; picking one selects its node or edge. */
export function ValidationDrawer({ graph, validation, onPick, onClose }: ValidationDrawerProps) {
    const issues: FlowStudioValidationIssue[] = [...validation.errors, ...validation.warnings];
    return (
        <section className="fs-drawer" data-testid="validation-drawer" aria-label={t('editor.validation.title')}>
            <header className="fs-drawer__head">
                <h2 className="fs-drawer__title">{t('editor.validation.title')}</h2>
                <span className="fs-muted">{t('editor.validation.summary', { errors: validation.errors.length, warnings: validation.warnings.length })}</span>
                <span className="fs-grow" />
                <Button size="sm" variant="ghost" icon="x" iconOnly aria-label={t('editor.close')} data-testid="validation-close" onClick={onClose} />
            </header>
            {issues.length ? (
                <ul className="fs-drawer__list">
                    {issues.map((issue, index) => {
                        const target = issueTarget(graph, issue.path);
                        return (
                            <li key={index}>
                                <button type="button" className={`fs-issue-row fs-issue--${issue.kind}`} data-testid={`issue-${issue.kind}`} disabled={!target.nodeId && !target.edgeKey} onClick={() => onPick(target)}>
                                    <Icon name="alert" size={13} />
                                    <span className="fs-issue-row__text">
                                        <b>{issue.message}</b>
                                        <span className="mono">{issue.code} · {issue.path || '/'}</span>
                                        {issue.hint ? <span>{issue.hint}</span> : null}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="fs-ok" data-testid="validation-clean"><Icon name="check" size={13} /> {t('editor.validation.clean')}</p>
            )}
        </section>
    );
}
