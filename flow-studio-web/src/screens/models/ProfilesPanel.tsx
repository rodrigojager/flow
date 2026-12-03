import { useState, type FormEvent } from 'react';
import type { FlowStudioModelProfile, FlowStudioReasoningEffort, FlowStudioRunnerCapability, FlowStudioServiceTier } from '@cybervinci/flow-shared';
import { Button, Field } from '../../design';
import { t } from '../../i18n';
import { Confirm, errorText, Notice, type NoticeState } from './ui';

const REASONING: FlowStudioReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh'];
const TIERS: FlowStudioServiceTier[] = ['default', 'fast', 'flex'];
const NUMBER_FIELDS = ['contextWindow', 'maxOutputTokens', 'costPerMTokPrompt', 'costPerMTokOutput'] as const;
type NumberField = (typeof NUMBER_FIELDS)[number];

/** The form's text state of one profile: lists and numbers as the user types them. */
interface Draft {
    /** Id of the profile being edited; empty for a new one. */
    editing: string;
    id: string;
    name: string;
    providerId: string;
    modelId: string;
    runnerId: string;
    command: string;
    description: string;
    reasonDefault: FlowStudioReasoningEffort;
    serviceTierDefault: FlowStudioServiceTier;
    tags: string;
    capabilities: string;
    contextWindow: string;
    maxOutputTokens: string;
    costPerMTokPrompt: string;
    costPerMTokOutput: string;
}

const EMPTY: Draft = {
    editing: '', id: '', name: '', providerId: '', modelId: '', runnerId: '', command: '', description: '',
    reasonDefault: 'medium', serviceTierDefault: 'default', tags: '', capabilities: '',
    contextWindow: '', maxOutputTokens: '', costPerMTokPrompt: '', costPerMTokOutput: ''
};

const SESSION_CAPABILITIES = 'text, reasoning, tools, files, structured-output, sessions, subagents';

/** The presets of the current Studio: a profile that reuses the sign-in and default model of each runner. */
const PRESETS = [
    { key: 'Codex', runner: 'codex', reason: 'high', tags: 'subscription, coding' },
    { key: 'Cybervinci', runner: 'cybervinci', reason: 'high', tags: 'local, coding, tools' },
    { key: 'Opencode', runner: 'opencode', reason: 'medium', tags: 'local, flexible' }
] as const;

function presetDraft(preset: (typeof PRESETS)[number]): Draft {
    return {
        ...EMPTY,
        id: `${preset.runner}-default`,
        name: t(`models.profiles.preset${preset.key}Name`),
        description: t(`models.profiles.preset${preset.key}Description`),
        providerId: preset.runner,
        runnerId: preset.runner,
        modelId: 'default',
        reasonDefault: preset.reason,
        tags: preset.tags,
        capabilities: SESSION_CAPABILITIES
    };
}

function toDraft(profile: FlowStudioModelProfile): Draft {
    const number = (value: number | undefined) => (value === undefined ? '' : String(value));
    return {
        editing: profile.id,
        id: profile.id,
        name: profile.name ?? '',
        providerId: profile.providerId ?? '',
        modelId: profile.modelId ?? '',
        runnerId: profile.runnerId ?? '',
        command: profile.command ?? '',
        description: profile.description ?? '',
        reasonDefault: profile.reasonDefault ?? 'medium',
        serviceTierDefault: profile.serviceTierDefault ?? 'default',
        tags: (profile.tags ?? []).join(', '),
        capabilities: (profile.capabilities ?? []).join(', '),
        contextWindow: number(profile.contextWindow),
        maxOutputTokens: number(profile.maxOutputTokens),
        costPerMTokPrompt: number(profile.costPerMTokPrompt),
        costPerMTokOutput: number(profile.costPerMTokOutput)
    };
}

const list = (value: string) => value.split(',').map(item => item.trim()).filter(Boolean);

/** Turns the draft into a profile, or names the first invalid field. */
function fromDraft(draft: Draft): { profile?: FlowStudioModelProfile; error?: string } {
    if (!draft.id.trim() || !draft.providerId.trim() || !draft.modelId.trim()) return { error: t('models.profiles.required') };
    const numbers: Partial<Record<NumberField, number>> = {};
    for (const field of NUMBER_FIELDS) {
        const raw = draft[field].trim();
        if (!raw) continue;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) return { error: t('models.profiles.numberInvalid', { field: t(`models.profiles.fields.${field}`) }) };
        numbers[field] = value;
    }
    const profile: FlowStudioModelProfile = {
        id: draft.id.trim(),
        name: draft.name.trim() || draft.id.trim(),
        providerId: draft.providerId.trim(),
        modelId: draft.modelId.trim(),
        reasonDefault: draft.reasonDefault,
        serviceTierDefault: draft.serviceTierDefault,
        tags: list(draft.tags),
        capabilities: list(draft.capabilities) as FlowStudioRunnerCapability[],
        ...numbers
    };
    if (draft.runnerId.trim()) profile.runnerId = draft.runnerId.trim();
    if (draft.command.trim()) profile.command = draft.command.trim();
    if (draft.description.trim()) profile.description = draft.description.trim();
    return { profile };
}

export interface ProfilesPanelProps {
    profiles?: FlowStudioModelProfile[];
    loadError?: string;
    saveProfiles(profiles: FlowStudioModelProfile[]): Promise<number>;
}

/** Model profiles (PAR-17): list, edit every field, delete, and the Codex, CyberVinci and OpenCode presets. */
export function ProfilesPanel({ profiles, loadError, saveProfiles }: ProfilesPanelProps) {
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [notice, setNotice] = useState<NoticeState>();
    const [busy, setBusy] = useState(false);
    const [deleting, setDeleting] = useState<FlowStudioModelProfile>();

    const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
    const text = (key: keyof Draft, testId?: string, type = 'text') => (
        <input className="fs-input" type={type} value={draft[key]} onChange={event => set(key)(event.target.value as never)} data-testid={testId} />
    );

    const persist = async (next: FlowStudioModelProfile[]) => {
        setBusy(true);
        try {
            const count = await saveProfiles(next);
            setNotice({ tone: 'success', text: t('models.profiles.saved', { count }) });
            return true;
        } catch (failure) {
            setNotice({ tone: 'error', text: t('models.profiles.saveFailed', { detail: errorText(failure) }) });
            return false;
        } finally {
            setBusy(false);
        }
    };

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const { profile, error } = fromDraft(draft);
        if (!profile) return setNotice({ tone: 'error', text: error ?? '' });
        const rest = (profiles ?? []).filter(item => item.id !== profile.id && item.id !== draft.editing);
        if (await persist([...rest, profile])) setDraft(EMPTY);
    };

    const remove = async (profile: FlowStudioModelProfile) => {
        setDeleting(undefined);
        if (await persist((profiles ?? []).filter(item => item.id !== profile.id)) && draft.editing === profile.id) setDraft(EMPTY);
    };

    return (
        <div className="fs-mdl-stack" data-testid="profiles-panel">
            <p className="fs-mdl-hint">{t('models.profiles.intro')}</p>
            <Notice notice={notice ?? (loadError ? { tone: 'error', text: t('models.profiles.loadFailed', { detail: loadError }) } : undefined)} testId="profiles-notice" />
            <section className="fs-section" aria-labelledby="profiles-list-title">
                <h2 id="profiles-list-title" className="fs-section__title">{t('models.profiles.listTitle')}</h2>
                {profiles && !profiles.length ? <p className="fs-mdl-hint">{t('models.profiles.empty')}</p> : null}
                {profiles?.length ? (
                    <div className="fs-mdl-tablewrap">
                        <table className="fs-mdl-table" data-testid="profiles-table">
                            <thead>
                                <tr>
                                    <th scope="col">{t('models.profiles.name')}</th>
                                    <th scope="col">{t('models.profiles.binding')}</th>
                                    <th scope="col">{t('models.profiles.runner')}</th>
                                    <th scope="col"><span className="sr-only">{t('models.profiles.actions')}</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {profiles.map(profile => (
                                    <tr key={profile.id} data-testid={`profile-row-${profile.id}`}>
                                        <td><strong>{profile.name || profile.id}</strong><div className="fs-mdl-sub mono">{profile.id}</div></td>
                                        <td className="mono">{profile.providerId} / {profile.modelId}</td>
                                        <td>{profile.runnerId ?? '—'}</td>
                                        <td className="fs-mdl-rowacts">
                                            <Button size="sm" variant="ghost" icon="pencil" onClick={() => setDraft(toDraft(profile))} aria-label={`${t('models.profiles.edit')} ${profile.name || profile.id}`}>{t('models.profiles.edit')}</Button>
                                            <Button size="sm" variant="danger" icon="trash" onClick={() => setDeleting(profile)} disabled={busy} aria-label={`${t('models.profiles.delete')} ${profile.name || profile.id}`}>{t('models.profiles.delete')}</Button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : null}
            </section>

            <section className="fs-section" aria-labelledby="profiles-form-title">
                <div className="fs-mdl-toolbar">
                    <h2 id="profiles-form-title" className="fs-section__title">{draft.editing ? t('models.profiles.editTitle', { id: draft.editing }) : t('models.profiles.newTitle')}</h2>
                    <span className="fs-grow" />
                    {draft.editing ? <Button size="sm" icon="plus" onClick={() => setDraft(EMPTY)}>{t('models.profiles.new')}</Button> : null}
                </div>
                <div className="fs-mdl-presets" role="group" aria-label={t('models.profiles.presets')}>
                    <span className="fs-label">{t('models.profiles.presets')}</span>
                    {PRESETS.map(preset => (
                        <Button key={preset.runner} size="sm" variant="ghost" icon="plus" onClick={() => setDraft(presetDraft(preset))} data-testid={`preset-${preset.runner}`}>
                            {t(`models.profiles.preset${preset.key}`)}
                        </Button>
                    ))}
                </div>
                <form className="fs-mdl-stack" onSubmit={submit} noValidate data-testid="profile-form">
                    <div className="fs-mdl-grid">
                        <Field label={t('models.profiles.fields.id')}>{text('id', 'profile-id')}</Field>
                        <Field label={t('models.profiles.fields.name')}>{text('name', 'profile-name')}</Field>
                        <Field label={t('models.profiles.fields.providerId')}>{text('providerId', 'profile-provider')}</Field>
                        <Field label={t('models.profiles.fields.modelId')}>{text('modelId', 'profile-model')}</Field>
                        <Field label={t('models.profiles.fields.reasonDefault')}>
                            <select className="fs-input" value={draft.reasonDefault} onChange={event => set('reasonDefault')(event.target.value as FlowStudioReasoningEffort)} data-testid="profile-reasoning">
                                {REASONING.map(value => <option key={value} value={value}>{t(`models.profiles.reasoning.${value}`)}</option>)}
                            </select>
                        </Field>
                        <Field label={t('models.profiles.fields.serviceTierDefault')}>
                            <select className="fs-input" value={draft.serviceTierDefault} onChange={event => set('serviceTierDefault')(event.target.value as FlowStudioServiceTier)} data-testid="profile-tier">
                                {TIERS.map(value => <option key={value} value={value}>{t(`models.profiles.tier.${value}`)}</option>)}
                            </select>
                        </Field>
                        <Field label={t('models.profiles.fields.runnerId')}>{text('runnerId', 'profile-runner')}</Field>
                        <Field label={t('models.profiles.fields.tags')}>{text('tags', 'profile-tags')}</Field>
                    </div>
                    <Field label={t('models.profiles.fields.command')} help={t('models.profiles.fields.commandHelp')}>{text('command', 'profile-command')}</Field>
                    <Field label={t('models.profiles.fields.description')}>
                        <textarea className="fs-input" rows={3} value={draft.description} onChange={event => set('description')(event.target.value)} data-testid="profile-description" />
                    </Field>
                    <details className="fs-mdl-details">
                        <summary>{t('models.profiles.fields.advanced')}</summary>
                        <div className="fs-mdl-grid">
                            {NUMBER_FIELDS.map(field => (
                                <Field key={field} label={t(`models.profiles.fields.${field}`)}>{text(field, `profile-${field}`, 'number')}</Field>
                            ))}
                        </div>
                        <Field label={t('models.profiles.fields.capabilities')}>{text('capabilities', 'profile-capabilities')}</Field>
                    </details>
                    <div className="fs-mdl-actions">
                        <Button type="submit" variant="primary" disabled={busy || !profiles} data-testid="profile-save">{busy ? t('models.profiles.saving') : t('models.profiles.save')}</Button>
                    </div>
                </form>
            </section>
            <Confirm
                open={Boolean(deleting)}
                title={t('models.profiles.deleteTitle', { name: deleting?.name || deleting?.id || '' })}
                body={t('models.profiles.deleteBody')}
                confirmLabel={t('models.profiles.deleteConfirm')}
                cancelLabel={t('models.profiles.cancel')}
                testId="profile-delete-confirm"
                onConfirm={() => { if (deleting) void remove(deleting); }}
                onCancel={() => setDeleting(undefined)}
            />
        </div>
    );
}
