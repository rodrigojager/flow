import { Button, Chips, Field, Icon, Pill, Segmented, Toggle } from '../../design';
import { TRIGGER_KIND_ICON } from '../../graph/GraphNodes';
import { t } from '../../i18n';
import { EmailFields } from './forms/EmailFields';
import { FolderFields } from './forms/FolderFields';
import { GitFields } from './forms/GitFields';
import { RunFields } from './forms/RunFields';
import { ScheduleFields, SchedulePreview } from './forms/ScheduleFields';
import { TelegramFields } from './forms/TelegramFields';
import { WebhookFields } from './forms/WebhookFields';
import { MODES, NOTIFY_ON, OVERLAPS, type KindForms, type TriggerForm, type TriggerListing } from './model';

export interface TriggerFormCardProps {
    form: TriggerForm;
    onChange(patch: Partial<TriggerForm>): void;
    /** Preset names of the graph's Entry. */
    presets: string[];
    /** The saved trigger as the server lists it (generated cron, next runs, address); absent before the first save. */
    listing?: TriggerListing;
    /** The graph's id (the Telegram command's default). */
    graphId?: string;
    /** The other flows of the workspace, for "after another flow". */
    otherFlows: Array<{ id: string; name: string }>;
    dirty: boolean;
    isNew: boolean;
    busy: boolean;
    errors: string[];
    onSave(): void;
    onRemove(): void;
    onRunNow(): void;
    onTest(): void;
}

/** The fields of the form's kind; logon has none. */
function KindFields({ form, onChange, listing, graphId, otherFlows }: Pick<TriggerFormCardProps, 'form' | 'onChange' | 'listing' | 'graphId' | 'otherFlows'>) {
    const part = <K extends keyof KindForms>(kind: K) => (patch: Partial<KindForms[K]>) => onChange({ [kind]: { ...form[kind], ...patch } } as Partial<TriggerForm>);
    switch (form.kind) {
        case 'schedule': return <ScheduleFields value={form.schedule} onChange={part('schedule')} />;
        case 'webhook': return <WebhookFields value={form.webhook} onChange={part('webhook')} listing={listing} />;
        case 'folder': return <FolderFields value={form.folder} onChange={part('folder')} />;
        case 'run': return <RunFields value={form.run} onChange={part('run')} flows={otherFlows} />;
        case 'email': return <EmailFields value={form.email} onChange={part('email')} />;
        case 'git': return <GitFields value={form.git} onChange={part('git')} />;
        case 'telegram': return <TelegramFields value={form.telegram} onChange={part('telegram')} graphId={graphId} />;
        case 'logon': return <p className="fs-trg-hint" data-testid="logon-help">{t('triggers.logon.help')}</p>;
    }
}

/**
 * One trigger of any kind: id and enabled, the kind's fields, then the shared fields (preset, mode, overlap, budget,
 * notify on). Save, Remove, Test for every kind; Run now for schedules only.
 */
export function TriggerFormCard(props: TriggerFormCardProps) {
    const { form, onChange, presets, listing, dirty, isNew, busy, errors, onSave, onRemove, onRunNow, onTest } = props;
    const kindLabel = t(`triggers.kind.${form.kind}.label`);
    const isSchedule = form.kind === 'schedule';
    return (
        <section className="fs-trg-card" data-testid="schedule-form" data-kind={form.kind} aria-labelledby="schedule-form-title">
            <header className="fs-trg-card__head">
                <span className="fs-trg-kind__icon" aria-hidden="true"><Icon name={TRIGGER_KIND_ICON[form.kind]} size={16} /></span>
                <h2 id="schedule-form-title" className="fs-trg-card__title">{isNew ? t(`triggers.kind.${form.kind}.new`) : t('triggers.form.title', { kind: kindLabel, id: form.id })}</h2>
                {dirty ? <Pill tone="amber">{t('triggers.form.unsaved')}</Pill> : null}
                <span className="fs-grow" />
                <Toggle checked={form.enabled} onChange={enabled => onChange({ enabled })}>{t('triggers.form.enabled')}</Toggle>
            </header>

            <div className="fs-trg-grid">
                <Field label={t('triggers.form.id')} help={t('triggers.form.idHelp')}>
                    <input className="fs-input mono" data-testid="trigger-id" value={form.id} onChange={event => onChange({ id: event.target.value })} />
                </Field>
            </div>

            <KindFields {...props} />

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

            <div className="fs-trg-row">
                <span className="fs-field__label">{t('triggers.form.overlap')}</span>
                <Segmented label={t('triggers.form.overlap')} testId="trigger-overlap" value={form.overlap} options={OVERLAPS.map(value => ({ value, label: t(`triggers.overlap.${value}`) }))} onChange={overlap => onChange({ overlap })} />
                <span className="fs-trg-hint">{t(`triggers.overlapHelp.${form.overlap}`)}</span>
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

            {isSchedule ? <SchedulePreview listing={listing} dirty={dirty} isNew={isNew} /> : null}
            {!isSchedule && listing?.invalid ? <p className="fs-trg-invalid" role="alert" data-testid="trigger-invalid">{t('triggers.preview.invalid', { reason: listing.invalid })}</p> : null}
            {!isSchedule && listing?.queuedEvents ? <p className="fs-trg-hint" data-testid="trigger-queued">{t('triggers.form.queued', { count: listing.queuedEvents })}</p> : null}

            <footer className="fs-trg-actions">
                {!isNew ? <Button variant="danger" icon="trash" data-testid="trigger-remove" disabled={busy} onClick={onRemove}>{t('triggers.form.remove')}</Button> : null}
                <span className="fs-grow" />
                {!isNew ? <Button icon="zap" data-testid="trigger-test" disabled={busy || dirty} title={t('triggers.form.testHelp')} onClick={onTest}>{t('triggers.form.test')}</Button> : null}
                {!isNew && isSchedule ? <Button icon="play" data-testid="trigger-run-now" disabled={busy || dirty} onClick={onRunNow}>{t('triggers.form.runNow')}</Button> : null}
                <Button variant="primary" icon="file" data-testid="trigger-save" disabled={busy || (!dirty && !isNew)} onClick={onSave}>{t('triggers.form.save')}</Button>
            </footer>
        </section>
    );
}
