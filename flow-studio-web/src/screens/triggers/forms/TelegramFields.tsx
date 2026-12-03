import { Field } from '../../../design';
import { t } from '../../../i18n';
import type { TelegramForm } from '../model';

export interface TelegramFieldsProps {
    value: TelegramForm;
    onChange(patch: Partial<TelegramForm>): void;
    /** The flow's id, the command when none is set. */
    graphId?: string;
}

/** The command that starts the flow from the configured Telegram chat: `/run <command> [text]`. */
export function TelegramFields({ value, onChange, graphId }: TelegramFieldsProps) {
    return (
        <Field label={t('triggers.telegram.command')} help={t('triggers.telegram.commandHelp', { command: value.command.trim() || graphId || '…' })}>
            <input className="fs-input mono" data-testid="telegram-command" value={value.command} placeholder={graphId} onChange={event => onChange({ command: event.target.value })} />
        </Field>
    );
}
