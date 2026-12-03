import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';

export interface FieldProps {
    label: ReactNode;
    help?: ReactNode;
    error?: ReactNode;
    /** One form control; it receives the generated `id`, `aria-describedby` and `aria-invalid`. */
    children: ReactElement<Record<string, unknown>>;
}

/** Label, control, help and error, wired together for assistive technology. */
export function Field({ label, help, error, children }: FieldProps) {
    const id = useId();
    const helpId = help ? `${id}-help` : undefined;
    const errorId = error ? `${id}-error` : undefined;
    const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
    const control = isValidElement(children)
        ? cloneElement(children, { id, 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true } : {}) })
        : children;
    return (
        <div className="fs-field">
            <label className="fs-field__label" htmlFor={id}>{label}</label>
            {control}
            {help ? <div id={helpId} className="fs-field__help">{help}</div> : null}
            {error ? <div id={errorId} className="fs-field__error" role="alert">{error}</div> : null}
        </div>
    );
}
