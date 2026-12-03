import { Button } from './Button';

export interface MappingRow {
    key: string;
    value: string;
}

export interface MappingTableProps {
    rows: MappingRow[];
    onChange(rows: MappingRow[]): void;
    keyLabel: string;
    valueLabel: string;
    addLabel: string;
    removeLabel: string;
    /** Accessible name of the table. */
    label: string;
}

/** An editable key to value table (outputs to state, input and output maps, headers). */
export function MappingTable({ rows, onChange, keyLabel, valueLabel, addLabel, removeLabel, label }: MappingTableProps) {
    const update = (index: number, patch: Partial<MappingRow>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
    return (
        <div>
            <table className="fs-mapping" aria-label={label}>
                <thead>
                    <tr>
                        <th scope="col">{keyLabel}</th>
                        <th scope="col">{valueLabel}</th>
                        <th scope="col"><span className="sr-only">{removeLabel}</span></th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, index) => (
                        <tr key={index}>
                            <td><input className="fs-input mono" aria-label={keyLabel} value={row.key} onChange={event => update(index, { key: event.target.value })} /></td>
                            <td><input className="fs-input mono" aria-label={valueLabel} value={row.value} onChange={event => update(index, { value: event.target.value })} /></td>
                            <td><Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={removeLabel} onClick={() => onChange(rows.filter((_, at) => at !== index))} /></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...rows, { key: '', value: '' }])}>{addLabel}</Button>
        </div>
    );
}
