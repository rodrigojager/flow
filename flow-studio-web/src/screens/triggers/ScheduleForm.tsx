import { useId } from 'react';
import { Button, Chips, CodeBox, Field, Pill, Segmented, Toggle } from '../../design';
import { currentLocale, t } from '../../i18n';
import { CATCH_UPS, DAYS, FREQUENCIES, MODES, NOTIFY_ON, OVERLAPS, timeZones, type ScheduleForm, type TriggerListing } from './model';

export interface ScheduleFormProps {
    form: ScheduleForm;
    onChange(patch: Partial<ScheduleForm>): void;
    /** Preset names of the graph's Entry. */
    presets: string[];
    /** The saved trigger as the server lists it (generated cron, next runs); absent before the first save. */
    listing?: TriggerListing;
    dirty: boolean;
    isNew: boolean;
    busy: boolean;
    errors: string[];
    onSave(): void;
    onRemove(): void;
    onRunNow(): void;
}

const ZONES = timeZones();

/** Formats a server time in the trigger's time zone; the browser never computes schedule times. */
export function formatInZone(iso: string, tz: string): string {
    try {
        return new Intl.DateTimeFormat(currentLocale(), { timeZone: tz, weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    } catch {
        return iso;
    }
}

/** The schedule editor: frequency, window, days, time zone, preset, overlap, catch-up, budget, mode and notify on. */
export function ScheduleFormCard({ form, onChange, presets, listing, dirty, isNew, busy, errors, onSave, onRemove, onRunNow }: ScheduleFormProps) {
    const zonesId = useId();
    const everyBased = form.frequency !== 'cron';
    return (
        <section className="fs-trg-card" data-testid="schedule-form" aria-labelledby="schedule-form-title">
            <header className="fs-trg-card__head">
                <h2 id="schedule-form-title" className="fs-trg-card__title">{isNew ? t('triggers.form.newTitle') : t('triggers.form.title', { id: form.id })}</h2>
                {dirty ? <Pill tone="amber">{t('triggers.form.unsaved')}</Pill> : null}
                <span className="fs-grow" />
                <Toggle checked={form.enabled} onChange={enabled => onChange({ enabled })}>{t('triggers.form.enabled')}</Toggle>
            </header>

            <div className="fs-trg-grid">
                <Field label={t('triggers.form.id')} help={t('triggers.form.idHelp')}>
                    <input className="fs-input mono" data-testid="trigger-id" value={form.id} onChange={event => onChange({ id: event.target.value })} />
                </Field>
                <Field label={t('triggers.form.tz')} help={t('triggers.form.tzHelp')}>
                    <input className="fs-input" data-testid="trigger-tz" list={zonesId} value={form.tz} onChange={event => onChange({ tz: event.target.value })} />
                </Field>
                <datalist id={zonesId}>{ZONES.map(zone => <option key={zone} value={zone} />)}</datalist>
            </div>

            <div className="fs-trg-row">
                <span className="fs-field__label">{t('triggers.form.frequency')}</span>
                <Segmented
                    label={t('triggers.form.frequency')}
                    testId="trigger-frequency"
                    value={form.frequency}
                    options={FREQUENCIES.map(value => ({ value, label: t(`triggers.frequency.${value}`) }))}
                    onChange={frequency => onChange({ frequency })}
                />
            </div>

            {everyBased ? (
                <>
                    <div className="fs-trg-grid">
                        <Field label={t('triggers.form.every')} help={t(`triggers.form.everyHelp.${form.frequency}`)}>
                            <input className="fs-input" data-testid="trigger-every" type="number" min={1} inputMode="numeric" value={form.amount} onChange={event => onChange({ amount: event.target.value })} />
                        </Field>
                        <div className="fs-trg-window">
                            <Toggle checked={form.windowOn} onChange={windowOn => onChange({ windowOn })}>{t('triggers.form.window')}</Toggle>
                            {form.windowOn ? (
                                <div className="fs-trg-window__times">
                                    <Field label={t('triggers.form.from')}>
                                        <input className="fs-input" data-testid="trigger-from" type="time" value={form.from} onChange={event => onChange({ from: event.target.value })} />
                                    </Field>
                                    <Field label={t('triggers.form.to')}>
                                        <input className="fs-input" data-testid="trigger-to" type="time" value={form.to} onChange={event => onChange({ to: event.target.value })} />
                                    </Field>
                                </div>
                            ) : <p className="fs-trg-hint">{t('triggers.form.windowOff')}</p>}
                        </div>
                    </div>
                    <div className="fs-trg-row" data-testid="trigger-days">
                        <span className="fs-field__label">{t('triggers.form.days')}</span>
                        <Chips label={t('triggers.form.days')} options={DAYS.map(value => ({ value, label: t(`triggers.days.${value}`) }))} selected={form.days} onChange={days => onChange({ days })} />
                        <span className="fs-trg-hint">{form.days.length ? null : t('triggers.form.everyDay')}</span>
                    </div>
                </>
            ) : (
                <Field label={t('triggers.form.cron')} help={t('triggers.form.cronHelp')}>
                    <input className="fs-input mono" data-testid="trigger-cron" value={form.cron} placeholder="0 7 * * 1-5" onChange={event => onChange({ cron: event.target.value })} />
                </Field>
            )}

            <div className="fs-trg-grid">
                <Field label={t('triggers.form.preset')} help={t('triggers.form.presetHelp')}>
                    <select className="fs-input" data-testid="trigger-preset" value={form.preset} onChange={event => onChange({ preset: event.target.value })}>
                        <option value="">{t('triggers.form.noPreset')}</option>
                        {[...new Set([...presets, ...(form.preset ? [form.preset] : [])])].map(name => <option key={name} value={name}>{name}</option>)}
                    </select>
                </Field>
                <div className="fs-trg-row">
                    <span className="fs-field__label">{t('triggers.form.mode')}</span>
                    <Segmented label={t('triggers.form.mode')} testId="trigger-mode" value={form.mode} options={MODES.map(value => ({ value, label: t(`triggers.mode.${value}`) }))} onChange={mode => onChange({ mode })} />
                </div>
            </div>

            <div className="fs-trg-grid">
                <div className="fs-trg-row">
                    <span className="fs-field__label">{t('triggers.form.overlap')}</span>
                    <Segmented label={t('triggers.form.overlap')} testId="trigger-overlap" value={form.overlap} options={OVERLAPS.map(value => ({ value, label: t(`triggers.overlap.${value}`) }))} onChange={overlap => onChange({ overlap })} />
                    <span className="fs-trg-hint">{t(`triggers.overlapHelp.${form.overlap}`)}</span>
                </div>
                <div className="fs-trg-row">
                    <span className="fs-field__label">{t('triggers.form.catchUp')}</span>
                    <Segmented label={t('triggers.form.catchUp')} testId="trigger-catchup" value={form.catchUp} options={CATCH_UPS.map(value => ({ value, label: t(`triggers.catchUp.${value}`) }))} onChange={catchUp => onChange({ catchUp })} />
                    <span className="fs-trg-hint">{t(`triggers.catchUpHelp.${form.catchUp}`)}</span>
                </div>
            </div>

            <div className="fs-trg-grid">
                <Field label={t('triggers.form.maxCost')} help={t('triggers.form.budgetHelp')}>
                    <input className="fs-input" data-testid="trigger-max-cost" type="number" min={0} step="0.01" value={form.maxCostUsd} onChange={event => onChange({ maxCostUsd: event.target.value })} />
                </Field>
                <Field label={t('triggers.form.maxSteps')}>
                    <input className="fs-input" data-testid="trigger-max-steps" type="number" min={1} step={1} value={form.maxSteps} onChange={event => onChange({ maxSteps: event.target.value })} />
                </Field>
            </div>

            <div className="fs-trg-row" data-testid="trigger-notify">
                <span className="fs-field__label">{t('triggers.form.notifyOn')}</span>
                <Chips label={t('triggers.form.notifyOn')} options={NOTIFY_ON.map(value => ({ value, label: t(`triggers.notifyOn.${value}`) }))} selected={form.notifyOn} onChange={notifyOn => onChange({ notifyOn })} />
            </div>

            {errors.length ? (
                <ul className="fs-trg-errors" role="alert" data-testid="schedule-errors">
                    {errors.map(error => <li key={error}>{error}</li>)}
                </ul>
            ) : null}

            <PreviewPanel listing={listing} dirty={dirty} isNew={isNew} />

            <footer className="fs-trg-actions">
                {!isNew ? <Button variant="danger" icon="trash" data-testid="trigger-remove" disabled={busy} onClick={onRemove}>{t('triggers.form.remove')}</Button> : null}
                <span className="fs-grow" />
                {!isNew ? <Button icon="play" data-testid="trigger-run-now" disabled={busy || dirty} onClick={onRunNow}>{t('triggers.form.runNow')}</Button> : null}
                <Button variant="primary" icon="file" data-testid="trigger-save" disabled={busy || (!dirty && !isNew)} onClick={onSave}>{t('triggers.form.save')}</Button>
            </footer>
        </section>
    );
}

/** The generated cron and the next three runs, exactly as the server computed them for the saved trigger. */
function PreviewPanel({ listing, dirty, isNew }: { listing?: TriggerListing; dirty: boolean; isNew: boolean }) {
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
