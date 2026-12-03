import type { ReactNode } from 'react';
import { Field, Icon, Segmented, Toggle, type IconName } from '../../design';
import { t } from '../../i18n';
import type { PackForm } from './model';

export interface WindowsStepProps {
    form: PackForm;
    change(patch: Partial<PackForm>): void;
    name: string;
    scheduleCount: number;
    /** The flow's Entry has a file field (the context menu needs one). */
    fileEntry: boolean;
}

function Row({ icon, title, help, children, testId }: { icon: IconName; title: string; help: ReactNode; children?: ReactNode; testId?: string }) {
    return (
        <div className="fs-pack-row" data-testid={testId}>
            <span className="fs-pack-lk"><Icon name={icon} size={16} /></span>
            <div className="fs-pack-row__text"><b>{title}</b><span>{help}</span></div>
            {children}
        </div>
    );
}

/** Step 3: how the app behaves on Windows (start with Windows, tray, notifications, schedule, context menu, panel). */
export function WindowsStep({ form, change, name, scheduleCount, fileEntry }: WindowsStepProps) {
    return (
        <div className="fs-pack-pane" data-testid="pack-step-windows">
            <h2 className="fs-pack-pane__title">{t('pack.steps.windows')}</h2>
            <p className="fs-pack-pane__lead">{t('pack.windows.lead')}</p>
            <Row icon="power" title={t('pack.windows.autostart')} help={t('pack.windows.autostartHelp')}>
                <Toggle checked={form.autostart} onChange={autostart => change({ autostart })}><span className="fs-pack-sr">{t('pack.windows.autostart')}</span></Toggle>
            </Row>
            <Row icon="monitor" title={t('pack.windows.tray')} help={t('pack.windows.trayHelp')}>
                <Toggle checked={form.tray} onChange={tray => change({ tray })}><span className="fs-pack-sr">{t('pack.windows.tray')}</span></Toggle>
            </Row>
            <Row icon="bell" title={t('pack.windows.notify')} help={t('pack.windows.notifyHelp')}>
                <Toggle checked={form.notify} onChange={notify => change({ notify })}><span className="fs-pack-sr">{t('pack.windows.notify')}</span></Toggle>
            </Row>
            <Row icon="clock" title={t('pack.windows.schedule')} help={scheduleCount ? t('pack.windows.scheduleOn', { count: scheduleCount }) : t('pack.windows.scheduleOff')} testId="pack-schedule" />
            <Row icon="file" title={t('pack.windows.contextMenu')} help={fileEntry ? t('pack.windows.contextMenuHelp', { name }) : t('pack.windows.contextMenuNeedsFile')}>
                <Toggle checked={form.contextMenu && fileEntry} disabled={!fileEntry} onChange={contextMenu => change({ contextMenu })}><span className="fs-pack-sr">{t('pack.windows.contextMenu')}</span></Toggle>
            </Row>
            {form.contextMenu && fileEntry ? (
                <Field label={t('pack.windows.extensions')} help={t('pack.windows.extensionsHelp')}>
                    <input className="fs-input" data-testid="pack-extensions" value={form.extensions} onChange={event => change({ extensions: event.target.value })} />
                </Field>
            ) : null}
            <Row icon="pencil" title={t('pack.windows.panel')} help={t('pack.windows.panelHelp')}>
                <Segmented
                    label={t('pack.windows.panel')}
                    testId="pack-panel"
                    value={form.panel}
                    onChange={panel => change({ panel })}
                    options={[{ value: 'edit', label: t('pack.windows.panelEdit') }, { value: 'follow', label: t('pack.windows.panelFollow') }]}
                />
            </Row>
        </div>
    );
}
