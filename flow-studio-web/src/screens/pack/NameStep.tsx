import type { ChangeEvent } from 'react';
import { Field, Icon, Segmented } from '../../design';
import { t } from '../../i18n';
import { HomeScreenPreview } from '../app';
import { AppIcon } from './WindowsPreview';
import { ICON_SIZES, LIBRARY_ICONS, PACK_SHAPES, type PackForm } from './model';

/** The 256 px image is shown at this size; its label still says 256. */
const LARGEST_SHOWN = 96;

export interface NameStepProps {
    form: PackForm;
    change(patch: Partial<PackForm>): void;
    gradients: Array<readonly [string, string]>;
    iconUrl?: string;
    /** True while an uploaded SVG waits for the server's sanitized copy. */
    sanitizing: boolean;
}

/**
 * Step 1: the app's name and icon (library icon, color and shape, or an uploaded SVG), the icon at each size, and the
 * home screen when one was chosen.
 */
export function NameStep({ form, change, gradients, iconUrl, sanitizing }: NameStepProps) {
    const upload = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        void file.text().then(text => change({ iconSource: 'svg', uploadedSvg: text, uploadedName: file.name }));
    };
    return (
        <div className="fs-pack-pane" data-testid="pack-step-name">
            <h2 className="fs-pack-pane__title">{t('pack.steps.name')}</h2>
            <p className="fs-pack-pane__lead">{t('pack.name.lead')}</p>
            <Field label={t('pack.name.label')} help={t('pack.name.help')}>
                <input className="fs-input" data-testid="pack-name" value={form.name} maxLength={64} onChange={event => change({ name: event.target.value })} />
            </Field>

            <div className="fs-field">
                <span className="fs-field__label">{t('pack.name.iconLabel')}</span>
                <Segmented
                    label={t('pack.name.source')}
                    testId="pack-icon-source"
                    value={form.iconSource}
                    onChange={value => change({ iconSource: value })}
                    options={[
                        { value: 'library', label: <><Icon name="grid" size={13} />{t('pack.name.library')}</> },
                        { value: 'svg', label: <><Icon name="upload" size={13} />{t('pack.name.upload')}</> }
                    ]}
                />
            </div>

            {form.iconSource === 'library' ? (
                <>
                    <div className="fs-pack-icgrid" role="group" aria-label={t('pack.name.grid')} data-testid="pack-icon-grid">
                        {LIBRARY_ICONS.map(name => (
                            <button key={name} type="button" className="fs-pack-icopt" aria-pressed={form.icon === name} aria-label={name} title={name} data-icon={name} onClick={() => change({ icon: name })}>
                                <Icon name={name} size={18} />
                            </button>
                        ))}
                    </div>
                    <div className="fs-pack-grid2">
                        <div className="fs-field">
                            <span className="fs-field__label" id="pack-color-label">{t('pack.name.color')}</span>
                            <div className="fs-pack-swatches" role="group" aria-labelledby="pack-color-label" data-testid="pack-colors">
                                {gradients.map(([from, to], index) => (
                                    <button
                                        key={`${from}-${to}`}
                                        type="button"
                                        className="fs-pack-swatch"
                                        aria-pressed={form.color === index}
                                        aria-label={t('pack.name.colorOption', { index })}
                                        data-color={index}
                                        style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}
                                        onClick={() => change({ color: index })}
                                    />
                                ))}
                            </div>
                        </div>
                        <div className="fs-field">
                            <span className="fs-field__label">{t('pack.name.shape')}</span>
                            <Segmented
                                label={t('pack.name.shape')}
                                testId="pack-shape"
                                value={form.shape}
                                onChange={value => change({ shape: value })}
                                options={PACK_SHAPES.map(shape => ({ value: shape, label: t(`pack.name.shapes.${shape}`) }))}
                            />
                        </div>
                    </div>
                </>
            ) : (
                <div className="fs-field">
                    <label className="fs-pack-drop">
                        <Icon name="upload" size={22} />
                        <span><b>{t('pack.name.drop')}</b><br />{t('pack.name.dropHelp')}</span>
                        <input type="file" accept=".svg,image/svg+xml" className="fs-pack-drop__input" data-testid="pack-icon-file" onChange={upload} />
                    </label>
                    {form.uploadedName ? <span className="fs-field__help" data-testid="pack-icon-uploaded">{t('pack.name.uploaded', { file: form.uploadedName })}</span> : null}
                    {sanitizing ? <span className="fs-field__help" role="status">{t('pack.name.sanitizing')}</span> : null}
                    <span className="fs-field__help">{t('pack.name.uploadOnlyLibrary')}</span>
                </div>
            )}

            <div className="fs-field">
                <span className="fs-field__label">{t('pack.name.sizes')}</span>
                <div className="fs-pack-sizes" data-testid="pack-sizes">
                    {ICON_SIZES.map(size => (
                        <div key={size}>
                            <AppIcon src={iconUrl} size={Math.min(size, LARGEST_SHOWN)} testId={`pack-size-${size}`} />
                            <span>{t('pack.name.sizeLabel', { size })}</span>
                        </div>
                    ))}
                </div>
            </div>

            {form.homeScreen ? (
                <div className="fs-field" data-testid="pack-name-home">
                    <span className="fs-field__label">{t('pack.name.homePreview')}</span>
                    <span className="fs-field__help">{t('pack.name.homeHelp')}</span>
                    <HomeScreenPreview recipe={form.homeScreen} testId="pack-name-home-preview" />
                </div>
            ) : null}
        </div>
    );
}
