import { useRef, type ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import { Button } from '../../design';
import { t } from '../../i18n';

export interface ModalProps {
    open: boolean;
    onOpenChange(open: boolean): void;
    title: string;
    description?: string;
    testId: string;
    wide?: boolean;
    children: ReactNode;
    footer?: ReactNode;
}

/** A modal dialog with a focus trap, Esc to close and focus restored to the opener (Radix Dialog). */
export function Modal({ open, onOpenChange, title, description, testId, wide, children, footer }: ModalProps) {
    // Opened without a Radix trigger, so the opener is remembered here and focused again on close.
    const opener = useRef<HTMLElement | null>(null);
    return (
        <Dialog.Root open={open} onOpenChange={onOpenChange}>
            <Dialog.Portal>
                <Dialog.Overlay className="fs-modal__overlay" />
                <Dialog.Content
                    className={wide ? 'fs-modal fs-modal--wide' : 'fs-modal'}
                    data-testid={testId}
                    aria-describedby={undefined}
                    onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
                    onCloseAutoFocus={event => {
                        event.preventDefault();
                        opener.current?.focus();
                    }}
                >
                    <header className="fs-modal__head">
                        <Dialog.Title className="fs-modal__title">{title}</Dialog.Title>
                        <Dialog.Close asChild>
                            <Button size="sm" variant="ghost" icon="x" iconOnly aria-label={t('editor.close')} />
                        </Dialog.Close>
                    </header>
                    {description ? <Dialog.Description className="fs-modal__desc">{description}</Dialog.Description> : null}
                    <div className="fs-modal__body">{children}</div>
                    {footer ? <footer className="fs-modal__foot">{footer}</footer> : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
