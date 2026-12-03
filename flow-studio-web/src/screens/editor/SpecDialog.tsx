import { useEffect, useState } from 'react';
import type { FlowStudioGraph } from '@cybervinci/flow-shared';
import { Button, Field } from '../../design';
import { t } from '../../i18n';
import { graphStructureProblems } from './graphOps';
import { Modal } from './Modal';

export interface SpecDialogProps {
    open: boolean;
    onOpenChange(open: boolean): void;
    graph: FlowStudioGraph;
    /** Replaces the edited graph (one undo step). */
    onApply(graph: FlowStudioGraph): void;
    onSave(graph: FlowStudioGraph): void;
}

/** True when the Studio runs inside an IDE web view that can open the file (`flow-studio-open-graphspec`). */
const embedded = () => typeof window !== 'undefined' && window.parent !== window;

/** The whole GraphSpec as JSON: apply locally after version and structure checks, save, or open in the IDE. */
export function SpecDialog({ open, onOpenChange, graph, onApply, onSave }: SpecDialogProps) {
    const [text, setText] = useState('');
    const [error, setError] = useState<string>();
    useEffect(() => {
        if (open) {
            setText(JSON.stringify(graph, null, 2));
            setError(undefined);
        }
    }, [open, graph]);

    const parse = (): FlowStudioGraph | undefined => {
        let value: unknown;
        try {
            value = JSON.parse(text);
        } catch (reason) {
            setError(t('editor.spec.invalidJson', { detail: reason instanceof Error ? reason.message : String(reason) }));
            return undefined;
        }
        const problems = graphStructureProblems(value);
        if (problems.length) {
            setError(problems.map(problem => t(`editor.spec.problems.${problem}`)).join(' '));
            return undefined;
        }
        setError(undefined);
        return value as FlowStudioGraph;
    };

    return (
        <Modal
            open={open}
            onOpenChange={onOpenChange}
            title={t('editor.spec.title')}
            description={t('editor.spec.description')}
            testId="spec-dialog"
            wide
            footer={
                <>
                    {embedded() ? (
                        <Button icon="link" data-testid="spec-open-ide" onClick={() => window.parent.postMessage({ type: 'flow-studio-open-graphspec' }, '*')}>{t('editor.spec.openIde')}</Button>
                    ) : null}
                    <span className="fs-grow" />
                    <Button icon="check" data-testid="spec-apply" onClick={() => { const next = parse(); if (next) { onApply(next); onOpenChange(false); } }}>{t('editor.spec.apply')}</Button>
                    <Button variant="primary" icon="file" data-testid="spec-save" onClick={() => { const next = parse(); if (next) { onSave(next); onOpenChange(false); } }}>{t('editor.spec.save')}</Button>
                </>
            }
        >
            <Field label={t('editor.spec.json')} error={error}>
                <textarea className="fs-input mono fs-code fs-code--spec" data-testid="spec-json" spellCheck={false} value={text} onChange={event => setText(event.target.value)} />
            </Field>
        </Modal>
    );
}
