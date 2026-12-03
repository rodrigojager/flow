export interface CodeBoxProps {
    code: string;
    /** Accessible name of the region. */
    label: string;
    wrap?: boolean;
}

/** Read-only monospaced text (JSON, CLI equivalents, generated cron, logs). */
export function CodeBox({ code, label, wrap }: CodeBoxProps) {
    return (
        <pre className={wrap ? 'fs-codebox fs-codebox--wrap' : 'fs-codebox'} role="region" aria-label={label} tabIndex={0}>
            <code>{code}</code>
        </pre>
    );
}
