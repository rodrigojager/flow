import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { SecretPresence } from '../../api/client';
import { api } from '../../app/session';
import { Button, Field, Pill } from '../../design';
import { t } from '../../i18n';
import { Confirm, errorText, Notice, type NoticeState } from './ui';

/** The vault's rule for secret names (`flow-studio-cli/src/secrets.ts`). */
const SECRET_NAME = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * The vault: names of the stored secrets, a write-only form and delete. Values go through `POST /api/secrets/{name}`
 * and are never read back; the value field is cleared as soon as the secret is saved.
 */
export function VaultPanel() {
    const [secrets, setSecrets] = useState<SecretPresence[]>();
    const [notice, setNotice] = useState<NoticeState>();
    const [name, setName] = useState('');
    const [value, setValue] = useState('');
    const [nameError, setNameError] = useState<string>();
    const [valueError, setValueError] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState<string>();

    const load = useCallback(async () => {
        try {
            setSecrets((await api().secrets()).secrets);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('vault.loadFailed', { detail: errorText(failure) }) });
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const save = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = name.trim();
        const badName = SECRET_NAME.test(trimmed) ? undefined : t('vault.nameInvalid');
        const badValue = value ? undefined : t('vault.valueRequired');
        setNameError(badName);
        setValueError(badValue);
        if (badName || badValue) return;
        setBusy(true);
        try {
            await api().setSecret(trimmed, value);
            setValue('');
            setName('');
            await load();
            setNotice({ tone: 'success', text: t('vault.saved', { name: trimmed }) });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('vault.saveFailed', { detail: errorText(failure) }) });
        } finally {
            setBusy(false);
        }
    };

    const remove = async (secret: string) => {
        setDeleting(undefined);
        try {
            await api().deleteSecret(secret);
            await load();
            setNotice({ tone: 'success', text: t('vault.deleted', { name: secret }) });
        } catch (failure) {
            setNotice({ tone: 'error', text: errorText(failure) });
        }
    };

    return (
        <div className="fs-mdl-stack" data-testid="vault-panel">
            <Notice notice={notice} testId="vault-notice" />
            <section className="fs-section" aria-labelledby="vault-list-title">
                <h2 id="vault-list-title" className="fs-section__title">{t('vault.listTitle')}</h2>
                {!secrets && !notice ? <p className="fs-mdl-hint" role="status">{t('vault.loading')}</p> : null}
                {secrets && !secrets.length ? <p className="fs-mdl-hint" data-testid="vault-empty">{t('vault.empty')}</p> : null}
                {secrets?.length ? (
                    <div className="fs-mdl-tablewrap">
                        <table className="fs-mdl-table" data-testid="vault-table">
                            <thead>
                                <tr>
                                    <th scope="col">{t('vault.name')}</th>
                                    <th scope="col">{t('vault.status')}</th>
                                    <th scope="col"><span className="sr-only">{t('vault.actions')}</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {secrets.map(secret => (
                                    <tr key={secret.name} data-testid={`secret-row-${secret.name}`}>
                                        <td className="mono">{secret.name}</td>
                                        <td>{secret.present ? <Pill tone="green" icon="lock">{t('vault.stored')}</Pill> : null}</td>
                                        <td className="fs-mdl-rowacts">
                                            <Button size="sm" variant="ghost" icon="pencil" onClick={() => { setName(secret.name); setValue(''); }} aria-label={`${t('vault.replace')} ${secret.name}`}>{t('vault.replace')}</Button>
                                            <Button size="sm" variant="danger" icon="trash" onClick={() => setDeleting(secret.name)} aria-label={`${t('vault.delete')} ${secret.name}`}>{t('vault.delete')}</Button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : null}
            </section>
            <section className="fs-section" aria-labelledby="vault-form-title">
                <h2 id="vault-form-title" className="fs-section__title">{t('vault.formTitle')}</h2>
                <form className="fs-mdl-grid" onSubmit={save} noValidate data-testid="vault-form">
                    <Field label={t('vault.name')} help={t('vault.nameHelp')} error={nameError}>
                        <input className="fs-input mono" value={name} autoComplete="off" onChange={event => setName(event.target.value)} data-testid="vault-name" />
                    </Field>
                    <Field label={t('vault.value')} help={t('vault.valueHelp')} error={valueError}>
                        <input className="fs-input" type="password" value={value} autoComplete="new-password" onChange={event => setValue(event.target.value)} data-testid="vault-value" />
                    </Field>
                    <div className="fs-mdl-actions">
                        <Button type="submit" variant="primary" icon="lock" disabled={busy} data-testid="vault-save">{busy ? t('vault.saving') : t('vault.save')}</Button>
                    </div>
                </form>
            </section>
            <Confirm
                open={Boolean(deleting)}
                title={t('vault.deleteTitle', { name: deleting ?? '' })}
                body={t('vault.deleteBody')}
                confirmLabel={t('vault.deleteConfirm')}
                cancelLabel={t('vault.cancel')}
                testId="secret-delete-confirm"
                onConfirm={() => { if (deleting) void remove(deleting); }}
                onCancel={() => setDeleting(undefined)}
            />
        </div>
    );
}
