import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../app/session';
import { Button, Field } from '../../design';
import { t } from '../../i18n';
import { authMethodsOf, visiblePrompts, type AuthMethod, type CatalogProvider } from './catalog';
import { errorText, Sheet } from './ui';

type Stage = 'choose' | 'form' | 'waiting' | 'code';

interface Authorization { url?: string; method?: string; instructions?: string }

export interface ConnectSheetProps {
    provider?: CatalogProvider;
    onClose(): void;
    /** Called after the provider reports connected. */
    onConnected(provider: CatalogProvider): void;
}

/**
 * Connects a provider (PAR-16): an API key written to the vault through the provider route, or OAuth by redirect
 * (the server waits for the browser) or by a pasted code. The key field is a password input and is cleared on close.
 */
export function ConnectSheet({ provider, onClose, onConnected }: ConnectSheetProps) {
    const methods = provider ? authMethodsOf(provider) : [];
    const [methodIndex, setMethodIndex] = useState<number | undefined>();
    const [stage, setStage] = useState<Stage>('choose');
    const [inputs, setInputs] = useState<Record<string, string>>({});
    const [key, setKey] = useState('');
    const [code, setCode] = useState('');
    const [authorization, setAuthorization] = useState<Authorization>();
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const single = provider && authMethodsOf(provider).length === 1;
        setMethodIndex(single ? 0 : undefined);
        setStage(single ? 'form' : 'choose');
        setInputs({});
        setKey('');
        setCode('');
        setAuthorization(undefined);
        setError(undefined);
        setBusy(false);
    }, [provider]);

    if (!provider) return <Sheet open={false} onClose={onClose} title="" testId="connect-sheet">{null}</Sheet>;

    const method: AuthMethod | undefined = methodIndex === undefined ? undefined : methods[methodIndex];
    const prompts = visiblePrompts(method, inputs);
    const hostMethod = method?.method ?? methodIndex ?? 0;

    const finish = () => {
        setKey('');
        onConnected(provider);
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!method) return;
        if (prompts.some(prompt => !prompt.optional && !(inputs[prompt.key] ?? '').trim())) return setError(t('models.connect.required'));
        if (method.type === 'api' && !key.trim()) return setError(t('models.connect.keyRequired'));
        setBusy(true);
        setError(undefined);
        const metadata = Object.fromEntries(Object.entries(inputs).filter(([, value]) => value.trim()));
        try {
            if (method.type === 'api') {
                await api().setProviderApiKey(provider.id, key, metadata);
                finish();
                return;
            }
            const response = await api().authorizeProvider(provider.id, hostMethod, metadata);
            const next = (response.authorization ?? {}) as Authorization;
            setAuthorization(next);
            if (next.url) window.open(next.url, '_blank', 'noopener,noreferrer');
            if (next.method === 'code') {
                setStage('code');
                return;
            }
            setStage('waiting');
            await api().providerCallback(provider.id, hostMethod);
            finish();
        } catch (failure) {
            setStage(current => (current === 'waiting' ? 'form' : current));
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const submitCode = async (event: FormEvent) => {
        event.preventDefault();
        if (!code.trim()) return setError(t('models.connect.codeRequired'));
        setBusy(true);
        setError(undefined);
        try {
            await api().providerCallback(provider.id, hostMethod, code.trim());
            finish();
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const errorLine = error ? <p className="fs-mdl-notice fs-mdl-notice--error" role="alert" data-testid="connect-error">{error}</p> : null;

    return (
        <Sheet open onClose={onClose} busy={busy && stage !== 'waiting'} title={t('models.connect.title', { provider: provider.name })} testId="connect-sheet">
            {stage === 'choose' ? (
                <div className="fs-mdl-stack">
                    <p className="fs-mdl-hint">{t('models.connect.chooseMethod')}</p>
                    <ul className="fs-mdl-methods">
                        {methods.map((item, index) => (
                            <li key={`${item.type}-${index}`}>
                                <button type="button" className="fs-mdl-method" data-testid={`auth-method-${index}`} onClick={() => { setMethodIndex(index); setStage('form'); setInputs({}); setError(undefined); }}>
                                    <strong>{item.label}</strong>
                                    <span>{item.type === 'oauth' ? t('models.connect.methodOauth') : item.source === 'flow' ? t('models.connect.methodApiFlow') : t('models.connect.methodApiHost')}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    <div className="fs-mdl-actions"><Button onClick={onClose}>{t('models.connect.cancel')}</Button></div>
                </div>
            ) : stage === 'waiting' ? (
                <div className="fs-mdl-stack" role="status">
                    <strong>{t('models.connect.waiting')}</strong>
                    <p className="fs-mdl-hint">{authorization?.instructions || t('models.connect.waitingHint')}</p>
                    {authorization?.url ? <a className="fs-mdl-link" href={authorization.url} target="_blank" rel="noopener noreferrer">{t('models.connect.openUrl')}</a> : null}
                    <div className="fs-mdl-actions"><Button onClick={onClose}>{t('models.connect.cancel')}</Button></div>
                </div>
            ) : stage === 'code' ? (
                <form className="fs-mdl-stack" onSubmit={submitCode} noValidate>
                    {authorization?.instructions ? <p className="fs-mdl-hint">{authorization.instructions}</p> : null}
                    {authorization?.url ? <a className="fs-mdl-link" href={authorization.url} target="_blank" rel="noopener noreferrer">{t('models.connect.openUrl')}</a> : null}
                    <Field label={t('models.connect.code')}>
                        <input className="fs-input" value={code} autoComplete="off" placeholder={t('models.connect.codePlaceholder')} onChange={event => setCode(event.target.value)} data-testid="connect-code" />
                    </Field>
                    {errorLine}
                    <div className="fs-mdl-actions">
                        <Button onClick={() => { setStage('form'); setError(undefined); }} disabled={busy}>{t('models.connect.back')}</Button>
                        <Button type="submit" variant="primary" disabled={busy}>{busy ? t('models.connect.saving') : t('models.connect.finish')}</Button>
                    </div>
                </form>
            ) : (
                <form className="fs-mdl-stack" onSubmit={submit} noValidate data-testid="connect-form">
                    <p className="fs-mdl-hint">{method?.type === 'oauth' ? t('models.connect.oauthHint') : t('models.connect.apiHint')}</p>
                    {prompts.map(prompt => (
                        <Field key={prompt.key} label={prompt.message}>
                            {prompt.type === 'select' ? (
                                <select className="fs-input" value={inputs[prompt.key] ?? ''} onChange={event => setInputs({ ...inputs, [prompt.key]: event.target.value })}>
                                    <option value="">{t('models.connect.select')}</option>
                                    {(prompt.options ?? []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                                </select>
                            ) : (
                                <input className="fs-input" value={inputs[prompt.key] ?? ''} placeholder={prompt.placeholder ?? ''} onChange={event => setInputs({ ...inputs, [prompt.key]: event.target.value })} />
                            )}
                        </Field>
                    ))}
                    {method?.type === 'api' ? (
                        <Field label={t('models.connect.apiKey')}>
                            <input className="fs-input" type="password" value={key} autoComplete="off" placeholder={t('models.connect.apiKeyPlaceholder')} onChange={event => setKey(event.target.value)} data-testid="connect-api-key" autoFocus />
                        </Field>
                    ) : null}
                    {errorLine}
                    <div className="fs-mdl-actions">
                        {methods.length > 1 ? <Button onClick={() => { setStage('choose'); setMethodIndex(undefined); setError(undefined); }} disabled={busy}>{t('models.connect.back')}</Button> : <Button onClick={onClose} disabled={busy}>{t('models.connect.cancel')}</Button>}
                        <Button type="submit" variant="primary" disabled={busy} data-testid="connect-submit">
                            {busy ? t('models.connect.saving') : method?.type === 'oauth' ? t('models.connect.openLogin') : t('models.connect.save')}
                        </Button>
                    </div>
                </form>
            )}
        </Sheet>
    );
}
