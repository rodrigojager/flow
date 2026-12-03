import { useCallback, useEffect, useState } from 'react';
import { Tabs } from 'radix-ui';
import type { FlowStudioModelProfile } from '@cybervinci/flow-shared';
import type { ScreenProps } from '../../app/routes';
import { api } from '../../app/session';
import { t } from '../../i18n';
import { ChannelsPanel } from './ChannelsPanel';
import { ProfilesPanel } from './ProfilesPanel';
import { ProvidersPanel } from './ProvidersPanel';
import { errorText } from './ui';

const TABS = ['providers', 'profiles', 'channels'] as const;
type Tab = (typeof TABS)[number];

const isTab = (value: string | null): value is Tab => TABS.some(tab => tab === value);

/** Models and runners: the provider catalog, model profiles with presets, and the Telegram and e-mail channels. */
export default function ModelsScreen({ query }: ScreenProps) {
    const initial = query.get('tab');
    const [tab, setTab] = useState<Tab>(isTab(initial) ? initial : 'providers');
    const [profiles, setProfiles] = useState<FlowStudioModelProfile[]>();
    const [profilesError, setProfilesError] = useState<string>();

    const loadProfiles = useCallback(async () => {
        try {
            setProfiles((await api().profiles()).profiles);
            setProfilesError(undefined);
        } catch (failure) {
            setProfilesError(errorText(failure));
        }
    }, []);

    useEffect(() => { void loadProfiles(); }, [loadProfiles]);

    /** The profiles route replaces the workspace catalog with the list it receives; the list is reloaded after. */
    const saveProfiles = useCallback(async (next: FlowStudioModelProfile[]) => {
        const { count } = await api().saveProfiles(next);
        await loadProfiles();
        return count;
    }, [loadProfiles]);

    return (
        <section className="fs-screen fs-mdl" data-testid="screen-models" aria-labelledby="screen-models-title">
            <header className="fs-screen__head">
                <h1 id="screen-models-title" className="fs-screen__title">{t('models.title')}</h1>
            </header>
            <p className="fs-screen__summary">{t('models.summary')}</p>
            <Tabs.Root value={tab} onValueChange={value => { if (isTab(value)) setTab(value); }} className="fs-mdl-tabs">
                <Tabs.List className="fs-mdl-tabs__list" aria-label={t('models.tabs.label')}>
                    {TABS.map(id => (
                        <Tabs.Trigger key={id} value={id} className="fs-mdl-tabs__tab" data-testid={`models-tab-${id}`}>{t(`models.tabs.${id}`)}</Tabs.Trigger>
                    ))}
                </Tabs.List>
                <Tabs.Content value="providers" className="fs-mdl-tabs__panel">
                    <ProvidersPanel profiles={profiles ?? []} saveProfiles={saveProfiles} />
                </Tabs.Content>
                <Tabs.Content value="profiles" className="fs-mdl-tabs__panel">
                    <ProfilesPanel profiles={profiles} loadError={profilesError} saveProfiles={saveProfiles} />
                </Tabs.Content>
                <Tabs.Content value="channels" className="fs-mdl-tabs__panel">
                    <ChannelsPanel />
                </Tabs.Content>
            </Tabs.Root>
        </section>
    );
}
