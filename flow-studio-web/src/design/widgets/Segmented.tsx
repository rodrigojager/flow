import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
    value: T;
    label: ReactNode;
}

export interface SegmentedProps<T extends string> {
    value: T;
    options: Array<SegmentedOption<T>>;
    onChange(value: T): void;
    /** Accessible name of the group. */
    label: string;
    testId?: string;
}

/** A single-choice segmented control (radio group with roving focus and arrow-key navigation). */
export function Segmented<T extends string>({ value, options, onChange, label, testId }: SegmentedProps<T>) {
    const group = useRef<HTMLDivElement>(null);
    const move = (event: KeyboardEvent, index: number) => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = options[(index + step + options.length) % options.length];
        onChange(next.value);
        group.current?.querySelectorAll<HTMLButtonElement>('button')[options.indexOf(next)]?.focus();
    };
    return (
        <div ref={group} className="fs-seg" role="radiogroup" aria-label={label} data-testid={testId}>
            {options.map((option, index) => (
                <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={option.value === value}
                    tabIndex={option.value === value ? 0 : -1}
                    onClick={() => onChange(option.value)}
                    onKeyDown={event => move(event, index)}
                    data-value={option.value}
                >
                    {option.label}
                </button>
            ))}
        </div>
    );
}
