/**
 * Live state of one run: the record from `GET /api/runs/{id}` kept current by the events stream
 * (`GET /api/runs/{id}/events`). Streamed events are appended at once (node states move without waiting for a
 * fetch); the record is fetched again, throttled, after events that change checkpoints, waiting or the result,
 * and when the stream ends. Actions call `refresh()`, which reopens the stream when the run runs again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FlowStudioRunEvent } from '@cybervinci/flow-shared';
import { ApiError, type RunRecord } from '../../api/client';
import { api } from '../../app/session';

export interface LiveRun {
    record?: RunRecord;
    /** Set when the run could not be loaded (`notFound` for a 404). */
    error?: { notFound: boolean; message: string };
    /** Fetches the record again; with `expectChange`, keeps looking briefly until the run moved (after an action). */
    refresh(options?: { expectChange?: boolean }): Promise<void>;
}

const REFRESH_KINDS = new Set([
    'checkpoint.created', 'gate.required', 'gate.resolved', 'wait.started', 'wait.resolved', 'dialog.opened', 'dialog.answered',
    'dialog.timeout', 'effect.completed', 'run.completed', 'run.failed', 'run.cancelled', 'run.resumed'
]);
const REFRESH_THROTTLE_MS = 250;

export function useRun(runId: string): LiveRun {
    const [record, setRecord] = useState<RunRecord>();
    const [error, setError] = useState<LiveRun['error']>();
    const stream = useRef<(() => void) | undefined>(undefined);
    const timer = useRef<number | undefined>(undefined);
    const alive = useRef(true);

    const closeStream = () => {
        stream.current?.();
        stream.current = undefined;
    };

    const fetchRecord = useCallback(async (): Promise<RunRecord | undefined> => {
        try {
            const { run } = await api().run(runId);
            if (!alive.current) return undefined;
            // A slower fetch must not drop events the stream already delivered.
            setRecord(current => (current && current.id === run.id && run.status === 'running' && current.events.length > run.events.length ? { ...run, events: current.events } : run));
            setError(undefined);
            return run;
        } catch (failure) {
            if (!alive.current) return undefined;
            setError({ notFound: failure instanceof ApiError && (failure.status === 404 || failure.status === 500), message: failure instanceof Error ? failure.message : String(failure) });
            return undefined;
        }
    }, [runId]);

    const scheduleFetch = useCallback(() => {
        if (timer.current !== undefined) return;
        timer.current = window.setTimeout(() => {
            timer.current = undefined;
            void fetchRecord();
        }, REFRESH_THROTTLE_MS);
    }, [fetchRecord]);

    const openStream = useCallback((from: RunRecord) => {
        if (stream.current || from.status !== 'running') return;
        stream.current = api().streamRunEvents(runId, {
            onEvent(event: FlowStudioRunEvent, cursor: number) {
                setRecord(current => {
                    if (!current || current.id !== runId) return current;
                    const index = cursor > 0 ? cursor - 1 : current.events.length;
                    if (index < current.events.length) return current;
                    return { ...current, events: [...current.events, event], updatedAt: event.at };
                });
                if (REFRESH_KINDS.has(event.kind)) scheduleFetch();
            },
            onDone() {
                stream.current = undefined;
                void fetchRecord().then(next => next && next.status === 'running' && openStream(next));
            },
            onError() {
                // EventSource retries by itself; a fetch keeps the record right meanwhile.
                scheduleFetch();
            }
        }, from.events.length);
    }, [fetchRecord, runId, scheduleFetch]);

    const latest = useRef<RunRecord | undefined>(undefined);
    latest.current = record;

    const refresh = useCallback(async (options: { expectChange?: boolean } = {}) => {
        const before = latest.current;
        let next = await fetchRecord();
        for (let attempt = 0; options.expectChange && before && next && attempt < 12; attempt += 1) {
            if (next.status !== before.status || next.events.length !== before.events.length) break;
            await new Promise(done => window.setTimeout(done, 250));
            if (!alive.current) return;
            next = await fetchRecord();
        }
        if (next) openStream(next);
    }, [fetchRecord, openStream]);

    useEffect(() => {
        alive.current = true;
        setRecord(undefined);
        setError(undefined);
        void refresh();
        return () => {
            alive.current = false;
            closeStream();
            if (timer.current !== undefined) window.clearTimeout(timer.current);
            timer.current = undefined;
        };
    }, [refresh]);

    return { record, error, refresh };
}
