import { Icon, Pill, type IconName, type PillTone } from '../../design';
import { formatRemaining } from '../../dialog';
import { t } from '../../i18n';
import { inboxItemKey, type InboxItem } from './inbox-api';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const KIND_ICON: Record<InboxItem['kind'], IconName> = { form: 'form', review: 'eye', gate: 'shield' };
const KIND_TONE: Record<InboxItem['kind'], PillTone> = { form: 'blue', review: 'violet', gate: 'amber' };

/** The kind pill (Form, Review, Gate), shared by the list and the selected item's header. */
export function inboxKindPill(kind: InboxItem['kind']) {
    return <Pill tone={KIND_TONE[kind]} icon={KIND_ICON[kind]} testId="inbox-kind">{t(`inbox.kind.${kind}`)}</Pill>;
}

/** How long an item has waited: "just now", "12 min", "3 h", "2 d". */
export function waitedFor(since: string, now: number): string {
    const ms = Math.max(0, now - Date.parse(since));
    if (!Number.isFinite(ms) || ms < 60_000) return t('inbox.waited.now');
    if (ms < HOUR_MS) return t('inbox.waited.minutes', { count: Math.floor(ms / 60_000) });
    if (ms < DAY_MS) return t('inbox.waited.hours', { count: Math.floor(ms / HOUR_MS) });
    return t('inbox.waited.days', { count: Math.floor(ms / DAY_MS) });
}

/** "Due in …" for an item with a timeout, flagged urgent under one hour; undefined without a due time. */
export function dueText(dueAt: string | undefined, now: number): { text: string; urgent: boolean } | undefined {
    const due = dueAt ? Date.parse(dueAt) : Number.NaN;
    if (!Number.isFinite(due)) return undefined;
    const remaining = due - now;
    if (remaining <= 0) return { text: t('inbox.due.overdue'), urgent: true };
    return { text: t('inbox.due.in', { time: formatRemaining(remaining) }), urgent: remaining < HOUR_MS };
}

export function InboxList({ items, selectedKey, now, onSelect }: {
    items: InboxItem[];
    selectedKey?: string;
    now: number;
    onSelect(item: InboxItem): void;
}) {
    return (
        <ul className="fs-inbox-list" aria-label={t('inbox.list.label')} data-testid="inbox-list">
            {items.map(item => {
                const key = inboxItemKey(item);
                const due = dueText(item.dueAt, now);
                return (
                    <li key={key}>
                        <button
                            type="button"
                            className="fs-inbox-item"
                            aria-current={key === selectedKey ? 'true' : undefined}
                            data-testid="inbox-item"
                            data-run-id={item.runId}
                            onClick={() => onSelect(item)}
                        >
                            <span className="fs-inbox-item__top">
                                {inboxKindPill(item.kind)}
                                {due ? (
                                    <span className={`fs-inbox-due${due.urgent ? ' fs-inbox-due--urgent' : ''}`} data-testid="inbox-due">
                                        <Icon name="clock" size={12} />
                                        {due.text}
                                    </span>
                                ) : null}
                                <span className="fs-inbox-item__age">{waitedFor(item.since, now)}</span>
                            </span>
                            <strong className="fs-inbox-item__title">{item.title}</strong>
                            <span className="fs-inbox-item__where">{t('inbox.list.where', { flow: item.flowName, step: item.stepLabel })}</span>
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}
