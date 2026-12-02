import type { ButtonHTMLAttributes, MouseEvent } from 'react';
import './components.css';
import { Icon } from './Icon';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: 'primary' | 'secondary' | 'ghost';
  size?: 'md' | 'lg';
  /** Shows a spinner, keeps the label, announces `aria-busy` and ignores clicks. */
  loading?: boolean;
}

export function Button({
  variant,
  size = 'md',
  loading = false,
  type = 'button',
  className,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      // Stay focusable (aria-disabled instead of disabled) but never submit twice.
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  return (
    <button
      {...rest}
      type={type}
      className={['mn-button', className].filter(Boolean).join(' ')}
      data-variant={variant}
      data-size={size}
      aria-busy={loading ? true : undefined}
      aria-disabled={loading ? true : undefined}
      onClick={handleClick}
    >
      {loading ? <Icon name="loader-circle" size={18} className="mn-spinner" /> : null}
      {children}
    </button>
  );
}
