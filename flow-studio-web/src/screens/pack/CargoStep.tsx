import { useState } from 'react';
import type { FlowStudioGraph, FlowStudioModelProfile } from '@cybervinci/flow-shared';
import { Button, Icon, Segmented } from '../../design';
import { t } from '../../i18n';
import { switchable, type PackForm, type PackResult, type PortabilityItem } from './model';

export interface CargoStepProps {
    form: PackForm;
    change(patch: Partial<PackForm>): void;
    graphPath: string;
    graph?: FlowStudioGraph;
    result?: PackResult;
    profiles: FlowStudioModelProfile[];
    busy: boolean;
    onSwitch(nodeId: string, profile: FlowStudioModelProfile): void;
}

/** "Switch to the API profile" for one report item: the API profiles of the workspace and the button. */
function SwitchProfile({ item, profiles, busy, onSwitch }: { item: PortabilityItem; profiles: FlowStudioModelProfile[]; busy: boolean; onSwitch: CargoStepProps['onSwitch'] }) {
    const [chosen, setChosen] = useState(profiles[0]?.id ?? '');
    if (!profiles.length) return <span className="fs-pack-row__note">{t('pack.cargo.noApiProfile')}</span>;
    const profile = profiles.find(candidate => candidate.id === chosen) ?? profiles[0];
    return (
        <div className="fs-pack-row__switch">
            <select className="fs-input" aria-label={t('pack.cargo.switchProfile', { node: item.nodeId ?? '' })} value={profile.id} onChange={event => setChosen(event.target.value)} data-testid={`pack-profile-${item.nodeId}`}>
                {profiles.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name || candidate.id}</option>)}
            </select>
            <Button size="sm" disabled={busy} data-testid={`pack-switch-${item.nodeId}`} onClick={() => onSwitch(item.nodeId!, profile)}>{t('pack.cargo.switch')}</Button>
        </div>
    );
}

/** Step 2: what goes along (the flow, the engine, its files), the portability report, the keys and the data option. */
export function CargoStep({ form, change, graphPath, graph, result, profiles, busy, onSwitch }: CargoStepProps) {
    const workspaceFiles = (result?.files ?? []).filter(file => file.startsWith('workspace/')).map(file => file.slice('workspace/'.length));
    const otherFiles = workspaceFiles.filter(file => file !== graphPath.replace(/\\/g, '/'));
    const items = result?.report.items ?? [];
    const warnings = items.filter(item => item.severity === 'warning');
    return (
        <div className="fs-pack-pane" data-testid="pack-step-cargo">
            <h2 className="fs-pack-pane__title">{t('pack.steps.cargo')}</h2>
            <p className="fs-pack-pane__lead">{t('pack.cargo.lead')}</p>

            <div className="fs-pack-row">
                <span className="fs-pack-ok"><Icon name="check" size={16} /></span>
                <div className="fs-pack-row__text">
                    <b>{t('pack.cargo.flow')}</b>
                    <span className="mono">{t('pack.cargo.flowDetail', { file: graphPath, nodes: graph?.nodes.length ?? 0, triggers: graph?.triggers?.length ?? 0 })}</span>
                </div>
            </div>
            <div className="fs-pack-row">
                <span className="fs-pack-ok"><Icon name="check" size={16} /></span>
                <div className="fs-pack-row__text"><b>{t('pack.cargo.engine')}</b><span>{t('pack.cargo.engineDetail')}</span></div>
            </div>
            <div className="fs-pack-row" data-testid="pack-files">
                <span className="fs-pack-ok"><Icon name="check" size={16} /></span>
                <div className="fs-pack-row__text">
                    <b>{t('pack.cargo.files')}</b>
                    {otherFiles.length ? <ul className="fs-pack-files">{otherFiles.map(file => <li key={file} className="mono">{file}</li>)}</ul> : <span>{t('pack.cargo.filesNone')}</span>}
                </div>
            </div>

            <div className={`fs-pack-row${warnings.length ? ' fs-pack-row--warn' : ''}`} data-testid="pack-report">
                <span className={warnings.length ? 'fs-pack-warn' : 'fs-pack-ok'}><Icon name={warnings.length ? 'alert' : 'check'} size={16} /></span>
                <div className="fs-pack-row__text">
                    <b>{warnings.length ? t('pack.cargo.warnings', { count: warnings.length }) : t('pack.cargo.portable')}</b>
                </div>
            </div>
            {items.map((item, index) => (
                <div key={`${item.code}-${item.subject}-${index}`} className="fs-pack-row fs-pack-row--warn fs-pack-row--item" data-testid="pack-report-item" data-code={item.code} data-node={item.nodeId}>
                    <span className="fs-pack-warn"><Icon name="alert" size={16} /></span>
                    <div className="fs-pack-row__text"><b>{item.message}</b><span>{item.suggestion}</span></div>
                    {switchable(item) ? <SwitchProfile item={item} profiles={profiles} busy={busy} onSwitch={onSwitch} /> : null}
                </div>
            ))}

            <div className="fs-pack-row" data-testid="pack-secrets">
                <span className="fs-pack-lk"><Icon name="key" size={16} /></span>
                <div className="fs-pack-row__text">
                    <b>{t('pack.cargo.secrets')}</b>
                    {result?.secrets.length
                        ? <ul className="fs-pack-files">{result.secrets.map(secret => <li key={secret.name}>{secret.label ? `${secret.label} (${secret.name})` : secret.name}</li>)}</ul>
                        : <span>{t('pack.cargo.secretsNone')}</span>}
                </div>
            </div>

            <div className="fs-pack-row">
                <span className="fs-pack-lk"><Icon name="table" size={16} /></span>
                <div className="fs-pack-row__text"><b>{t('pack.cargo.data')}</b><span>{t('pack.cargo.dataHelp')}</span></div>
                <Segmented
                    label={t('pack.cargo.data')}
                    testId="pack-data"
                    value={form.data}
                    onChange={value => change({ data: value })}
                    options={[{ value: 'empty', label: t('pack.cargo.dataEmpty') }, { value: 'copy', label: t('pack.cargo.dataCopy') }]}
                />
            </div>
            <p className="fs-pack-note">{t('pack.cargo.secretsNote')}</p>
        </div>
    );
}
