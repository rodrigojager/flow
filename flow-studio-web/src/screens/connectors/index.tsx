import { useCallback, useEffect, useState } from 'react';
import type { ConnectorCatalogEntry, ConnectorServer } from '../../api/client';
import { navigate } from '../../app/router';
import { api } from '../../app/session';
import { Button, CodeBox, Pill, type PillTone } from '../../design';
import { t } from '../../i18n';
import { errorText, Loading, matchesSearch, Notice, Sheet, type NoticeState } from '../models/ui';

const PERMISSION_TONE: Record<string, PillTone> = { read: 'blue', write: 'amber', network: 'violet' };

interface ServerEnv { name: string; secret?: string }

const envOf = (value: unknown): ServerEnv[] => (Array.isArray(value) ? value.filter((item): item is ServerEnv => Boolean(item) && typeof item === 'object' && typeof (item as ServerEnv).name === 'string') : []);
const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const entryName = (entry: ConnectorCatalogEntry) => entry.name || entry.id;

interface ToolsState { server: string; tools?: Array<Record<string, unknown>>; error?: string }

/**
 * Connectors (use case 27): the MCP servers of this workspace and the curated catalog. Adding asks for confirmation
 * with the exact command line the server answered, and sends that line back as `confirm` (E7's rule).
 */
export default function ConnectorsScreen() {
    const [catalog, setCatalog] = useState<ConnectorCatalogEntry[]>();
    const [servers, setServers] = useState<ConnectorServer[]>([]);
    const [notice, setNotice] = useState<NoticeState>();
    const [missing, setMissing] = useState<string[]>([]);
    const [search, setSearch] = useState('');
    const [confirming, setConfirming] = useState<ConnectorCatalogEntry>();
    const [confirmError, setConfirmError] = useState<string>();
    const [adding, setAdding] = useState(false);
    const [tools, setTools] = useState<ToolsState>();

    const load = useCallback(async () => {
        try {
            const response = await api().connectors();
            setCatalog(response.catalog);
            setServers(response.servers);
        } catch (failure) {
            setNotice({ tone: 'error', text: t('connectors.loadFailed', { detail: errorText(failure) }) });
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    const add = async (entry: ConnectorCatalogEntry) => {
        setAdding(true);
        setConfirmError(undefined);
        try {
            const response = await api().addConnector(entry.id, { confirm: entry.commandLine });
            setConfirming(undefined);
            setMissing(response.missingSecrets ?? []);
            setNotice({ tone: 'success', text: t('connectors.added', { name: entryName(entry) }) });
            await load();
        } catch (failure) {
            setConfirmError(t('connectors.confirm.failed', { detail: errorText(failure) }));
        } finally {
            setAdding(false);
        }
    };

    const listTools = async (server: string) => {
        setTools({ server });
        try {
            const response = await api().connectorTools(server);
            setTools({ server, tools: response.tools });
        } catch (failure) {
            setTools({ server, error: t('connectors.installed.toolsFailed', { server, detail: errorText(failure) }) });
        }
    };

    const visible = (catalog ?? []).filter(entry => matchesSearch(search, entryName(entry), entry.id, entry.description));

    return (
        <section className="fs-screen fs-mdl" data-testid="screen-connectors" aria-labelledby="screen-connectors-title">
            <header className="fs-screen__head">
                <h1 id="screen-connectors-title" className="fs-screen__title">{t('connectors.title')}</h1>
            </header>
            <p className="fs-screen__summary">{t('connectors.summary')}</p>
            <Notice notice={notice} testId="connectors-notice" />
            {missing.length ? (
                <p className="fs-mdl-notice fs-mdl-notice--info" data-testid="connectors-missing">
                    {t('connectors.missingSecrets', { names: missing.join(', ') })}{' '}
                    <Button size="sm" variant="ghost" icon="key" onClick={() => navigate('/vault')}>{t('connectors.openVault')}</Button>
                </p>
            ) : null}
            {!catalog && !notice ? <Loading /> : null}

            <section className="fs-section" aria-labelledby="connectors-installed-title" data-testid="connectors-installed">
                <h2 id="connectors-installed-title" className="fs-section__title">{t('connectors.installed.title')}</h2>
                {catalog && !servers.length ? <p className="fs-mdl-hint" data-testid="connectors-installed-empty">{t('connectors.installed.empty')}</p> : null}
                {servers.length ? (
                    <ul className="fs-mdl-cards">
                        {servers.map(server => {
                            const env = envOf(server.env);
                            return (
                                <li key={server.id} className="fs-mdl-card" data-testid={`server-${server.id}`}>
                                    <div className="fs-mdl-card__head">
                                        <strong className="mono">{server.id}</strong>
                                        <span className="fs-grow" />
                                        <Button size="sm" icon="search" onClick={() => void listTools(server.id)} disabled={tools?.server === server.id && !tools.tools && !tools.error}>{t('connectors.installed.tools')}</Button>
                                    </div>
                                    <CodeBox code={String(server.command ?? '')} label={t('connectors.installed.command')} wrap />
                                    <p className="fs-mdl-sub">
                                        {t('connectors.installed.env')}: {env.length ? env.map(item => item.secret ?? item.name).join(', ') : t('connectors.installed.noEnv')}
                                    </p>
                                    {tools?.server === server.id ? (
                                        <div className="fs-mdl-tools" role="status" aria-label={t('connectors.installed.toolsTitle', { server: server.id })}>
                                            {tools.error ? <p className="fs-mdl-notice fs-mdl-notice--error">{tools.error}</p>
                                                : !tools.tools ? <p className="fs-mdl-hint">{t('connectors.installed.toolsLoading')}</p>
                                                    : !tools.tools.length ? <p className="fs-mdl-hint">{t('connectors.installed.toolsEmpty')}</p>
                                                        : <ul>{tools.tools.map((tool, index) => <li key={index}><code className="mono">{String(tool.name ?? '')}</code> {String(tool.description ?? '')}</li>)}</ul>}
                                        </div>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                ) : null}
            </section>

            {catalog ? (
                <section className="fs-section" aria-labelledby="connectors-catalog-title" data-testid="connectors-catalog">
                    <div className="fs-mdl-toolbar">
                        <h2 id="connectors-catalog-title" className="fs-section__title">{t('connectors.catalog.title')}</h2>
                        <span className="fs-grow" />
                        <input className="fs-input fs-mdl-search" type="search" aria-label={t('connectors.catalog.search')} placeholder={t('connectors.catalog.search')} value={search} onChange={event => setSearch(event.target.value)} data-testid="connector-search" />
                    </div>
                    {visible.length ? (
                        <ul className="fs-mdl-cards fs-mdl-cards--grid">
                            {visible.map(entry => {
                                const env = stringList(entry.env);
                                const permission = typeof entry.permission === 'string' ? entry.permission : undefined;
                                return (
                                    <li key={entry.id} className="fs-mdl-card" data-testid={`catalog-${entry.id}`}>
                                        <div className="fs-mdl-card__head">
                                            <strong>{entryName(entry)}</strong>
                                            {permission ? <Pill tone={PERMISSION_TONE[permission] ?? 'neutral'}>{t(`connectors.catalog.permission.${permission}`)}</Pill> : null}
                                            <span className="fs-grow" />
                                            {entry.added
                                                ? <Pill tone="green" icon="check">{t('connectors.catalog.added')}</Pill>
                                                : <Button size="sm" variant="primary" icon="plus" onClick={() => { setConfirming(entry); setConfirmError(undefined); }} data-testid={`add-${entry.id}`}>{t('connectors.catalog.add')}</Button>}
                                        </div>
                                        <p className="fs-mdl-sub">{entry.description}</p>
                                        <CodeBox code={entry.commandLine} label={t('connectors.catalog.commandLabel', { name: entryName(entry) })} wrap />
                                        {env.length ? <p className="fs-mdl-sub">{t('connectors.catalog.needs', { names: env.join(', ') })}</p> : null}
                                    </li>
                                );
                            })}
                        </ul>
                    ) : <p className="fs-mdl-hint">{t('connectors.catalog.empty')}</p>}
                </section>
            ) : null}

            <Sheet
                open={Boolean(confirming)}
                onClose={() => setConfirming(undefined)}
                busy={adding}
                title={t('connectors.confirm.title', { name: confirming ? entryName(confirming) : '' })}
                description={t('connectors.confirm.body')}
                testId="connector-confirm"
                footer={(
                    <>
                        <Button onClick={() => setConfirming(undefined)} disabled={adding}>{t('connectors.confirm.cancel')}</Button>
                        <Button variant="primary" onClick={() => { if (confirming) void add(confirming); }} disabled={adding} data-testid="connector-confirm-add">
                            {adding ? t('connectors.confirm.adding') : t('connectors.confirm.confirm')}
                        </Button>
                    </>
                )}
            >
                {confirming ? (
                    <div className="fs-mdl-stack">
                        <CodeBox code={confirming.commandLine} label={t('connectors.catalog.commandLabel', { name: entryName(confirming) })} wrap />
                        {stringList(confirming.env).length ? <p className="fs-mdl-sub">{t('connectors.confirm.secrets', { names: stringList(confirming.env).join(', ') })}</p> : null}
                        {confirmError ? <p className="fs-mdl-notice fs-mdl-notice--error" role="alert">{confirmError}</p> : null}
                    </div>
                ) : null}
            </Sheet>
        </section>
    );
}
