import { t } from '../../i18n';
import { VaultPanel } from '../models/VaultPanel';

/** Vault: the secrets stored for flows (slice W6); values are written only and never shown back. */
export default function VaultScreen() {
    return (
        <section className="fs-screen" data-testid="screen-vault" aria-labelledby="screen-vault-title">
            <header className="fs-screen__head">
                <h1 id="screen-vault-title" className="fs-screen__title">{t('vault.title')}</h1>
            </header>
            <p className="fs-screen__summary">{t('vault.summary')}</p>
            <VaultPanel />
        </section>
    );
}
