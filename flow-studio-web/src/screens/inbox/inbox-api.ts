import { api } from '../../app/session';
import type { RunWaitingItem } from '../runs/runs-api';

/** How often the list and the menu counter refresh (the counter drops within five seconds of an answer). */
export const INBOX_REFRESH_MS = 3_000;

/** One dialog or gate waiting for a person; mirrors `FlowInboxItem` of the CLI's `inbox` feature. */
export interface InboxItem extends RunWaitingItem {
    runId: string;
    flowId: string;
    flowName: string;
}

export interface InboxPage {
    ok: boolean;
    items: InboxItem[];
    total: number;
}

/** The identity of an item: a run waits on one step at a time, and the step changes after each answer. */
export function inboxItemKey(item: Pick<InboxItem, 'runId' | 'stepId'>): string {
    return `${item.runId}:${item.stepId}`;
}

/** Routes of the `inbox` feature of the CLI (`flow-studio-cli/src/features/inbox/`). */
export const inboxApi = {
    /** Every dialog and gate waiting in the workspace, by due time and then by age, with the total. */
    list: () => api().request<InboxPage>('GET', '/api/inbox')
};
