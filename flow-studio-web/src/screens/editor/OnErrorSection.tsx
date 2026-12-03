/**
 * The On error section of every node's inspector (ADR-0019): retry times, delay and backoff, then what happens
 * (stop, continue with a default output, go to another node).
 */
import type { FlowStudioNode, FlowStudioOnError } from 'flow-studio-shared';
import { t } from '../../i18n';
import { FieldList, type FieldEnvironment } from './FieldControls';
import { ON_ERROR_FIELDS } from './fields';

type Bag = Record<string, unknown>;

/**
 * Keeps `onError` in the GraphSpec's shape while it is edited: a retry always has `times` and `delayMs`, an empty
 * retry is dropped, `goto` and `output` stay only with the `then` that uses them, and an empty `onError` is removed.
 */
export function normalizeOnError(node: Bag): Bag {
    const onError = node.onError as FlowStudioOnError | undefined;
    if (!onError) return node;
    const next: FlowStudioOnError = { ...onError };
    if (next.retry) {
        const retry = { ...next.retry, times: next.retry.times ?? 0, delayMs: next.retry.delayMs ?? 0 };
        if (!retry.times && !retry.delayMs && !retry.backoff) delete next.retry;
        else next.retry = retry;
    }
    if (next.then !== 'goto') delete next.goto;
    if (next.then !== 'continue') delete next.output;
    const copy: Bag = { ...node };
    if (Object.keys(next).length) copy.onError = next;
    else delete copy.onError;
    return copy;
}

export function OnErrorSection({ node, environment }: { node: FlowStudioNode; environment: FieldEnvironment }) {
    const then = node.onError?.then ?? 'stop';
    const specs = ON_ERROR_FIELDS.filter(spec => spec.kind === 'section'
        || (spec.path !== 'onError.goto' || then === 'goto') && (spec.path !== 'onError.output' || then === 'continue'));
    return (
        <div className="fs-onerror" data-testid="on-error-section" data-then={then}>
            <FieldList specs={specs} target={node as unknown as Bag} onChange={(next, path) => environment.commit(normalizeOnError(next), `${environment.ownerId}:${path}`)} />
            <p className="fs-note">{t(`editor.onError.help.${then}`)}</p>
        </div>
    );
}
