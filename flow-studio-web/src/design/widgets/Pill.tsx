import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons';

export type PillTone = 'neutral' | 'green' | 'amber' | 'rose' | 'blue' | 'violet';

export interface PillProps {
    tone?: PillTone;
    icon?: IconName;
    children: ReactNode;
}

/** A small status chip (run status, input kind, trigger). */
export function Pill({ tone = 'neutral', icon, children }: PillProps) {
    return (
        <span className={tone === 'neutral' ? 'fs-pill' : `fs-pill fs-pill--${tone}`}>
            {icon ? <Icon name={icon} size={12} /> : null}
            {children}
        </span>
    );
}
