import { Button, Field, Icon, type IconName } from '../../design';
import { t } from '../../i18n';
import { AppIcon } from './WindowsPreview';
import { megabytes, type PackForm, type PackOutput, type PackResult, type PackRuntime } from './model';

export type ActionNotice = { tone: 'ok' | 'error' | 'info'; text: string };

export interface GenerateStepProps {
    form: PackForm;
    change(patch: Partial<PackForm>): void;
    name: string;
    iconUrl?: string;
    /** Seconds since Generate was pressed, while the build runs. */
    elapsed?: number;
    produced?: PackResult;
    error?: string;
    action?: ActionNotice;
    canGenerate: boolean;
    actionBusy: boolean;
    onGenerate(): void;
    onReveal(): void;
    onTest(): void;
}

/** A large radio card of the v3 mock (format and engine choices). */
function Choice<T extends string>({ group, value, current, icon, title, badge, help, disabled, onPick }: {
    group: string; value: T; current: T; icon: IconName; title: string; badge?: string; help: string; disabled?: boolean; onPick(value: T): void;
}) {
    return (
        <button type="button" role="radio" aria-checked={current === value} disabled={disabled} className="fs-pack-card" data-testid={`${group}-${value}`} onClick={() => onPick(value)}>
            <Icon name={icon} size={20} />
            <b>{title}{badge ? <span className="fs-pack-card__badge">{badge}</span> : null}</b>
            <span>{help}</span>
        </button>
    );
}

/** Step 4: installer or portable, embedded or shared engine with the expected size of each, output folder, the build. */
export function GenerateStep({ form, change, name, iconUrl, elapsed, produced, error, action, canGenerate, actionBusy, onGenerate, onReveal, onTest }: GenerateStepProps) {
    const building = elapsed !== undefined;
    const pickOutput = (output: PackOutput) => change(output === 'portable' ? { output, runtime: 'embedded' } : { output });
    const pickRuntime = (runtime: PackRuntime) => change({ runtime });
    return (
        <div className="fs-pack-pane" data-testid="pack-step-generate">
            <h2 className="fs-pack-pane__title">{t('pack.steps.generate')}</h2>
            <p className="fs-pack-pane__lead">{t('pack.generate.lead')}</p>

            <div className="fs-pack-cards" role="radiogroup" aria-label={t('pack.generate.format')}>
                <Choice group="pack-output" value="installer" current={form.output} icon="package" title={t('pack.generate.installer')} badge={t('pack.generate.recommended')} help={t('pack.generate.installerHelp')} onPick={pickOutput} />
                <Choice group="pack-output" value="portable" current={form.output} icon="zap" title={t('pack.generate.portable')} help={t('pack.generate.portableHelp')} onPick={pickOutput} />
            </div>

            <div className="fs-pack-cards" role="radiogroup" aria-label={t('pack.generate.runtime')}>
                <Choice group="pack-runtime" value="embedded" current={form.output === 'portable' ? 'embedded' : form.runtime} icon="package" title={t('pack.generate.embedded')} help={t('pack.generate.embeddedHelp')} onPick={pickRuntime} />
                <Choice group="pack-runtime" value="shared" current={form.output === 'portable' ? 'embedded' : form.runtime} icon="layers" title={t('pack.generate.shared')} help={t('pack.generate.sharedHelp')} disabled={form.output === 'portable'} onPick={pickRuntime} />
            </div>
            {form.output === 'portable' ? <p className="fs-field__help" data-testid="pack-portable-embedded">{t('pack.generate.portableEmbedded')}</p> : null}

            <Field label={t('pack.generate.out')} help={t('pack.generate.outHelp')}>
                <input className="fs-input mono" data-testid="pack-out" value={form.out} onChange={event => change({ out: event.target.value })} />
            </Field>
            <p className="fs-pack-note">{t('pack.generate.unsigned')}</p>

            <div className="fs-pack-gen">
                <Button variant="primary" size="lg" icon="package" data-testid="pack-generate" disabled={!canGenerate || building} onClick={onGenerate}>
                    {t('pack.generate.button', { name })}
                </Button>
                <div className="fs-pack-gen__bar" data-building={building ? 'true' : 'false'}><span /></div>
                <div className="fs-pack-gen__log" role="status" aria-live="polite" data-testid="pack-progress">
                    {building ? t('pack.generate.building', { seconds: elapsed }) : error ? null : produced ? null : t('pack.generate.ready')}
                </div>
                {error ? <p className="fs-field__error" role="alert" data-testid="pack-generate-error">{t('pack.generate.failed', { error })}</p> : null}
                {produced?.file ? (
                    <div className="fs-pack-res" data-testid="pack-result">
                        <AppIcon src={iconUrl} size={32} />
                        <div className="fs-pack-res__text">
                            <b className="mono" data-testid="pack-result-file">{t('pack.generate.done', { file: produced.file })}</b>
                            <span>{t('pack.generate.doneDetail', { size: megabytes(produced.size ?? 0) })}</span>
                            {produced.manifest.runtime.mode === 'shared'
                                ? <span>{t('pack.generate.sharedSizes', { app: megabytes(produced.appSize ?? 0), runtime: megabytes(produced.runtimeSize ?? 0) })}</span>
                                : null}
                        </div>
                        <Button size="sm" icon="folder" disabled={actionBusy} data-testid="pack-open-folder" onClick={onReveal}>{t('pack.generate.openFolder')}</Button>
                        <Button size="sm" icon="play" disabled={actionBusy} data-testid="pack-test-here" onClick={onTest}>{t('pack.generate.testHere')}</Button>
                    </div>
                ) : null}
                {action ? <p className="fs-pack-action" role="status" data-tone={action.tone} data-testid="pack-action">{action.text}</p> : null}
            </div>
        </div>
    );
}
