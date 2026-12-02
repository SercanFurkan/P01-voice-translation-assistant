import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { AuthError } from '../auth/auth-service';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { AuthLayout, PasswordField } from './auth-layout';

type FieldErrors = { email?: string; password?: string };

export default function LoginPage() {
  const { login } = useAuth();
  const [params] = useSearchParams();
  const next = params.get('next');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const errs: FieldErrors = {};
    if (!email.trim()) errs.email = 'Enter your email';
    if (!password) errs.password = 'Enter your password';
    setErrors(errs);
    setFormError(null);
    if (errs.email || errs.password) {
      (errs.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      await login({ email, password });
      // RedirectIfAuthenticated moves the user on (to a safe `next` or /app).
    } catch (err) {
      setFormError(err instanceof AuthError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const signupHref = next ? `/signup?next=${encodeURIComponent(next)}` : '/signup';

  return (
    <AuthLayout
      title="Log in"
      intro="Welcome back."
      footer={
        <>
          New to Minuvo? <Link to={signupHref}>Sign up</Link>
        </>
      }
    >
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <TextField
          ref={emailRef}
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
        />
        <PasswordField
          ref={passwordRef}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          error={errors.password}
        />
        {formError ? (
          <p className="auth-form__error" role="alert">
            <Icon name="circle-alert" size={18} />
            <span>{formError}</span>
          </p>
        ) : null}
        <Button type="submit" variant="primary" size="lg" loading={submitting}>
          Log in
        </Button>
      </form>
    </AuthLayout>
  );
}
