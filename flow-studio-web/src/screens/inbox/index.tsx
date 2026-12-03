import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorText } from '../../api/client';
import type { ScreenProps } from '../../app/routes';
import { Icon, Pill } from '../../design';
import { t, useLocale } from '../../i18n';
import { InboxItemPanel } from './InboxItemPanel';
import { InboxList } from './InboxList';
import { INBOX_REFRESH_MS, inboxApi, inboxItemKey, type InboxItem } from './inbox-api';
import './inbox.css';

/** The item to select after `answered` leaves: the next one in the list, else the previous one. */
function nextAfter(items: InboxItem[], answered: InboxItem): InboxItem | undefined {
    const index = items.findIndex(item => inboxItemKey(item) === inboxItemKey(answered));
    const rest = items.filter(item => inboxItemKey(item) !== inboxItemKey(answered));
    if (index < 0) return rest[0];
    return rest[Math.min(index, rest.length - 1)];
}

/**
 * Needs you: every dialog and gate waiting in the workspace, answered in place. The selected item stays shown when
 * a refresh no longer lists it (answered elsewhere), so a late answer reports who answered instead of vanishing.
 */
export default function InboxScreen({ query }: ScreenProps) {
    useLocale();
    const wantedRun = query.get('run') ?? undefined;
    const [items, setItems] = useState<InboxItem[]>();
    const [error, setError] = useState<string>();
    const [selected, setSelected] = useState<InboxItem>();
    // Items answered here, hidden until the server stops listing them.
    const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
    const [now, setNow] = useState(() => Date.now());

    const load = useCallback(async () => {
        try {
            const page = await inboxApi.list();
            setItems(page.items);
            setError(undefined);
            setAnswered(current => {
                const listed = new Set(page.items.map(inboxItemKey));
                const kept = [...current].filter(key => listed.has(key));
                return kept.length === current.size ? current : new Set(kept);
            });
        } catch (failure) {
            setError(errorText(failure));
        }
        setNow(Date.now());
    }, []);

    useEffect(() => {
        void load();
        const timer = window.setInterval(() => { void load(); }, INBOX_REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [load]);

    const visible = useMemo(() => (items ?? []).filter(item => !answered.has(inboxItemKey(item))), [items, answered]);

    // `?run=<id>` selects that run's item once it is listed; otherwise the first item is selected when nothing is.
    const [pendingRun, setPendingRun] = useState(wantedRun);
    useEffect(() => { setPendingRun(wantedRun); }, [wantedRun]);
    useEffect(() => {
        if (!items) return;
        const wanted = pendingRun ? visible.find(item => item.runId === pendingRun) : undefined;
        if (pendingRun) setPendingRun(undefined);
        if (wanted) setSelected(wanted);
        else if (!selected && visible.length) setSelected(visible[0]);
    }, [items, visible, pendingRun]); // eslint-disable-line react-hooks/exhaustive-deps

    const onDone = useCallback((item: InboxItem) => {
        const key = inboxItemKey(item);
        setAnswered(current => new Set([...current, key]));
        setSelected(nextAfter(visible, item));
        void load();
    }, [load, visible]);

    const total = visible.length;
    return (
        <section className="fs-screen fs-inbox" data-testid="screen-inbox" aria-labelledby="screen-inbox-title">
            <header className="fs-screen__head">
                <h1 id="screen-inbox-title" className="fs-screen__title">{t('inbox.title')}</h1>
                {items ? <span data-testid="inbox-total"><Pill tone="amber">{t('inbox.waiting', { count: total })}</Pill></span> : null}
            </header>
            <p className="fs-screen__summary">{t('inbox.summary')}</p>
            {error ? <p className="fs-inbox-note fs-inbox-note--error" role="alert">{t('inbox.loadFailed', { error })}</p> : null}
            {!items ? (
                error ? null : <p className="fs-inbox-note" role="status">{t('inbox.loading')}</p>
            ) : !total && !selected ? (
                <div className="fs-inbox-empty" data-testid="inbox-empty">
                    <Icon name="check" size={20} />
                    <strong>{t('inbox.empty.title')}</strong>
                    <span>{t('inbox.empty.text')}</span>
                </div>
            ) : (
                <div className="fs-inbox-layout">
                    {total ? (
                        <InboxList items={visible} selectedKey={selected ? inboxItemKey(selected) : undefined} now={now} onSelect={setSelected} />
                    ) : (
                        <p className="fs-inbox-note" data-testid="inbox-empty">{t('inbox.empty.title')}</p>
                    )}
                    {selected ? <InboxItemPanel key={inboxItemKey(selected)} item={selected} now={now} onDone={onDone} /> : null}
                </div>
            )}
        </section>
    );
}
