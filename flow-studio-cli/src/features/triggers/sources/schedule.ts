import { registerMessages, runsBetween, t, type FlowStudioScheduleTrigger } from 'flow-studio-shared';
import type { FlowTriggerEvent, FlowTriggerHost, FlowTriggerSource } from '../types';

registerMessages('triggers', {
    en: { 'schedule.summary': 'scheduled for {scheduledFor}' },
    'pt-BR': { 'schedule.summary': 'agendado para {scheduledFor}' }
});

/** The daemon ticks every 30 seconds; a scheduled time older than two ticks when it is seen was missed. */
const ON_TIME_GRACE_MS = 60_000;
const DUE_BATCH = 1000;

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** The event of one scheduled time. */
export function scheduleEvent(scheduledFor: string): FlowTriggerEvent {
    return { payload: { scheduledFor }, summary: t('triggers.schedule.summary', { scheduledFor }) };
}

/** How many scheduled times fall in (after, until], and the latest of them. */
function dueTimes(trigger: FlowStudioScheduleTrigger, after: Date, until: Date): { count: number; latest?: Date } {
    let count = 0;
    let latest: Date | undefined;
    let cursor = after;
    for (let batch = 0; batch < 100; batch++) {
        const found = runsBetween(trigger, cursor, until, DUE_BATCH);
        if (!found.length) break;
        count += found.length;
        latest = found[found.length - 1];
        cursor = latest;
        if (found.length < DUE_BATCH) break;
    }
    return { count, latest };
}

/**
 * Schedules: the due times since `lastHandled` (owned here), with catch-up after a sleep and the missed count.
 * Disabled, paused and newly seen triggers do not accumulate missed times.
 */
export const scheduleSource: FlowTriggerSource<'schedule'> = {
    name: 'schedule',
    kind: 'schedule',
    async tick(host: FlowTriggerHost, now: Date) {
        const nowIso = now.toISOString();
        for (const target of host.targets('schedule')) {
            const { state, trigger, subject } = target;
            try {
                if (trigger.enabled === false || host.paused() || !state.lastHandled) {
                    state.lastHandled = nowIso;
                    continue;
                }
                const due = dueTimes(trigger, new Date(state.lastHandled), now);
                if (!due.count) continue;
                const latest = due.latest!;
                state.lastHandled = latest.toISOString();
                const onTime = now.getTime() - latest.getTime() <= ON_TIME_GRACE_MS;
                const missed = onTime ? due.count - 1 : due.count;
                if (onTime) {
                    if (missed > 0) {
                        await host.record(target, { decision: 'missed', missed });
                        await host.log('missed', subject, t('schedule.logMissed', { count: missed }));
                    }
                    await host.fire(target, scheduleEvent(latest.toISOString()), 'ran');
                } else if ((trigger.catchUp || 'once') === 'once') {
                    const entry = await host.fire(target, scheduleEvent(latest.toISOString()), 'caught-up');
                    if (missed && entry.decision === 'caught-up') entry.missed = missed;
                } else {
                    await host.record(target, { decision: 'missed', missed });
                    await host.log('missed', subject, t('schedule.logMissed', { count: missed }));
                }
            } catch (error) {
                await host.record(target, { decision: 'failed', reason: errorText(error) });
                await host.log('failed', subject, errorText(error));
            }
        }
    },
    status: () => ({ state: 'on' })
};
