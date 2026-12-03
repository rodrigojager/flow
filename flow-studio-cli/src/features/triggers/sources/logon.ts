import os from 'node:os';
import { isRecord, registerMessages, t } from 'flow-studio-shared';
import type { FlowLogonEventPayload, FlowTriggerSource } from '../types';

registerMessages('triggers', {
    en: { 'logon.summary': 'Logon of {user}' },
    'pt-BR': { 'logon.summary': 'Entrada de {user}' }
});

function currentUser(): string {
    try {
        return os.userInfo().username;
    } catch {
        return process.env.USERNAME || process.env.USER || '-';
    }
}

/**
 * Logon: a daemon started by the autostart entry (`flow daemon run --logon`) fires each enabled logon trigger once
 * for that start; `cursor.firedFor` holds the daemon start it fired for. A daemon started otherwise never fires.
 */
export const logonSource: FlowTriggerSource<'logon'> = {
    name: 'logon',
    kind: 'logon',
    async tick(host) {
        if (!host.startedAtLogon) return;
        for (const target of host.targets('logon')) {
            if (target.trigger.enabled === false) continue;
            const cursor = target.state.cursor;
            if (isRecord(cursor) && cursor.firedFor === host.startedAt) continue;
            target.state.cursor = { firedFor: host.startedAt };
            const user = currentUser();
            const payload: FlowLogonEventPayload = { at: host.startedAt, user };
            await host.fire(target, { payload: { ...payload }, summary: t('triggers.logon.summary', { user }) });
        }
    }
};
