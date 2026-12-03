import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from '../icons';

export type ButtonVariant = 'default' | 'primary' | 'ai' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    icon?: IconName;
    /** Renders a square icon-only button; `aria-label` is then required for an accessible name. */
    iconOnly?: boolean;
    children?: ReactNode;
}

export function Button({ variant = 'default', size = 'md', icon, iconOnly, className, children, type = 'button', ...rest }: ButtonProps) {
    const classes = [
        'fs-btn',
        variant !== 'default' && `fs-btn--${variant}`,
        size !== 'md' && `fs-btn--${size}`,
        iconOnly && 'fs-btn--icon',
        className
    ].filter(Boolean).join(' ');
    return (
        <button type={type} className={classes} {...rest}>
            {icon ? <Icon name={icon} /> : null}
            {iconOnly ? null : children}
        </button>
    );
}
