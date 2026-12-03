import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { api } from '../../app/session';
import { Button, Icon } from '../../design';
import { t } from '../../i18n';
import { openDraftInEditor } from './editor-draft';

/** "What do you want to automate?": sends the instruction to `POST /api/author` and opens the draft in the editor. */
export function AuthorBox() {
    const [instruction, setInstruction] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>();
    const [profiles, setProfiles] = useState<Array<{ id: string; name?: string }>>([]);
    const [profileId, setProfileId] = useState('');

    useEffect(() => {
        let alive = true;
        api().profiles().then(response => alive && setProfiles(response.profiles), () => undefined);
        return () => { alive = false; };
    }, []);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!instruction.trim() || busy) return;
        setBusy(true);
        setError(undefined);
        try {
            const proposal = await api().author({ instruction: instruction.trim(), ...(profileId ? { profileId } : {}) });
            if (!proposal.ok || !proposal.graph) throw new Error(t('home.author.noDraft'));
            const validation = proposal.validation as { warnings?: Array<{ message: string; path?: string }> } | undefined;
            const warnings = proposal.warnings ?? validation?.warnings?.map(issue => (issue.path ? `${issue.path}: ${issue.message}` : issue.message));
            openDraftInEditor({ graph: proposal.graph, origin: 'author', summary: proposal.summary, assumptions: proposal.assumptions, warnings });
        } catch (failure) {
            setError(failure instanceof ApiError && failure.status === 409 ? t('home.author.unavailable') : t('home.author.failed', { detail: failure instanceof Error ? failure.message : String(failure) }));
            setBusy(false);
        }
    };

    return (
        <form className="fs-home-author" onSubmit={submit} data-testid="author-box" aria-labelledby="home-author-title">
            <h2 id="home-author-title" className="fs-home-author__title">
                <Icon name="sparkles" /> {t('home.author.title')}
            </h2>
            <label className="sr-only" htmlFor="home-author-instruction">{t('home.author.label')}</label>
            <textarea
                id="home-author-instruction"
                className="fs-input fs-home-author__input"
                rows={3}
                value={instruction}
                placeholder={t('home.author.placeholder')}
                onChange={event => setInstruction(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit(event); }}
            />
            <div className="fs-home-author__foot">
                <span className="fs-home-hint">{t('home.author.hint')}</span>
                <label className="fs-home-author__profile">
                    <span className="sr-only">{t('home.author.profile')}</span>
                    <select className="fs-input" data-testid="author-profile" value={profileId} title={t('home.author.profile')} onChange={event => setProfileId(event.target.value)}>
                        <option value="">{t('home.author.profileDefault')}</option>
                        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name ? `${profile.name} (${profile.id})` : profile.id}</option>)}
                    </select>
                </label>
                <Button type="submit" variant="ai" icon="sparkles" disabled={!instruction.trim() || busy}>
                    {busy ? t('home.author.drafting') : t('home.author.submit')}
                </Button>
            </div>
            {error ? <p className="fs-home-error" role="alert">{error}</p> : null}
        </form>
    );
}
