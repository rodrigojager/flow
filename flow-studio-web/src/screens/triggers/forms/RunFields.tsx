import { useId } from 'react';
import { Chips, Field } from '../../../design';
import { t } from '../../../i18n';
import { RUN_STATUSES, type RunForm } from '../model';

export interface RunFieldsProps {
    value: RunForm;
    onChange(patch: Partial<RunForm>): void;
    /** The other flows of the workspace (a flow cannot trigger itself). */
    flows: Array<{ id: string; name: string }>;
}

/** Starts this flow when another flow's run ends with one of the chosen statuses. */
export function RunFields({ value, onChange, flows }: RunFieldsProps) {
    const flowsId = useId();
    return (
        <>
            <Field label={t('triggers.run.graph')} help={t('triggers.run.graphHelp')}>
                <input className="fs-input mono" data-testid="run-graph" list={flowsId} value={value.graph} onChange={event => onChange({ graph: event.target.value })} />
            </Field>
            <datalist id={flowsId}>{flows.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}</datalist>
            <div className="fs-trg-row" data-testid="run-statuses">
                <span className="fs-field__label">{t('triggers.run.statuses')}</span>
                <Chips label={t('triggers.run.statuses')} options={RUN_STATUSES.map(item => ({ value: item, label: t(`triggers.run.status.${item}`) }))} selected={value.statuses} onChange={statuses => onChange({ statuses })} />
                <span className="fs-trg-hint">{value.statuses.length ? null : t('triggers.run.statusesDefault')}</span>
            </div>
        </>
    );
}
