import { Field } from '../../../design';
import { t } from '../../../i18n';
import type { GitForm } from '../model';

export interface GitFieldsProps {
    value: GitForm;
    onChange(patch: Partial<GitForm>): void;
}

/** A local repository and a branch; a new head of the branch starts the flow. */
export function GitFields({ value, onChange }: GitFieldsProps) {
    return (
        <div className="fs-trg-grid">
            <Field label={t('triggers.git.repository')} help={t('triggers.git.repositoryHelp')}>
                <input className="fs-input mono" data-testid="git-repository" value={value.repository} onChange={event => onChange({ repository: event.target.value })} />
            </Field>
            <Field label={t('triggers.git.branch')}>
                <input className="fs-input mono" data-testid="git-branch" value={value.branch} placeholder="main" onChange={event => onChange({ branch: event.target.value })} />
            </Field>
        </div>
    );
}
