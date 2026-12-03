import { Chips, CodeBox, Field, Segmented } from '../../../design';
import { t } from '../../../i18n';
import { WEBHOOK_CHECKS, WEBHOOK_ENCODINGS, WEBHOOK_METHODS, type TriggerListing, type WebhookForm } from '../model';

export interface WebhookFieldsProps {
    value: WebhookForm;
    onChange(patch: Partial<WebhookForm>): void;
    /** The saved trigger as the server lists it, with its local address. */
    listing?: TriggerListing;
}

/** A web address that starts the flow: the vault secret, how it is checked, the methods and the local address. */
export function WebhookFields({ value, onChange, listing }: WebhookFieldsProps) {
    const hmac = value.check === 'hmac-sha256';
    return (
        <>
            <div className="fs-trg-grid">
                <Field label={t('triggers.webhook.secret')} help={t('triggers.webhook.secretHelp')}>
                    <input className="fs-input mono" data-testid="webhook-secret" value={value.secret} onChange={event => onChange({ secret: event.target.value })} />
                </Field>
                <div className="fs-trg-row">
                    <span className="fs-field__label">{t('triggers.webhook.check')}</span>
                    <Segmented label={t('triggers.webhook.check')} testId="webhook-check" value={value.check} options={WEBHOOK_CHECKS.map(item => ({ value: item, label: t(`triggers.webhook.checks.${item}`) }))} onChange={check => onChange({ check })} />
                    <span className="fs-trg-hint">{t(`triggers.webhook.checkHelp.${value.check}`)}</span>
                </div>
            </div>
            <div className="fs-trg-grid">
                <Field label={t('triggers.webhook.header')} help={t(hmac ? 'triggers.webhook.headerHelpHmac' : 'triggers.webhook.headerHelpToken')}>
                    <input className="fs-input mono" data-testid="webhook-header" value={value.header} placeholder={hmac ? 'X-Hub-Signature-256' : 'X-Flow-Token'} onChange={event => onChange({ header: event.target.value })} />
                </Field>
                {hmac ? (
                    <Field label={t('triggers.webhook.prefix')} help={t('triggers.webhook.prefixHelp')}>
                        <input className="fs-input mono" data-testid="webhook-prefix" value={value.prefix} placeholder="sha256=" onChange={event => onChange({ prefix: event.target.value })} />
                    </Field>
                ) : null}
                {hmac ? (
                    <div className="fs-trg-row">
                        <span className="fs-field__label">{t('triggers.webhook.encoding')}</span>
                        <Segmented label={t('triggers.webhook.encoding')} testId="webhook-encoding" value={value.encoding} options={WEBHOOK_ENCODINGS.map(item => ({ value: item, label: item }))} onChange={encoding => onChange({ encoding })} />
                    </div>
                ) : null}
            </div>
            <div className="fs-trg-row" data-testid="webhook-methods">
                <span className="fs-field__label">{t('triggers.webhook.methods')}</span>
                <Chips label={t('triggers.webhook.methods')} options={WEBHOOK_METHODS.map(item => ({ value: item, label: item }))} selected={value.methods} onChange={methods => onChange({ methods })} />
                <span className="fs-trg-hint">{value.methods.length ? null : t('triggers.webhook.methodsDefault')}</span>
            </div>
            <div className="fs-trg-row">
                <span className="fs-field__label">{t('triggers.webhook.address')}</span>
                {listing?.address ? (
                    <div data-testid="webhook-address"><CodeBox label={t('triggers.webhook.address')} code={listing.address.localUrl} /></div>
                ) : <p className="fs-trg-hint" data-testid="webhook-address-pending">{t('triggers.webhook.addressPending')}</p>}
                <span className="fs-trg-hint">{t('triggers.webhook.addressHelp')}</span>
            </div>
        </>
    );
}
