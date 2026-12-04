/**
 * The `agentTools` of an agent step (ADR-0017): one checkbox per tool the model may call natively, the workspace's
 * MCP servers expanded on demand, and a JSON box for the fixed `config` of a tool that needs one (a connection).
 */
import { useEffect, useState } from 'react';
import { errorText } from '../../api/client';
import { Button, Pill } from '../../design';
import { t } from '../../i18n';
import { JsonControl } from './FieldControls';
import { fetchAgentTools, type AgentToolEffect, type AgentToolInfo, type AgentToolsAnswer } from './tools-api';

export interface AgentToolListing {
    use: string;
    config?: Record<string, unknown>;
}

/** The listings of a node value, ignoring anything that is not one. */
export function agentToolListings(value: unknown): AgentToolListing[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is AgentToolListing => Boolean(item) && typeof item === 'object' && typeof (item as AgentToolListing).use === 'string');
}

/** Lists or unlists `use`; an empty list removes the field. */
export function toggleAgentTool(listings: AgentToolListing[], use: string, listed: boolean): AgentToolListing[] | undefined {
    const rest = listings.filter(item => item.use !== use);
    const next = listed ? [...rest, { use }] : rest;
    return next.length ? next : undefined;
}

/** Sets the fixed config of a listed tool; no config removes the key. */
export function setAgentToolConfig(listings: AgentToolListing[], use: string, config: unknown): AgentToolListing[] {
    return listings.map(item => {
        if (item.use !== use) return item;
        const { config: _previous, ...rest } = item;
        return config && typeof config === 'object' && !Array.isArray(config) ? { ...rest, config: config as Record<string, unknown> } : rest;
    });
}

/** Effects that change something outside the run; such a tool needs `tool:mutate` and forbids a retry. */
export function isMutatingEffect(effect: AgentToolEffect): boolean {
    return effect !== 'none' && effect !== 'read';
}

/** The effect of a listing whose tool is not loaded: an MCP listing's declared permission, else unknown. */
function listedEffect(listing: AgentToolListing): AgentToolEffect {
    const permission = listing.config?.permission;
    if (!listing.use.startsWith('mcp:')) return 'custom';
    return permission === 'write' || permission === 'network' ? permission : 'read';
}

const slug = (use: string) => use.replace(/[^A-Za-z0-9_-]/g, '-');

interface ServerState { loading?: boolean; tools?: AgentToolInfo[]; error?: string }

function ToolRow({ tool, listing, onToggle, onConfig }: { tool: AgentToolInfo; listing?: AgentToolListing; onToggle(listed: boolean): void; onConfig(config: unknown): void }) {
    const id = slug(tool.use);
    const description = tool.source === 'block' ? t(`tools.blocks.${tool.use}`, { defaultValue: tool.description }) : tool.description;
    return (
        <div className="fs-objects__item" data-testid={`agent-tool-${id}`}>
            <label className="fs-ifield">
                <span>
                    <input type="checkbox" data-testid={`agent-tool-check-${id}`} checked={Boolean(listing)} onChange={event => onToggle(event.target.checked)} />{' '}
                    <strong className="mono">{tool.name}</strong>{' '}
                    <Pill tone={isMutatingEffect(tool.effect) ? 'amber' : 'neutral'}>{t(`tools.effect.${tool.effect}`)}</Pill>
                </span>
                {description ? <span className="fs-field__help">{description}</span> : null}
            </label>
            {listing && tool.requiredConfig?.length ? (
                <JsonControl
                    label={t('tools.config', { keys: tool.requiredConfig.join(', ') })}
                    testId={`agent-tool-config-${id}`}
                    value={listing.config}
                    onChange={onConfig}
                />
            ) : null}
        </div>
    );
}

export function AgentToolsControl({ value, onChange, testId, load = fetchAgentTools }: {
    value: unknown;
    onChange(value: AgentToolListing[] | undefined): void;
    testId: string;
    load?: (server?: string) => Promise<AgentToolsAnswer>;
}) {
    const listings = agentToolListings(value);
    const [answer, setAnswer] = useState<AgentToolsAnswer>();
    const [error, setError] = useState<string>();
    const [servers, setServers] = useState<Record<string, ServerState>>({});
    useEffect(() => {
        let live = true;
        load().then(result => { if (live) setAnswer(result); }).catch(caught => { if (live) setError(errorText(caught)); });
        return () => { live = false; };
    }, [load]);
    const expand = (server: string) => {
        setServers(current => ({ ...current, [server]: { loading: true } }));
        load(server).then(result => {
            const failed = result.servers.find(item => item.id === server)?.error;
            setServers(current => ({ ...current, [server]: failed ? { error: failed } : { tools: result.tools } }));
        }).catch(caught => setServers(current => ({ ...current, [server]: { error: errorText(caught) } })));
    };
    const collapse = (server: string) => setServers(current => {
        const { [server]: _closed, ...rest } = current;
        return rest;
    });
    const row = (tool: AgentToolInfo) => (
        <ToolRow
            key={tool.use}
            tool={tool}
            listing={listings.find(item => item.use === tool.use)}
            onToggle={listed => onChange(toggleAgentTool(listings, tool.use, listed))}
            onConfig={config => onChange(setAgentToolConfig(listings, tool.use, config))}
        />
    );
    const shown = new Set([...(answer?.tools ?? []), ...Object.values(servers).flatMap(state => state.tools ?? [])].map(tool => tool.use));
    // Listings of servers not expanded (or tools no longer offered) stay visible so they can be removed.
    const others = listings.filter(item => !shown.has(item.use));
    return (
        <div className="fs-ifield" data-testid={testId} role="group" aria-label={t('tools.label')}>
            <span className="fs-field__label">{t('tools.label')}</span>
            <span className="fs-field__help">{t('tools.help')}</span>
            {error ? <span className="fs-field__help" role="alert">{t('tools.loadFailed', { error })}</span> : null}
            {!answer && !error ? <span className="fs-field__help">{t('tools.loading')}</span> : null}
            {answer?.tools.map(row)}
            {answer?.servers.length ? <span className="fs-field__label">{t('tools.servers')}</span> : null}
            {answer?.servers.map(server => {
                const state = servers[server.id];
                return (
                    <div key={server.id} className="fs-ifield" data-testid={`agent-tools-server-${slug(server.id)}`}>
                        <span>
                            <strong className="mono">{server.id}</strong>{' '}
                            {state && !state.loading
                                ? <Button size="sm" variant="ghost" onClick={() => collapse(server.id)}>{t('tools.hideServer')}</Button>
                                : <Button size="sm" disabled={state?.loading} onClick={() => expand(server.id)}>{t(state?.loading ? 'tools.loadingServer' : 'tools.showServer')}</Button>}
                        </span>
                        {state?.error ? <span className="fs-field__help" role="alert">{t('tools.serverFailed', { error: state.error })}</span> : null}
                        {state?.tools?.length === 0 ? <span className="fs-field__help">{t('tools.serverEmpty')}</span> : null}
                        {state?.tools?.map(row)}
                    </div>
                );
            })}
            {others.map(item => row({ use: item.use, name: item.use, description: t('tools.notLoaded'), source: 'mcp', effect: listedEffect(item) }))}
        </div>
    );
}
