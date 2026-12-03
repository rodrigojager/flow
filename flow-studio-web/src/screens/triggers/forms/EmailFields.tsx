import { Field, Toggle } from '../../../design';
import { t } from '../../../i18n';
import type { EmailForm } from '../model';

export interface EmailFieldsProps {
    value: EmailForm;
    onChange(patch: Partial<EmailForm>): void;
}

/** A mailbox checked every minute: the server, the account with its vault password, and the filters. */
export function EmailFields({ value, onChange }: EmailFieldsProps) {
    return (
        <>
            <div className="fs-trg-grid">
                <Field label={t('triggers.email.host')}>
                    <input className="fs-input mono" data-testid="email-host" value={value.host} placeholder="imap.example.com" onChange={event => onChange({ host: event.target.value })} />
                </Field>
                <Field label={t('triggers.email.port')}>
                    <input className="fs-input" data-testid="email-port" type="number" min={1} max={65535} inputMode="numeric" value={value.port} onChange={event => onChange({ port: event.target.value })} />
                </Field>
            </div>
            <div className="fs-trg-flags">
                <span data-testid="email-secure"><Toggle checked={value.secure} onChange={secure => onChange({ secure })}>{t('triggers.email.secure')}</Toggle></span>
                <span data-testid="email-mark-read"><Toggle checked={value.markRead} onChange={markRead => onChange({ markRead })}>{t('triggers.email.markRead')}</Toggle></span>
            </div>
            <div className="fs-trg-grid">
                <Field label={t('triggers.email.user')}>
                    <input className="fs-input mono" data-testid="email-user" value={value.user} autoComplete="off" onChange={event => onChange({ user: event.target.value })} />
                </Field>
                <Field label={t('triggers.email.passwordSecret')} help={t('triggers.email.passwordSecretHelp')}>
                    <input className="fs-input mono" data-testid="email-password-secret" value={value.passwordSecret} autoComplete="off" onChange={event => onChange({ passwordSecret: event.target.value })} />
                </Field>
            </div>
            <div className="fs-trg-grid">
                <Field label={t('triggers.email.mailbox')}>
                    <input className="fs-input mono" data-testid="email-mailbox" value={value.mailbox} placeholder="INBOX" onChange={event => onChange({ mailbox: event.target.value })} />
                </Field>
                <Field label={t('triggers.email.from')} help={t('triggers.email.filterHelp')}>
                    <input className="fs-input" data-testid="email-from" value={value.from} onChange={event => onChange({ from: event.target.value })} />
                </Field>
                <Field label={t('triggers.email.subject')} help={t('triggers.email.filterHelp')}>
                    <input className="fs-input" data-testid="email-subject" value={value.subject} onChange={event => onChange({ subject: event.target.value })} />
                </Field>
            </div>
        </>
    );
}
