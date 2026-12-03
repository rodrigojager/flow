import { Button } from '../design';
import { t } from '../i18n';
import { navigate } from './router';

export function NotFound() {
    return (
        <section className="fs-screen" data-testid="screen-not-found">
            <h1 className="fs-screen__title">{t('shell.notFound.title')}</h1>
            <p className="fs-screen__summary">{t('shell.notFound.summary')}</p>
            <div>
                <Button icon="layers" onClick={() => navigate('/')}>{t('shell.notFound.home')}</Button>
            </div>
        </section>
    );
}
