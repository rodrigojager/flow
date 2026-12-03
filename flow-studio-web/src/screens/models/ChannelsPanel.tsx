import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { api } from '../../app/session';
import { Button, Field, Pill, Toggle } from '../../design';
import { t } from '../../i18n';
import { errorText, Loading, Notice, type NoticeState } from './ui';

/** Secret names proposed for a new channel; the user may change them. */
const DEFAULT_BOT_SECRET = 'telegram-bot-token';
const DEFAULT_SMTP_SECRET = 'smtp-password';

interface TelegramForm { enabled: boolean; botSecret: string; botSecretPresent: boolean; botToken: string; chatId: string; apiRoot: string }
interface SmtpForm { enabled: boolean; host: string; port: string; secure: boolean; user: string; passwordSecret: string; passwordSecretPresent: boolean; password: string; from: string }

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const str = (value: unknown, fallback = '') => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback);

function readTelegram(value: unknown): TelegramForm {
    const section = isRecord(value) ? value : undefined;
    return {
        enabled: Boolean(section),
        botSecret: str(section?.botSecret, DEFAULT_BOT_SECRET),
        botSecretPresent: section?.botSecretPresent === true,
        botToken: '',
        chatId: str(section?.chatId),
        apiRoot: str(section?.apiRoot)
    };
}

function readSmtp(value: unknown): SmtpForm {
    const section = isRecord(value) ? value : undefined;
    return {
        enabled: Boolean(section),
        host: str(section?.host),
        port: str(section?.port, '587'),
        secure: section?.secure === true,
        user: str(section?.user),
        passwordSecret: str(section?.passwordSecret, DEFAULT_SMTP_SECRET),
        passwordSecretPresent: section?.passwordSecretPresent === true,
        password: '',
        from: str(section?.from)
    };
}

function SecretState({ present }: { present: boolean }) {
    return present ? <Pill tone="green" icon="lock">{t('models.channels.secretStored')}</Pill> : <Pill tone="amber">{t('models.channels.secretMissing')}</Pill>;
}

function Fieldset({ legend, children, testId }: { legend: string; children: ReactNode; testId: string }) {
    return (
        <fieldset className="fs-mdl-fieldset" data-testid={testId}>
            <legend className="fs-section__title">{legend}</legend>
            {children}
        </fieldset>
    );
}

/**
 * Channel settings for Telegram and e-mail (E6 routes). Only secret names are saved in the workspace; a token or
 * password typed here is written to the vault through `POST /api/secrets/{name}` and never read back.
 */
export function ChannelsPanel() {
    const [telegram, setTelegram] = useState<TelegramForm>();
    const [smtp, setSmtp] = useState<SmtpForm>();
    const [notice, setNotice] = useState<NoticeState>();
    const [unavailable, setUnavailable] = useState(false);
    const [busy, setBusy] = useState(false);

    const apply = (payload: Record<string, unknown>) => {
        const channels = isRecord(payload.channels) ? payload.channels : {};
        setTelegram(readTelegram(channels.telegram));
        setSmtp(readSmtp(channels.smtp));
    };

    const load = useCallback(async () => {
        try {
            apply(await api().channels());
        } catch (failure) {
            if (failure instanceof ApiError && failure.status === 404) setUnavailable(true);
            else setNotice({ tone: 'error', text: t('models.channels.loadFailed', { detail: errorText(failure) }) });
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    if (unavailable) return <p className="fs-mdl-hint" data-testid="channels-panel">{t('models.channels.unavailable')}</p>;
    if (!telegram || !smtp) return <div data-testid="channels-panel"><Notice notice={notice} testId="channels-notice" />{notice ? null : <Loading />}</div>;

    const tg = (patch: Partial<TelegramForm>) => setTelegram({ ...telegram, ...patch });
    const em = (patch: Partial<SmtpForm>) => setSmtp({ ...smtp, ...patch });

    const missing = (): string | undefined => {
        const required: Array<[boolean, string, string]> = [
            [telegram.enabled, telegram.botSecret, 'telegram.botSecret'],
            [telegram.enabled, telegram.chatId, 'telegram.chatId'],
            [smtp.enabled, smtp.host, 'smtp.host'],
            [smtp.enabled, smtp.port, 'smtp.port'],
            [smtp.enabled, smtp.from, 'smtp.from']
        ];
        const found = required.find(([enabled, value]) => enabled && !value.trim());
        return found ? t('models.channels.required', { field: t(`models.channels.${found[2]}`) }) : undefined;
    };

    const save = async (event: FormEvent) => {
        event.preventDefault();
        const problem = missing();
        if (problem) return setNotice({ tone: 'error', text: problem });
        setBusy(true);
        setNotice(undefined);
        const usesPassword = smtp.enabled && Boolean(smtp.user.trim()) && (Boolean(smtp.password) || smtp.passwordSecretPresent);
        try {
            await api().saveChannels({
                telegram: telegram.enabled
                    ? { botSecret: telegram.botSecret.trim(), chatId: telegram.chatId.trim(), ...(telegram.apiRoot.trim() ? { apiRoot: telegram.apiRoot.trim() } : {}) }
                    : null,
                smtp: smtp.enabled
                    ? {
                        host: smtp.host.trim(),
                        port: Number(smtp.port),
                        secure: smtp.secure,
                        from: smtp.from.trim(),
                        ...(smtp.user.trim() ? { user: smtp.user.trim() } : {}),
                        ...(usesPassword && smtp.passwordSecret.trim() ? { passwordSecret: smtp.passwordSecret.trim() } : {})
                    }
                    : null
            });
            if (telegram.enabled && telegram.botToken) await api().setSecret(telegram.botSecret.trim(), telegram.botToken);
            if (usesPassword && smtp.password) await api().setSecret(smtp.passwordSecret.trim(), smtp.password);
            await load();
            setNotice({ tone: 'success', text: t('models.channels.saved') });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('models.channels.saveFailed', { detail: errorText(failure) }) });
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className="fs-mdl-stack" onSubmit={save} noValidate data-testid="channels-panel">
            <p className="fs-mdl-hint">{t('models.channels.intro')}</p>
            <Fieldset legend={t('models.channels.telegram.title')} testId="channel-telegram">
                <Toggle checked={telegram.enabled} onChange={enabled => tg({ enabled })}>{t('models.channels.telegram.enabled')}</Toggle>
                {telegram.enabled ? (
                    <div className="fs-mdl-grid">
                        <Field label={t('models.channels.telegram.botSecret')}>
                            <input className="fs-input mono" value={telegram.botSecret} onChange={event => tg({ botSecret: event.target.value, botSecretPresent: false })} data-testid="telegram-bot-secret" />
                        </Field>
                        <Field label={t('models.channels.telegram.botToken')} help={telegram.botSecretPresent ? t('models.channels.secretKeep') : t('models.channels.telegram.botTokenHelp')}>
                            <input className="fs-input" type="password" autoComplete="off" value={telegram.botToken} onChange={event => tg({ botToken: event.target.value })} data-testid="telegram-bot-token" />
                        </Field>
                        <div className="fs-mdl-secretstate" data-testid="telegram-secret-state"><SecretState present={telegram.botSecretPresent} /></div>
                        <Field label={t('models.channels.telegram.chatId')}>
                            <input className="fs-input mono" value={telegram.chatId} onChange={event => tg({ chatId: event.target.value })} data-testid="telegram-chat-id" />
                        </Field>
                        <Field label={t('models.channels.telegram.apiRoot')}>
                            <input className="fs-input mono" value={telegram.apiRoot} onChange={event => tg({ apiRoot: event.target.value })} data-testid="telegram-api-root" />
                        </Field>
                    </div>
                ) : null}
            </Fieldset>
            <Fieldset legend={t('models.channels.smtp.title')} testId="channel-smtp">
                <Toggle checked={smtp.enabled} onChange={enabled => em({ enabled })}>{t('models.channels.smtp.enabled')}</Toggle>
                {smtp.enabled ? (
                    <div className="fs-mdl-grid">
                        <Field label={t('models.channels.smtp.host')}>
                            <input className="fs-input mono" value={smtp.host} onChange={event => em({ host: event.target.value })} data-testid="smtp-host" />
                        </Field>
                        <Field label={t('models.channels.smtp.port')}>
                            <input className="fs-input" type="number" min={1} max={65535} value={smtp.port} onChange={event => em({ port: event.target.value })} data-testid="smtp-port" />
                        </Field>
                        <Field label={t('models.channels.smtp.from')}>
                            <input className="fs-input" type="email" value={smtp.from} onChange={event => em({ from: event.target.value })} data-testid="smtp-from" />
                        </Field>
                        <Field label={t('models.channels.smtp.user')}>
                            <input className="fs-input" autoComplete="off" value={smtp.user} onChange={event => em({ user: event.target.value })} data-testid="smtp-user" />
                        </Field>
                        <Field label={t('models.channels.smtp.passwordSecret')}>
                            <input className="fs-input mono" value={smtp.passwordSecret} onChange={event => em({ passwordSecret: event.target.value, passwordSecretPresent: false })} data-testid="smtp-password-secret" />
                        </Field>
                        <Field label={t('models.channels.smtp.password')} help={smtp.passwordSecretPresent ? t('models.channels.secretKeep') : t('models.channels.smtp.passwordHelp')}>
                            <input className="fs-input" type="password" autoComplete="off" value={smtp.password} onChange={event => em({ password: event.target.value })} data-testid="smtp-password" />
                        </Field>
                        <div className="fs-mdl-secretstate" data-testid="smtp-secret-state"><SecretState present={smtp.passwordSecretPresent} /></div>
                        <Toggle checked={smtp.secure} onChange={secure => em({ secure })}>{t('models.channels.smtp.secure')}</Toggle>
                    </div>
                ) : null}
            </Fieldset>
            <Notice notice={notice} testId="channels-notice" />
            <div className="fs-mdl-actions">
                <Button type="submit" variant="primary" disabled={busy} data-testid="channels-save">{busy ? t('models.channels.saving') : t('models.channels.save')}</Button>
            </div>
        </form>
    );
}
