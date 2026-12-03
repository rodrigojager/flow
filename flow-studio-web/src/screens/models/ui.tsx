/**
 * Small building blocks shared by the Models, Vault and Connectors screens (slice W6): modal sheets with a focus
 * trap and focus restore, a confirmation dialog, status notices and search helpers.
 */
import { useRef, type ReactNode } from 'react';
import { AlertDialog, Dialog } from 'radix-ui';
import { Button } from '../../design';
import { t } from '../../i18n';
import './models.css';

export { errorText } from '../../api/client';

/** Lower case without accents, so "codigo" finds "Código" (PAR-12 rule applied to every W6 search). */
export function foldText(value: string): string {
    return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function matchesSearch(query: string, ...values: Array<string | undefined>): boolean {
    const needle = foldText(query.trim());
    return !needle || values.some(value => value !== undefined && foldText(value).includes(needle));
}

/** Remembers the element that had focus when a dialog opened and gives it focus back when it closes. */
function useFocusReturn() {
    const opener = useRef<HTMLElement | null>(null);
    return {
        onOpenAutoFocus: () => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        },
        onCloseAutoFocus: (event: Event) => {
            if (opener.current?.isConnected) {
                event.preventDefault();
                opener.current.focus();
            }
        }
    };
}

export interface SheetProps {
    open: boolean;
    onClose(): void;
    title: string;
    description?: string;
    testId: string;
    children: ReactNode;
    footer?: ReactNode;
    /** While true, Esc and the overlay do not close the sheet (a request is in flight). */
    busy?: boolean;
}

/** A modal sheet: focus trap, Esc to close, focus back to the opener. */
export function Sheet({ open, onClose, title, description, testId, children, footer, busy }: SheetProps) {
    const focus = useFocusReturn();
    return (
        <Dialog.Root open={open} onOpenChange={next => { if (!next && !busy) onClose(); }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fs-mdl-overlay" />
                <Dialog.Content className="fs-mdl-sheet" data-testid={testId} aria-describedby={undefined} {...focus}>
                    <header className="fs-mdl-sheet__head">
                        <Dialog.Title className="fs-mdl-sheet__title">{title}</Dialog.Title>
                    </header>
                    {description ? <Dialog.Description className="fs-mdl-sheet__desc">{description}</Dialog.Description> : null}
                    <div className="fs-mdl-sheet__body">{children}</div>
                    {footer ? <footer className="fs-mdl-sheet__foot">{footer}</footer> : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

export interface ConfirmProps {
    open: boolean;
    title: string;
    body: string;
    confirmLabel: string;
    cancelLabel: string;
    testId: string;
    onConfirm(): void;
    onCancel(): void;
}

/** A destructive confirmation (disconnect, delete) with the focus on Cancel first. */
export function Confirm({ open, title, body, confirmLabel, cancelLabel, testId, onConfirm, onCancel }: ConfirmProps) {
    const focus = useFocusReturn();
    return (
        <AlertDialog.Root open={open} onOpenChange={next => { if (!next) onCancel(); }}>
            <AlertDialog.Portal>
                <AlertDialog.Overlay className="fs-mdl-overlay" />
                <AlertDialog.Content className="fs-mdl-sheet fs-mdl-sheet--small" data-testid={testId} {...focus}>
                    <header className="fs-mdl-sheet__head">
                        <AlertDialog.Title className="fs-mdl-sheet__title">{title}</AlertDialog.Title>
                    </header>
                    <AlertDialog.Description className="fs-mdl-sheet__desc">{body}</AlertDialog.Description>
                    <footer className="fs-mdl-sheet__foot">
                        <AlertDialog.Cancel asChild><Button>{cancelLabel}</Button></AlertDialog.Cancel>
                        <AlertDialog.Action asChild><Button variant="danger" onClick={onConfirm}>{confirmLabel}</Button></AlertDialog.Action>
                    </footer>
                </AlertDialog.Content>
            </AlertDialog.Portal>
        </AlertDialog.Root>
    );
}

export type NoticeTone = 'info' | 'success' | 'error';
export interface NoticeState { tone: NoticeTone; text: string }

/** A status line: errors are announced as alerts, the rest politely. */
export function Notice({ notice, testId }: { notice?: NoticeState; testId: string }) {
    if (!notice) return null;
    return (
        <p className={`fs-mdl-notice fs-mdl-notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'} data-testid={testId}>
            {notice.text}
        </p>
    );
}

export function Loading() {
    return <p className="fs-mdl-hint" role="status">{t('models.loading')}</p>;
}
