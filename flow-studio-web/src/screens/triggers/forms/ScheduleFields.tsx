import { Chips, CodeBox, Field, Segmented, Toggle } from '../../../design';
import { currentLocale, t } from '../../../i18n';
import { CATCH_UPS, DAYS, FREQUENCIES, timeZoneGroups, timeZones, type ScheduleForm, type TriggerListing } from '../model';

const ZONES = timeZones();

/** Formats a server time in the trigger's time zone; the browser never computes schedule times. */
export function formatInZone(iso: string, tz: string): string {
    try {
        return new Intl.DateTimeFormat(currentLocale(), { timeZone: tz || undefined, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    } catch {
        return iso;
    }
}

export interface ScheduleFieldsProps {
    value: ScheduleForm;
    onChange(patch: Partial<ScheduleForm>): void;
}

/** The schedule's own fields: time zone, frequency, every or cron, window, days and catch-up. */
export function ScheduleFields({ value, onChange }: ScheduleFieldsProps) {
    const everyBased = value.frequency !== 'cron';
    return (
        <>
            <div className="fs-trg-grid">
                <Field label={t('triggers.schedule.tz')} help={t('triggers.schedule.tzHelp')}>
                    <select className="fs-input" data-testid="trigger-tz" value={value.tz} onChange={event => onChange({ tz: event.target.value })}>
                        {timeZoneGroups(ZONES, value.tz).map(group => {
                            const options = group.zones.map(zone => <option key={zone.value} value={zone.value}>{zone.label}</option>);
                            return group.region ? <optgroup key={group.region} label={group.region}>{options}</optgroup> : options;
                        })}
                    </select>
                </Field>
                <div className="fs-trg-row">
                    <span className="fs-field__label">{t('triggers.schedule.frequency')}</span>
                    <Segmented
                        label={t('triggers.schedule.frequency')}
                        testId="trigger-frequency"
                        value={value.frequency}
                        options={FREQUENCIES.map(item => ({ value: item, label: t(`triggers.frequency.${item}`) }))}
                        onChange={frequency => onChange({ frequency })}
                    />
                </div>
            </div>

            {everyBased ? (
                <>
                    <div className="fs-trg-grid">
                        <Field label={t('triggers.schedule.every')} help={t(`triggers.schedule.everyHelp.${value.frequency}`)}>
                            <input className="fs-input" data-testid="trigger-every" type="number" min={1} inputMode="numeric" value={value.amount} onChange={event => onChange({ amount: event.target.value })} />
                        </Field>
                        <div className="fs-trg-window">
                            <Toggle checked={value.windowOn} onChange={windowOn => onChange({ windowOn })}>{t('triggers.schedule.window')}</Toggle>
                            {value.windowOn ? (
                                <div className="fs-trg-window__times">
                                    <Field label={t('triggers.schedule.from')}>
                                        <input className="fs-input" data-testid="trigger-from" type="time" value={value.from} onChange={event => onChange({ from: event.target.value })} />
                                    </Field>
                                    <Field label={t('triggers.schedule.to')}>
                                        <input className="fs-input" data-testid="trigger-to" type="time" value={value.to} onChange={event => onChange({ to: event.target.value })} />
                                    </Field>
                                </div>
                            ) : <p className="fs-trg-hint">{t('triggers.schedule.windowOff')}</p>}
                        </div>
                    </div>
                    <div className="fs-trg-row" data-testid="trigger-days">
                        <span className="fs-field__label">{t('triggers.schedule.days')}</span>
                        <Chips label={t('triggers.schedule.days')} options={DAYS.map(item => ({ value: item, label: t(`triggers.days.${item}`) }))} selected={value.days} onChange={days => onChange({ days })} />
                        <span className="fs-trg-hint">{value.days.length ? null : t('triggers.schedule.everyDay')}</span>
                    </div>
                </>
            ) : (
                <Field label={t('triggers.schedule.cron')} help={t('triggers.schedule.cronHelp')}>
                    <input className="fs-input mono" data-testid="trigger-cron" value={value.cron} placeholder="0 7 * * 1-5" onChange={event => onChange({ cron: event.target.value })} />
                </Field>
            )}

            <div className="fs-trg-row">
                <span className="fs-field__label">{t('triggers.schedule.catchUp')}</span>
                <Segmented label={t('triggers.schedule.catchUp')} testId="trigger-catchup" value={value.catchUp} options={CATCH_UPS.map(item => ({ value: item, label: t(`triggers.catchUp.${item}`) }))} onChange={catchUp => onChange({ catchUp })} />
                <span className="fs-trg-hint">{t(`triggers.catchUpHelp.${value.catchUp}`)}</span>
            </div>
        </>
    );
}

/** The generated cron and the next three runs, exactly as the server computed them for the saved schedule. */
export function SchedulePreview({ listing, dirty, isNew }: { listing?: TriggerListing; dirty: boolean; isNew: boolean }) {
    return (
        <section className="fs-trg-preview" data-testid="schedule-preview" aria-labelledby="schedule-preview-title" data-stale={dirty || isNew ? 'true' : undefined}>
            <h3 id="schedule-preview-title" className="fs-trg-preview__title">{t('triggers.preview.title')}</h3>
            {!listing ? (
                <p className="fs-trg-hint" data-testid="preview-empty">{t('triggers.preview.saveFirst')}</p>
            ) : (
                <>
                    {dirty ? <p className="fs-trg-hint" data-testid="preview-stale">{t('triggers.preview.stale')}</p> : null}
                    {listing.invalid ? <p className="fs-trg-invalid" role="alert" data-testid="preview-invalid">{t('triggers.preview.invalid', { reason: listing.invalid })}</p> : null}
                    <div className="fs-trg-preview__cron">
                        <span className="fs-field__label">{t('triggers.preview.cron')}</span>
                        <div data-testid="generated-cron"><CodeBox label={t('triggers.preview.cron')} code={listing.cron ?? '-'} /></div>
                        <span className="fs-trg-hint">{t('triggers.preview.tz', { tz: listing.tz })}</span>
                    </div>
                    <div>
                        <span className="fs-field__label">{t('triggers.preview.next')}</span>
                        {listing.nextRuns.length ? (
                            <ol className="fs-trg-next" data-testid="next-runs">
                                {listing.nextRuns.slice(0, 3).map(time => (
                                    <li key={time} data-testid="next-run" data-time={time}>
                                        <span>{formatInZone(time, listing.tz)}</span>
                                        <span className="fs-trg-hint mono">{time}</span>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <p className="fs-trg-hint" data-testid="next-runs-none">{listing.enabled ? t('triggers.preview.none') : t('triggers.preview.disabled')}</p>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}
