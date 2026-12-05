import { useState } from 'react';
import { applySkin, applyTheme, currentSkin, initialTheme, SKINS, type Skin, type Theme } from '../../app/theme';
import { Segmented } from '../../design';
import { LOCALES, setLocale, t, useLocale, type Locale } from '../../i18n';

/** Settings: the language switch (stored per user), and the theme and look of this page. */
export default function SettingsScreen() {
    const locale = useLocale();
    const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : initialTheme()));
    const [skin, setSkin] = useState<Skin>(currentSkin);
    return (
        <section className="fs-screen" data-testid="screen-settings" aria-labelledby="screen-settings-title">
            <header className="fs-screen__head">
                <h1 id="screen-settings-title" className="fs-screen__title">{t('settings.title')}</h1>
            </header>
            <p className="fs-screen__summary">{t('settings.summary')}</p>
            <section className="fs-section" aria-labelledby="settings-language">
                <h2 id="settings-language" className="fs-section__title">{t('settings.language.title')}</h2>
                <Segmented<Locale>
                    label={t('settings.language.title')}
                    testId="locale-switch"
                    value={locale}
                    options={LOCALES.map(value => ({ value, label: t(`settings.language.${value}`) }))}
                    onChange={setLocale}
                />
                <p className="fs-field__help">{t('settings.language.help')}</p>
            </section>
            <section className="fs-section" aria-labelledby="settings-theme">
                <h2 id="settings-theme" className="fs-section__title">{t('settings.theme.title')}</h2>
                <Segmented<Theme>
                    label={t('settings.theme.title')}
                    testId="theme-switch"
                    value={theme}
                    options={[{ value: 'dark', label: t('settings.theme.dark') }, { value: 'light', label: t('settings.theme.light') }]}
                    onChange={value => { setTheme(value); applyTheme(value); }}
                />
            </section>
            <section className="fs-section" aria-labelledby="settings-skin">
                <h2 id="settings-skin" className="fs-section__title">{t('settings.skin.title')}</h2>
                <Segmented<Skin>
                    label={t('settings.skin.title')}
                    testId="skin-switch"
                    value={skin}
                    options={SKINS.map(value => ({ value, label: t(`settings.skin.${value}`) }))}
                    onChange={value => { setSkin(value); applySkin(value); }}
                />
                <p className="fs-field__help">{t('settings.skin.help')}</p>
            </section>
        </section>
    );
}
