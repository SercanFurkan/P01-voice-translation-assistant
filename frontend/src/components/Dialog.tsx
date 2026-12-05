import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import './components.css';

export interface DialogProps {
  open: boolean;
  title: string;
  /** Escape (and the platform's close gesture) ask to cancel; the parent decides what that means. */
  onCancel(): void;
  /** Use `alertdialog` for confirmations that interrupt the user. */
  role?: 'dialog' | 'alertdialog';
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal built on the native `<dialog>`. The browser makes the page behind it inert; the key
 * handler below keeps Tab inside as well (also where `showModal` is missing), Escape cancels,
 * and focus returns to the element that opened it.
 */
export function Dialog({ open, ...rest }: DialogProps) {
  return open ? <OpenDialog {...rest} /> : null;
}

function OpenDialog({ title, onCancel, role = 'dialog', children }: Omit<DialogProps, 'open'>) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      dialog.showModal();
    } catch {
      dialog.setAttribute('open', '');
    }
    const target = dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? dialog).focus();
    return () => {
      // Leave the modal state first: while the native dialog is open the page is inert and focus() would be ignored.
      try {
        dialog.close();
      } catch {
        /* already closed */
      }
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // Close a native modal that is still open when React removes it (keeps the top layer clean).
  useEffect(() => {
    const dialog = ref.current;
    return () => {
      try {
        dialog?.close();
      } catch {
        /* already detached */
      }
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = ref.current;
    if (!dialog) return;
    const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    const active = document.activeElement;
    const inside = active instanceof Node && dialog.contains(active);
    if (event.shiftKey && (!inside || active === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (!inside || active === last)) {
      event.preventDefault();
      first.focus();
    }
  };

  const onNativeCancel = (event: SyntheticEvent) => {
    event.preventDefault();
    onCancel();
  };

  return (
    <dialog
      ref={ref}
      className="mn-dialog"
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onCancel={onNativeCancel}
    >
      <h2 id={titleId} className="mn-dialog__title">
        {title}
      </h2>
      <div className="mn-dialog__body">{children}</div>
    </dialog>
  );
}
