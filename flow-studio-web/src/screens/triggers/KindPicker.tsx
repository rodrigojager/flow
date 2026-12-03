import type { FlowStudioTriggerKind } from 'flow-studio-shared';
import { Button, Icon } from '../../design';
import { TRIGGER_KIND_ICON } from '../../graph/GraphNodes';
import { t } from '../../i18n';
import { TRIGGER_KINDS } from './model';

export interface KindPickerProps {
    onPick(kind: FlowStudioTriggerKind): void;
    onCancel(): void;
}

/** The first step of a new trigger: what starts the flow. */
export function KindPicker({ onPick, onCancel }: KindPickerProps) {
    return (
        <section className="fs-trg-card" data-testid="trigger-kind-picker" aria-labelledby="trigger-kind-title">
            <header className="fs-trg-card__head">
                <h2 id="trigger-kind-title" className="fs-trg-card__title">{t('triggers.picker.title')}</h2>
                <span className="fs-grow" />
                <Button size="sm" variant="ghost" data-testid="trigger-kind-cancel" onClick={onCancel}>{t('triggers.picker.cancel')}</Button>
            </header>
            <ul className="fs-trg-kinds">
                {TRIGGER_KINDS.map(kind => (
                    <li key={kind}>
                        <button type="button" className="fs-trg-kind" data-testid={`trigger-kind-${kind}`} onClick={() => onPick(kind)}>
                            <span className="fs-trg-kind__icon" aria-hidden="true"><Icon name={TRIGGER_KIND_ICON[kind]} size={16} /></span>
                            <span className="fs-trg-kind__name">{t(`triggers.kind.${kind}.label`)}</span>
                            <span className="fs-trg-kind__help">{t(`triggers.kind.${kind}.help`)}</span>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}
