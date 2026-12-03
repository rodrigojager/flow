import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FlowStudioModelProfile } from '@cybervinci/flow-shared';
import { api } from '../../app/session';
import { Button, Pill, Tile } from '../../design';
import { currentLocale, t } from '../../i18n';
import { readCatalog, type Catalog, type CatalogModel, type CatalogProvider } from './catalog';
import { ConnectSheet } from './ConnectSheet';
import { Confirm, errorText, Loading, matchesSearch, Notice, type NoticeState } from './ui';

/** At most this many model cards render at once; the search narrows the rest. */
const MODEL_LIMIT = 200;

export interface ProvidersPanelProps {
    profiles: FlowStudioModelProfile[];
    /** Saves the whole profile list (the profiles route replaces the catalog file). */
    saveProfiles(profiles: FlowStudioModelProfile[]): Promise<unknown>;
}

function compactNumber(value: number): string {
    return new Intl.NumberFormat(currentLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

function price(value: number | undefined): string {
    if (value === undefined) return '—';
    if (value === 0) return t('models.providers.free');
    return new Intl.NumberFormat(currentLocale(), { style: 'currency', currency: 'USD', maximumFractionDigits: value < 1 ? 2 : 1 }).format(value);
}

/** The provider catalog (PAR-16): search providers and models, refresh, connect, disconnect, use a model in Flow. */
export function ProvidersPanel({ profiles, saveProfiles }: ProvidersPanelProps) {
    const [catalog, setCatalog] = useState<Catalog>();
    const [loading, setLoading] = useState(false);
    const [notice, setNotice] = useState<NoticeState>();
    const [search, setSearch] = useState('');
    const [selectedId, setSelectedId] = useState<string>();
    const [modelSearch, setModelSearch] = useState('');
    const [connecting, setConnecting] = useState<CatalogProvider>();
    const [disconnecting, setDisconnecting] = useState<CatalogProvider>();
    const [usingModel, setUsingModel] = useState<string>();

    const load = useCallback(async (refresh = false) => {
        setLoading(true);
        try {
            setCatalog(readCatalog(await api().providers(refresh)));
            return true;
        } catch (failure) {
            setNotice({ tone: 'error', text: t('models.providers.loadFailed', { detail: errorText(failure) }) });
            return false;
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const providers = useMemo(
        () => (catalog?.providers ?? []).filter(provider => matchesSearch(search, provider.name, provider.id) || provider.models.some(model => matchesSearch(search, model.name, model.id))),
        [catalog, search]
    );
    const selected = providers.find(provider => provider.id === selectedId) ?? providers[0];
    // A provider found through one of its models opens with that search applied to its models.
    const providerMatchedByName = selected ? matchesSearch(search, selected.name, selected.id) : true;
    const effectiveModelSearch = modelSearch || (providerMatchedByName ? '' : search);
    const matchingModels = (selected?.models ?? []).filter(model => matchesSearch(effectiveModelSearch, model.name, model.id, model.reference));
    const visibleModels = matchingModels.slice(0, MODEL_LIMIT);
    const installed = new Set(profiles.map(profile => `${profile.providerId}/${profile.modelId}`).concat(profiles.map(profile => profile.modelId)));
    const totalModels = (catalog?.providers ?? []).reduce((sum, provider) => sum + provider.models.length, 0);

    const select = (provider: CatalogProvider) => {
        setSelectedId(provider.id);
        setModelSearch('');
    };

    const onConnected = async (provider: CatalogProvider) => {
        setConnecting(undefined);
        if (await load()) setNotice({ tone: 'success', text: t('models.connect.connected', { provider: provider.name }) });
    };

    const disconnect = async (provider: CatalogProvider) => {
        setDisconnecting(undefined);
        try {
            await api().disconnectProvider(provider.id);
            if (await load()) setNotice({ tone: 'success', text: t('models.disconnect.done', { provider: provider.name }) });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('models.providers.actionFailed', { detail: errorText(failure) }) });
        }
    };

    const useModel = async (provider: CatalogProvider, model: CatalogModel) => {
        setUsingModel(model.reference);
        setNotice(undefined);
        try {
            const { profile } = await api().providerProfile({ providerId: provider.id, modelId: model.id });
            await saveProfiles([...profiles.filter(item => item.id !== profile.id), profile]);
            setNotice({ tone: 'success', text: t('models.providers.modelAdded', { name: profile.name || profile.id }) });
        } catch (failure) {
            setNotice({ tone: 'error', text: t('models.providers.actionFailed', { detail: errorText(failure) }) });
        } finally {
            setUsingModel(undefined);
        }
    };

    return (
        <div className="fs-mdl-stack" data-testid="providers-panel">
            <div className="fs-mdl-toolbar">
                <input
                    className="fs-input fs-mdl-search"
                    type="search"
                    aria-label={t('models.providers.search')}
                    placeholder={t('models.providers.searchPlaceholder')}
                    value={search}
                    onChange={event => { setSearch(event.target.value); setModelSearch(''); }}
                    data-testid="provider-search"
                />
                <Button icon="refresh" onClick={() => void load(true)} disabled={loading} data-testid="providers-refresh">
                    {loading && catalog ? t('models.providers.refreshing') : t('models.providers.refresh')}
                </Button>
            </div>
            {catalog ? (
                <div className="fs-mdl-tiles">
                    <Tile label={t('models.providers.tiles.providers')} value={catalog.providers.length} />
                    <Tile label={t('models.providers.tiles.models')} value={totalModels} />
                    <Tile label={t('models.providers.tiles.connected')} value={catalog.connected.length} hint={catalog.source ? t('models.providers.source', { source: catalog.source }) : undefined} />
                </div>
            ) : null}
            <Notice notice={notice} testId="providers-notice" />
            {!catalog && loading ? <Loading /> : null}
            {catalog ? (
                <div className="fs-mdl-explorer">
                    <nav className="fs-mdl-plist" aria-label={t('models.providers.listLabel')}>
                        {providers.length ? (
                            <ul>
                                {providers.map(provider => (
                                    <li key={provider.id}>
                                        <button
                                            type="button"
                                            className="fs-mdl-pitem"
                                            aria-current={provider.id === selected?.id ? 'true' : undefined}
                                            onClick={() => select(provider)}
                                            data-testid={`provider-${provider.id}`}
                                        >
                                            <span className="fs-mdl-pitem__name">{provider.name}</span>
                                            <span className="fs-mdl-pitem__meta">{t('models.providers.modelCount', { count: provider.models.length })} · {provider.id}</span>
                                            <span className={provider.connected ? 'fs-mdl-dot fs-mdl-dot--on' : 'fs-mdl-dot'} aria-label={provider.connected ? t('models.providers.connected') : t('models.providers.notConnected')} role="img" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        ) : <p className="fs-mdl-hint" data-testid="providers-empty">{t('models.providers.empty')}</p>}
                    </nav>
                    <section className="fs-mdl-models" aria-labelledby="provider-detail-title" data-testid="provider-detail">
                        {selected ? (
                            <>
                                <header className="fs-mdl-models__head">
                                    <h2 id="provider-detail-title" className="fs-section__title">{selected.name}</h2>
                                    <span data-testid="provider-status">
                                        {selected.connected ? <Pill tone="green" icon="check">{t('models.providers.connected')}</Pill> : <Pill>{t('models.providers.notConnected')}</Pill>}
                                    </span>
                                    <span className="fs-grow" />
                                    {selected.connected
                                        ? <Button variant="danger" size="sm" onClick={() => setDisconnecting(selected)} data-testid="provider-disconnect">{t('models.providers.disconnect')}</Button>
                                        : <Button variant="primary" size="sm" icon="link" onClick={() => setConnecting(selected)} data-testid="provider-connect">{t('models.providers.connect')}</Button>}
                                </header>
                                <div className="fs-mdl-toolbar">
                                    <input
                                        className="fs-input fs-mdl-search"
                                        type="search"
                                        aria-label={t('models.providers.modelSearch', { provider: selected.name })}
                                        value={effectiveModelSearch}
                                        onChange={event => setModelSearch(event.target.value)}
                                        data-testid="model-search"
                                    />
                                    <span className="fs-mdl-hint">{t('models.providers.modelsShown', { shown: visibleModels.length, total: matchingModels.length })}</span>
                                </div>
                                {visibleModels.length ? (
                                    <ul className="fs-mdl-mgrid">
                                        {visibleModels.map(model => {
                                            const isInstalled = installed.has(model.reference);
                                            return (
                                                <li key={model.reference} className="fs-mdl-mcard" data-testid={`model-${model.id}`}>
                                                    <div className="fs-mdl-mcard__head">
                                                        <strong>{model.name}</strong>
                                                        <code className="mono">{model.id}</code>
                                                    </div>
                                                    <dl className="fs-mdl-metrics">
                                                        <div><dt>{t('models.providers.context')}</dt><dd>{model.contextWindow ? compactNumber(model.contextWindow) : '—'}</dd></div>
                                                        <div><dt>{t('models.providers.inputCost')}</dt><dd>{price(model.costPerMTokPrompt)}</dd></div>
                                                        <div><dt>{t('models.providers.outputCost')}</dt><dd>{price(model.costPerMTokOutput)}</dd></div>
                                                    </dl>
                                                    {model.capabilities.length ? <p className="fs-mdl-caps">{model.capabilities.slice(0, 5).join(' · ')}</p> : null}
                                                    <Button
                                                        size="sm"
                                                        variant={isInstalled ? 'ghost' : 'primary'}
                                                        disabled={isInstalled || !selected.connected || usingModel === model.reference}
                                                        onClick={() => void useModel(selected, model)}
                                                        data-testid={`use-model-${model.id}`}
                                                    >
                                                        {isInstalled ? t('models.providers.inUse') : !selected.connected ? t('models.providers.connectFirst') : usingModel === model.reference ? t('models.providers.using') : t('models.providers.useModel')}
                                                    </Button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : <p className="fs-mdl-hint">{t('models.providers.noModels')}</p>}
                            </>
                        ) : <p className="fs-mdl-hint">{t('models.providers.select')}</p>}
                    </section>
                </div>
            ) : null}
            <ConnectSheet provider={connecting} onClose={() => setConnecting(undefined)} onConnected={provider => void onConnected(provider)} />
            <Confirm
                open={Boolean(disconnecting)}
                title={t('models.disconnect.title', { provider: disconnecting?.name ?? '' })}
                body={t('models.disconnect.body')}
                confirmLabel={t('models.disconnect.confirm')}
                cancelLabel={t('models.disconnect.cancel')}
                testId="disconnect-confirm"
                onConfirm={() => { if (disconnecting) void disconnect(disconnecting); }}
                onCancel={() => setDisconnecting(undefined)}
            />
        </div>
    );
}
