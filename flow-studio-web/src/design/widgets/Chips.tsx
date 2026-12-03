import type { ReactNode } from 'react';

export interface ChipOption<T extends string> {
    value: T;
    label: ReactNode;
}

export interface ChipsProps<T extends string> {
    options: Array<ChipOption<T>>;
    selected: readonly T[];
    onChange(selected: T[]): void;
    /** Accessible name of the group. */
    label: string;
    /** Allow only one selected chip at a time. */
    single?: boolean;
}

/** A row of toggle chips (filters, days of the week, channels). */
export function Chips<T extends string>({ options, selected, onChange, label, single }: ChipsProps<T>) {
    const toggle = (value: T) => {
        const on = selected.includes(value);
        if (single) onChange(on ? [] : [value]);
        else onChange(on ? selected.filter(item => item !== value) : [...selected, value]);
    };
    return (
        <div className="fs-chips" role="group" aria-label={label}>
            {options.map(option => (
                <button key={option.value} type="button" className="fs-chip" aria-pressed={selected.includes(option.value)} onClick={() => toggle(option.value)}>
                    {option.label}
                </button>
            ))}
        </div>
    );
}
