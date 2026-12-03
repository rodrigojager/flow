import type { GraphListing } from '../../api/client';
import { Chips, Icon } from '../../design';
import { t } from '../../i18n';
import type { RunOriginKind, RunStatus } from './runs-api';

export type RunPeriod = 'today' | '7d' | '30d' | 'all';
export type StatusFilter = RunStatus | 'all';

export const RUN_STATUSES: readonly RunStatus[] = ['running', 'waiting', 'completed', 'failed', 'cancelled'];
export const RUN_ORIGINS: readonly RunOriginKind[] = ['manual', 'schedule', 'api'];
export const RUN_PERIODS: readonly RunPeriod[] = ['today', '7d', '30d', 'all'];

/** The filters of the screen, as kept in the address (`?status=&flow=&origin=&period=&q=`). */
export interface RunsFilterState {
    status: StatusFilter;
    /** Graph id; empty for every flow. */
    flow: string;
    origin: RunOriginKind | '';
    period: RunPeriod;
    q: string;
}

export interface RunsFiltersProps {
    filters: RunsFilterState;
    /** The search box's text, ahead of `filters.q` while typing. */
    search: string;
    onSearch(text: string): void;
    onChange(patch: Partial<RunsFilterState>): void;
    flows: GraphListing[];
    /** Per status under the other filters; undefined until the first page arrives. */
    counts?: Record<RunStatus, number>;
}

/** Search, Flow, Origin and Period, then the status chips with their counts. */
export function RunsFilters({ filters, search, onSearch, onChange, flows, counts }: RunsFiltersProps) {
    const total = counts ? RUN_STATUSES.reduce((sum, status) => sum + (counts[status] ?? 0), 0) : undefined;
    const chip = (label: string, count: number | undefined) => (
        <>
            {label}
            <span className="rn-chip__count">{count ?? ''}</span>
        </>
    );
    return (
        <div className="rn-filters" data-testid="runs-filters">
            <div className="rn-filters__row">
                <label className="rn-search">
                    <span className="sr-only">{t('runs.filters.search')}</span>
                    <Icon name="search" size={14} />
                    <input className="fs-input" type="search" data-testid="runs-search" value={search} placeholder={t('runs.filters.searchPlaceholder')} onChange={event => onSearch(event.target.value)} />
                </label>
                <label className="rn-select">
                    {t('runs.filters.flow')}
                    <select className="fs-input" data-testid="runs-flow" value={filters.flow} onChange={event => onChange({ flow: event.target.value })}>
                        <option value="">{t('runs.filters.allFlows')}</option>
                        {flows.map(flow => <option key={flow.path} value={flow.id}>{flow.name}</option>)}
                        {filters.flow && !flows.some(flow => flow.id === filters.flow) ? <option value={filters.flow}>{filters.flow}</option> : null}
                    </select>
                </label>
                <label className="rn-select">
                    {t('runs.filters.origin')}
                    <select className="fs-input" data-testid="runs-origin" value={filters.origin} onChange={event => onChange({ origin: event.target.value as RunOriginKind | '' })}>
                        <option value="">{t('runs.filters.anyOrigin')}</option>
                        {RUN_ORIGINS.map(origin => <option key={origin} value={origin}>{t(`runs.origin.${origin}`)}</option>)}
                    </select>
                </label>
                <label className="rn-select">
                    {t('runs.filters.period')}
                    <select className="fs-input" data-testid="runs-period" value={filters.period} onChange={event => onChange({ period: event.target.value as RunPeriod })}>
                        {RUN_PERIODS.map(period => <option key={period} value={period}>{t(`runs.period.${period}`)}</option>)}
                    </select>
                </label>
            </div>
            <div data-testid="runs-status-chips">
                <Chips<StatusFilter>
                    single
                    label={t('runs.filters.statusGroup')}
                    selected={[filters.status]}
                    onChange={selected => onChange({ status: selected[0] ?? 'all' })}
                    options={[
                        { value: 'all', label: chip(t('runs.filters.all'), total) },
                        ...RUN_STATUSES.map(status => ({ value: status, label: chip(t(`runs.status.${status}`), counts?.[status]) }))
                    ]}
                />
            </div>
        </div>
    );
}
