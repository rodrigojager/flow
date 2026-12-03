import { useCallback, useEffect, useState, type JSX } from 'react';
import { api } from '../../app/session';
import { Button, Pill, Segmented, Toggle, type PillTone } from '../../design';
import { t } from '../../i18n';
import type { TriggerListing } from './model';
import { NGROK_TOKEN_SECRET, tunnelApi, type TunnelStatus, type TunnelWay } from './tunnel-api';

const SIGN_UP_URL = 'https://dashboard.ngrok.com/signup';
const STATE_TONE: Record<NonNullable<TunnelStatus['state']>, PillTone> = { on: 'green', off: 'neutral', error: 'rose' };

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** A value with a button that copies it; the button says "Copied" for a moment. */
function CopyLine({ value, testId, label }: { value: string; testId: string; label: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
    };
    return (
        <div className="fs-trg-actions">
            <code className="mono" data-testid={testId}>{value}</code>
            <Button size="sm" variant="ghost" icon={copied ? 'check' : 'copy'} data-testid={`${testId}-copy`} aria-label={t('tunnel.copyLabel', { what: label })} onClick={() => void copy()}>
                {t(copied ? 'tunnel.copied' : 'tunnel.copy')}
            </Button>
        </div>
    );
}

/** The token field: saves NGROK_AUTHTOKEN in the vault (write only; the value is never read back). */
function TokenField({ tokenSet, onSaved }: { tokenSet: boolean; onSaved(): void }) {
    const [value, setValue] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const save = async () => {
        setBusy(true);
        setError('');
        try {
            await api().setSecret(NGROK_TOKEN_SECRET, value.trim());
            setValue('');
            onSaved();
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="fs-trg-row">
            <label className="fs-trg-hint" htmlFor="tunnel-token">{t(tokenSet ? 'tunnel.tokenReplace' : 'tunnel.tokenLabel')}</label>
            <div className="fs-trg-actions">
                <input id="tunnel-token" className="fs-input mono" type="password" autoComplete="off" value={value} data-testid="tunnel-token" onChange={event => setValue(event.target.value)} />
                <Button size="sm" icon="key" data-testid="tunnel-token-save" disabled={busy || !value.trim()} onClick={() => void save()}>{t('tunnel.tokenSave')}</Button>
            </div>
            {error ? <p className="fs-trg-notice" data-tone="error" role="alert">{error}</p> : null}
        </div>
    );
}

/**
 * "Receive from the internet": exposes the webhook listener (and only it) through ngrok, with the installed agent or
 * the SDK. Mounted under the trigger list when the flow has a webhook trigger; packaged apps do not offer it.
 */
export function InternetCard({ webhooks }: { webhooks: TriggerListing[] }): JSX.Element | null {
    const [status, setStatus] = useState<TunnelStatus>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = useCallback(async (action: () => Promise<TunnelStatus>) => {
        setBusy(true);
        setError('');
        try {
            const next = await action();
            setStatus(next);
            if (next.ok === false && next.error) setError(next.error);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    }, []);
    const reload = useCallback(() => run(tunnelApi.status), [run]);
    useEffect(() => { void reload(); }, [reload]);

    if (status && !status.available) return null;
    const agent = status?.agent ?? null;
    const sdkReady = Boolean(status?.sdk && status.tokenSet);
    const neither = Boolean(status) && !agent && !sdkReady;
    const on = status?.state === 'on';
    const publicUrl = status?.publicUrl ?? null;
    const state = status?.state ?? 'off';

    return (
        <section className="fs-trg-card" data-testid="internet-card" data-state={status ? state : 'loading'} aria-labelledby="internet-card-title">
            <header className="fs-trg-card__head">
                <h2 id="internet-card-title" className="fs-trg-card__title">{t('tunnel.title')}</h2>
                <span className="fs-grow" />
                {status ? <span data-testid="tunnel-state"><Pill tone={STATE_TONE[state]}>{t(`tunnel.state.${state}`)}</Pill></span> : null}
                <Button size="sm" variant="ghost" icon="refresh" iconOnly aria-label={t('tunnel.refresh')} data-testid="tunnel-refresh" disabled={busy} onClick={() => void reload()} />
            </header>
            {!status ? <p className="fs-trg-hint" role="status">{t('tunnel.loading')}</p> : (
                <>
                    <p className="fs-trg-hint">{t('tunnel.summary')}</p>
                    <dl className="fs-trg-facts">
                        <dt>{t('tunnel.agent')}</dt>
                        <dd data-testid="tunnel-agent" data-found={String(Boolean(agent))}>{agent ? t('tunnel.agentFound', { version: agent.version }) : t('tunnel.agentMissing')}</dd>
                        <dt>{t('tunnel.token')}</dt>
                        <dd data-testid="tunnel-token-state" data-set={String(Boolean(status.tokenSet))}>{t(status.tokenSet ? 'tunnel.tokenSet' : 'tunnel.tokenMissing')}</dd>
                    </dl>
                    {neither ? (
                        <div className="fs-trg-row" data-testid="tunnel-neither">
                            <p className="fs-trg-hint">{t('tunnel.neitherIntro')}</p>
                            <ul className="fs-trg-hint">
                                <li>{t('tunnel.neitherAgent')}</li>
                                <li>{t('tunnel.neitherSdk')}</li>
                            </ul>
                            <a className="fs-trg-notice__link" href={SIGN_UP_URL} target="_blank" rel="noreferrer" data-testid="tunnel-signup">{t('tunnel.signUp')}</a>
                        </div>
                    ) : null}
                    {status.sdk ? <TokenField tokenSet={Boolean(status.tokenSet)} onSaved={() => void reload()} /> : null}
                    {agent && sdkReady ? (
                        <div className="fs-trg-row">
                            <span className="fs-trg-hint">{t('tunnel.way')}</span>
                            <Segmented<TunnelWay>
                                label={t('tunnel.way')}
                                testId="tunnel-way"
                                value={status.way ?? 'agent'}
                                options={[{ value: 'agent', label: t('tunnel.wayAgent') }, { value: 'sdk', label: t('tunnel.waySdk') }]}
                                onChange={way => void run(() => tunnelApi.way(way))}
                            />
                        </div>
                    ) : null}
                    {!neither ? (
                        <div className="fs-trg-actions" data-testid="tunnel-switch">
                            <Toggle checked={on} disabled={busy} onChange={checked => void run(checked ? () => tunnelApi.start() : tunnelApi.stop)}>{t('tunnel.switch')}</Toggle>
                        </div>
                    ) : null}
                    {status.daemon === false ? <p className="fs-trg-hint" data-testid="tunnel-daemon-off">{t('tunnel.daemonOff')}</p> : null}
                    {publicUrl ? (
                        <div className="fs-trg-row" data-testid="tunnel-public">
                            <span className="fs-trg-hint">{t('tunnel.publicUrl')}</span>
                            <CopyLine value={publicUrl} testId="tunnel-public-url" label={t('tunnel.publicUrl')} />
                            <span className="fs-trg-hint">{t('tunnel.webhooks')}</span>
                            <ul className="fs-trg-list" data-testid="tunnel-webhooks">
                                {webhooks.filter(item => item.address).map(item => (
                                    <li key={item.triggerId} className="fs-trg-row" data-testid={`tunnel-webhook-${item.triggerId}`}>
                                        <span className="fs-trg-item__name">{item.triggerId}</span>
                                        <CopyLine value={`${publicUrl.replace(/\/+$/, '')}${item.address!.path}`} testId={`tunnel-webhook-url-${item.triggerId}`} label={item.triggerId} />
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                    {error || (status.state === 'error' && status.detail)
                        ? <p className="fs-trg-notice" data-tone="error" role="alert" data-testid="tunnel-error">{error || status.detail}</p>
                        : null}
                    <p className="fs-trg-hint" data-testid="tunnel-free-plan">{t('tunnel.freePlan')}</p>
                </>
            )}
        </section>
    );
}
