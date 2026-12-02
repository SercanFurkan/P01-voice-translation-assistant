import type { ReactNode } from 'react';
import './components.css';
import { Icon } from './Icon';

export interface ToastProps {
  tone?: 'info' | 'success' | 'error';
  /** Shows a dismiss button when provided. */
  onDismiss?: () => void;
  children: ReactNode;
}

/** A short message. Errors interrupt screen readers (`alert`), everything else waits (`status`). */
export function Toast({ tone = 'info', onDismiss, children }: ToastProps) {
  return (
    <div className="mn-toast" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={tone === 'error' ? 'circle-alert' : tone === 'success' ? 'circle-check' : 'info'} />
      <div className="mn-toast__message">{children}</div>
      {onDismiss ? (
        <button type="button" className="mn-toast__dismiss" onClick={onDismiss} aria-label="Dismiss">
          <Icon name="x" size={16} />
        </button>
      ) : null}
    </div>
  );
}
