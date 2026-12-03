import { tunnelModule } from '../tunnel';
import type { FlowDaemonModule, FlowTriggerSource } from '../types';
import { emailSource } from './email';
import { folderSource } from './folder';
import { gitSource } from './git';
import { logonSource } from './logon';
import { runSource } from './run';
import { scheduleSource } from './schedule';
import { telegramSource } from './telegram';
import { webhookSource } from './webhook';

/** One source per trigger kind, in the order of `FLOW_STUDIO_TRIGGER_KINDS`. */
export const TRIGGER_SOURCES: readonly FlowTriggerSource[] = [
    scheduleSource, webhookSource, folderSource, runSource, emailSource, gitSource, logonSource, telegramSource
] as unknown as readonly FlowTriggerSource[];

/** Every module the daemon runs: the trigger sources, then the tunnel. */
export const DAEMON_MODULES: readonly FlowDaemonModule[] = [...TRIGGER_SOURCES, tunnelModule];

export function sourceOf(kind: string): FlowTriggerSource | undefined {
    return TRIGGER_SOURCES.find(source => source.kind === kind);
}
