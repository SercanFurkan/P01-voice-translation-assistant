import { useState, type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { Logo } from '../components/Logo';
import { TextField } from '../components/TextField';
import './auth.css';

export interface AuthLayoutProps {
  title: string;
  intro?: string;
  children: ReactNode;
  footer?: ReactNode;
}

/** Centered glass card on the ember background, shared by sign up, log in and not found. */
export function AuthLayout({ title, intro, children, footer }: AuthLayoutProps) {
  const { mode } = useAuth();
  return (
    <main className="auth-page">
      <GlassPanel strength="strong" as="section" className="auth-card">
        <Link to="/" className="auth-card__logo" aria-label="Minuvo home">
          <Logo size={30} />
        </Link>
        <h1 className="auth-card__title">{title}</h1>
        {intro ? <p className="auth-card__intro">{intro}</p> : null}
        {mode === 'mock' ? (
          <p className="auth-card__badge">
            <Icon name="info" size={16} />
            <span>Demo accounts</span>
            <span className="auth-card__badge-note">Saved only in this browser</span>
          </p>
        ) : null}
        {children}
        {footer ? <p className="auth-card__footer">{footer}</p> : null}
      </GlassPanel>
    </main>
  );
}

export interface PasswordFieldProps {
  value: string;
  onChange(value: string): void;
  autoComplete: 'new-password' | 'current-password';
  error?: string;
  hint?: string;
  ref?: Ref<HTMLInputElement>;
}

export function PasswordField({ value, onChange, autoComplete, error, hint, ref }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <TextField
      ref={ref}
      label="Password"
      name="password"
      type={visible ? 'text' : 'password'}
      autoComplete={autoComplete}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      error={error}
      hint={hint}
      trailing={
        <button
          type="button"
          className="auth-toggle"
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
        >
          <Icon name={visible ? 'eye-off' : 'eye'} size={18} />
        </button>
      }
    />
  );
}

