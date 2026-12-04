import { useState } from 'react';
import type { Recipe } from '@jgenui/core';
import type { FlowStudioModelProfile } from 'flow-studio-shared';
import { Button } from '../../design';
import { t } from '../../i18n';
import { HomeScreenPreview } from '../app';
import type { PackForm } from './model';
import { packApi, packErrorText } from './pack-api';

export interface HomeStepProps {
    form: PackForm;
    change(patch: Partial<PackForm>): void;
    /** The flow being packed (workspace-relative path). */
    graphPath: string;
    /** Model profiles reached by API key, as the Studio's AI authoring offers them. */
    profiles: FlowStudioModelProfile[];
}

/** One line of the conversation with the assistant. */
interface Turn { from: 'person' | 'assistant'; text: string; failed?: boolean }

/**
 * Step 2: the app's home screen, built with the Pack assistant. The conversation (Flow's markup) sends each message
 * with the current draft to `POST /api/pack/home-screen`, which answers a changed screen; the draft is drawn live
 * beside it in a `ThemedScope`. "Use this screen" freezes the draft into the package; without one the app opens the
 * Studio, as before.
 */
export function HomeStep({ form, change, graphPath, profiles }: HomeStepProps) {
    const [draft, setDraft] = useState<Recipe | undefined>(form.homeScreen);
    const [turns, setTurns] = useState<Turn[]>([]);
    const [message, setMessage] = useState('');
    const [profileId, setProfileId] = useState(profiles[0]?.id ?? '');
    const [sending, setSending] = useState(false);
    const profile = profiles.find(item => item.id === profileId) ?? profiles[0];
    const used = Boolean(form.homeScreen && draft && form.homeScreen === draft);

    const send = async () => {
        const text = message.trim();
        if (!text || sending) return;
        setSending(true);
        setTurns(current => [...current, { from: 'person', text }]);
        setMessage('');
        try {
            const answer = await packApi.homeScreen({
                graph: graphPath,
                message: text,
                ...(draft ? { recipe: draft } : {}),
                ...(profile ? { model: { providerId: profile.providerId, modelId: profile.modelId, ...(profile.reasonDefault ? { reasoningEffort: profile.reasonDefault } : {}) } } : {})
            });
            setDraft(answer.recipe);
            setTurns(current => [...current, { from: 'assistant', text: t('pack.home.proposed', { title: answer.recipe.title }) }]);
        } catch (failure) {
            setTurns(current => [...current, { from: 'assistant', text: packErrorText(failure), failed: true }]);
        } finally {
            setSending(false);
        }
    };

    return (
        <div className="fs-pack-pane" data-testid="pack-step-home">
            <h2 className="fs-pack-pane__title">{t('pack.steps.home')}</h2>
            <p className="fs-pack-pane__lead">{t('pack.home.lead')}</p>
            <div className="fs-pack-home">
                <div className="fs-pack-home__chat">
                    <label className="fs-field">
                        <span className="fs-field__label">{t('pack.home.profile')}</span>
                        {profiles.length ? (
                            <select className="fs-input" data-testid="pack-home-profile" value={profile?.id ?? ''} onChange={event => setProfileId(event.target.value)}>
                                {profiles.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
                            </select>
                        ) : <span className="fs-field__help" data-testid="pack-home-no-profile">{t('pack.home.noProfile')}</span>}
                    </label>
                    <ol className="fs-pack-home__turns" aria-label={t('pack.home.conversation')} data-testid="pack-home-turns">
                        {turns.length ? turns.map((turn, index) => (
                            <li key={index} className="fs-pack-home__turn" data-from={turn.from} data-failed={turn.failed ? 'true' : undefined} data-testid={turn.from === 'assistant' ? 'pack-home-reply' : 'pack-home-said'}>
                                <span className="fs-label">{turn.from === 'person' ? t('pack.home.you') : t('pack.home.assistant')}</span>
                                <span role={turn.failed ? 'alert' : undefined}>{turn.text}</span>
                            </li>
                        )) : <li className="fs-pack-home__turn fs-field__help">{t('pack.home.empty')}</li>}
                    </ol>
                    <label className="fs-field">
                        <span className="fs-field__label">{draft ? t('pack.home.changeLabel') : t('pack.home.askLabel')}</span>
                        <textarea className="fs-input" rows={3} data-testid="pack-home-message" value={message} placeholder={t('pack.home.placeholder')} onChange={event => setMessage(event.target.value)} />
                    </label>
                    <div className="fs-pack-home__buttons">
                        <Button variant="primary" data-testid="pack-home-send" disabled={!message.trim() || sending} onClick={() => void send()}>
                            {sending ? t('pack.home.sending') : t('pack.home.send')}
                        </Button>
                        <Button data-testid="pack-home-use" disabled={!draft || used} onClick={() => change({ homeScreen: draft })}>{t('pack.home.use')}</Button>
                        {form.homeScreen ? <Button data-testid="pack-home-remove" onClick={() => change({ homeScreen: undefined })}>{t('pack.home.remove')}</Button> : null}
                    </div>
                    <p className="fs-field__help" role="status" data-testid="pack-home-state">{form.homeScreen ? t('pack.home.used', { title: form.homeScreen.title }) : t('pack.home.none')}</p>
                </div>
                <div className="fs-pack-home__preview" aria-label={t('pack.home.preview')}>
                    {draft ? <HomeScreenPreview recipe={draft} testId="pack-home-preview" /> : <p className="fs-field__help">{t('pack.home.noDraft')}</p>}
                </div>
            </div>
        </div>
    );
}
