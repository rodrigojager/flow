import { Field, Toggle } from '../../../design';
import { t } from '../../../i18n';
import type { FolderForm } from '../model';

export interface FolderFieldsProps {
    value: FolderForm;
    onChange(patch: Partial<FolderForm>): void;
}

/** A folder to watch: its path, the file pattern, and what happens to existing and processed files. */
export function FolderFields({ value, onChange }: FolderFieldsProps) {
    return (
        <>
            <div className="fs-trg-grid">
                <Field label={t('triggers.folder.path')} help={t('triggers.folder.pathHelp')}>
                    <input className="fs-input mono" data-testid="folder-path" value={value.path} onChange={event => onChange({ path: event.target.value })} />
                </Field>
                <Field label={t('triggers.folder.pattern')} help={t('triggers.folder.patternHelp')}>
                    <input className="fs-input mono" data-testid="folder-pattern" value={value.pattern} placeholder="*" onChange={event => onChange({ pattern: event.target.value })} />
                </Field>
            </div>
            <div className="fs-trg-flags">
                <span data-testid="folder-recursive"><Toggle checked={value.recursive} onChange={recursive => onChange({ recursive })}>{t('triggers.folder.recursive')}</Toggle></span>
                <span data-testid="folder-include-existing"><Toggle checked={value.includeExisting} onChange={includeExisting => onChange({ includeExisting })}>{t('triggers.folder.includeExisting')}</Toggle></span>
                <span data-testid="folder-move-when-done"><Toggle checked={value.moveWhenDone} onChange={moveWhenDone => onChange({ moveWhenDone })}>{t('triggers.folder.moveWhenDone')}</Toggle></span>
            </div>
            <p className="fs-trg-hint">{t('triggers.folder.help')}</p>
        </>
    );
}
