import type { ReactNode } from 'react';

export interface ToggleProps {
    checked: boolean;
    onChange(checked: boolean): void;
    children: ReactNode;
    disabled?: boolean;
}

/** An on/off switch with its visible label. */
export function Toggle({ checked, onChange, children, disabled }: ToggleProps) {
    return (
        <button type="button" role="switch" aria-checked={checked} className="fs-toggle" disabled={disabled} onClick={() => onChange(!checked)}>
            <span className="fs-toggle__track" aria-hidden="true" />
            <span>{children}</span>
        </button>
    );
}
