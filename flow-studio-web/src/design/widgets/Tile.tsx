import type { ReactNode } from 'react';

export interface TileProps {
    label: ReactNode;
    value?: ReactNode;
    hint?: ReactNode;
    children?: ReactNode;
}

/** A card with a small uppercase label, an optional big value and free content. */
export function Tile({ label, value, hint, children }: TileProps) {
    return (
        <section className="fs-tile">
            <div className="fs-tile__label">{label}</div>
            {value !== undefined ? <div className="fs-tile__value">{value}</div> : null}
            {hint ? <div className="fs-tile__hint">{hint}</div> : null}
            {children}
        </section>
    );
}
