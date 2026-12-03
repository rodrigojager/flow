import { Icon } from '../../design';
import { t } from '../../i18n';
import type { PackForm } from './model';

/** The app icon at one size: the SVG the server sanitized (uploads) or the library icon drawn as `flow pack` draws it. */
export function AppIcon({ src, size, testId }: { src?: string; size: number; testId?: string }) {
    return src
        ? <img className="fs-pack-appico" src={src} width={size} height={size} alt="" data-testid={testId} />
        : <span className="fs-pack-appico fs-pack-appico--empty" style={{ width: size, height: size }} data-testid={testId} />;
}

export interface WindowsPreviewProps {
    form: PackForm;
    name: string;
    iconUrl?: string;
    extensions: string[];
    /** Whether the flow has schedules, and the next run time already formatted. */
    schedule: { count: number; next?: string };
    paused: boolean;
    onTogglePause(): void;
}

/**
 * The live Windows preview of the v3 mock: desktop shortcut, Explorer context menu, a notification and the tray menu,
 * all with the chosen name and icon. Pause schedule toggles here only (nothing is sent to the server).
 */
export function WindowsPreview({ form, name, iconUrl, extensions, schedule, paused, onTogglePause }: WindowsPreviewProps) {
    const status = !schedule.count ? t('pack.preview.statusNone')
        : paused ? t('pack.preview.statusPaused')
            : schedule.next ? t('pack.preview.statusNext', { time: schedule.next }) : t('pack.preview.statusActive');
    const showContext = form.contextMenu && extensions.length > 0;
    return (
        <aside className="fs-pack-prev" aria-labelledby="pack-preview-title">
            <div className="fs-pack-prev__cap">
                <Icon name="monitor" />
                <h2 id="pack-preview-title">{t('pack.preview.title')}</h2>
                <span className="fs-pack-prev__hint">{t('pack.preview.hint')}</span>
            </div>
            <div className="fs-pack-desk" role="region" aria-label={t('pack.preview.region')} data-testid="pack-preview" data-paused={paused ? 'true' : 'false'}>
                <div className="fs-pack-short" data-testid="preview-shortcut" title={t('pack.preview.shortcut')}>
                    <AppIcon src={iconUrl} size={44} testId="preview-shortcut-icon" />
                    <span data-testid="preview-shortcut-name">{name}</span>
                </div>

                {showContext ? (
                    <div className="fs-pack-ctx" data-testid="preview-context">
                        <div className="fs-pack-ctx__file"><Icon name="file" size={16} />{t('pack.preview.contextFile', { extension: extensions[0] })}</div>
                        <div className="fs-pack-wmenu">
                            <div className="fs-pack-mi"><Icon name="file" size={13} />{t('pack.preview.open')}</div>
                            <div className="fs-pack-mi"><Icon name="copy" size={13} />{t('pack.preview.copyPath')}</div>
                            <div className="fs-pack-mi fs-pack-mi--hl" data-testid="preview-context-entry"><AppIcon src={iconUrl} size={16} />{t('pack.preview.sendTo', { name })}</div>
                            <div className="fs-pack-mi"><Icon name="link" size={13} />{t('pack.preview.share')}</div>
                        </div>
                    </div>
                ) : null}

                {form.notify ? (
                    <div className="fs-pack-toast" data-testid="preview-toast">
                        <div className="fs-pack-toast__head"><AppIcon src={iconUrl} size={16} /><span data-testid="preview-toast-name">{name}</span><span className="fs-pack-toast__x" aria-hidden="true">✕</span></div>
                        <div className="fs-pack-toast__body"><b>{t('pack.preview.toastTitle')}</b>{t('pack.preview.toastBody')}</div>
                        {form.output === 'installer' ? (
                            <div className="fs-pack-toast__actions" data-testid="preview-toast-actions">
                                <span>{t('pack.preview.toastOpen')}</span>
                                <span className="fs-pack-toast__primary">{t('pack.preview.toastAction')}</span>
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {form.tray ? (
                    <div className="fs-pack-menu" data-testid="preview-tray-menu">
                        <div className="fs-pack-wmenu">
                            <div className="fs-pack-menu__head">
                                <AppIcon src={iconUrl} size={30} />
                                <div><b data-testid="preview-tray-name">{name}</b><span data-testid="preview-tray-status">{status}</span></div>
                            </div>
                            <div className="fs-pack-sep" />
                            <div className="fs-pack-mi">
                                <Icon name="play" size={13} />{t('pack.preview.runNow')}
                            </div>
                            {schedule.count ? (
                                <button type="button" className="fs-pack-mi" data-testid="preview-pause" onClick={onTogglePause}>
                                    <Icon name={paused ? 'play' : 'pause'} size={13} />{paused ? t('pack.preview.resume') : t('pack.preview.pause')}
                                </button>
                            ) : null}
                            <div className="fs-pack-mi" data-testid="preview-panel">
                                <Icon name="pencil" size={13} />{form.panel === 'edit' ? t('pack.preview.openPanelEdit') : t('pack.preview.openPanel')}
                            </div>
                            <div className="fs-pack-mi">
                                <Icon name="bell" size={13} />{t('pack.preview.notifications')}
                                {form.notify ? <span className="fs-pack-mi__check" data-testid="preview-notify-check"><Icon name="check" size={13} /></span> : null}
                            </div>
                            <div className="fs-pack-sep" />
                            <div className="fs-pack-mi fs-pack-mi--muted"><Icon name="history" size={13} />{t('pack.preview.lastRun')}</div>
                            <div className="fs-pack-mi">
                                <Icon name="power" size={13} />{t('pack.preview.startWithWindows')}
                                {form.autostart ? <span className="fs-pack-mi__check" data-testid="preview-autostart-check"><Icon name="check" size={13} /></span> : null}
                            </div>
                            <div className="fs-pack-sep" />
                            <div className="fs-pack-mi"><Icon name="x" size={13} />{t('pack.preview.quit')}</div>
                        </div>
                    </div>
                ) : null}

                <div className="fs-pack-bar">
                    <div className="fs-pack-bar__mid" aria-hidden="true">
                        <span className="fs-pack-bar__win"><Icon name="win" size={18} /></span>
                        <span><Icon name="search" size={17} /></span>
                        <span><Icon name="folder" size={17} /></span>
                        <span><Icon name="globe" size={17} /></span>
                    </div>
                    <div className="fs-pack-bar__tray">
                        <span aria-hidden="true"><Icon name="chevup" size={14} /></span>
                        {form.tray ? (
                            <span className="fs-pack-bar__me" data-testid="preview-tray-icon" title={t('pack.preview.trayIcon', { name })}>
                                <AppIcon src={iconUrl} size={18} />
                                {paused ? <span className="fs-pack-bar__paused" data-testid="preview-paused-dot" /> : null}
                            </span>
                        ) : null}
                        <span aria-hidden="true"><Icon name="wifi" size={14} /></span>
                        <span aria-hidden="true"><Icon name="volume" size={14} /></span>
                        <span className="fs-pack-bar__clock">{t('pack.preview.clock')}</span>
                    </div>
                </div>
            </div>
        </aside>
    );
}
