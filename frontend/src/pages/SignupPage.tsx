import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { AuthError, MIN_PASSWORD_LENGTH, type AuthField } from '../auth/auth-service';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { AuthLayout, PasswordField } from './auth-layout';

type FieldErrors = Partial<Record<AuthField, string>>;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELD_ORDER: AuthField[] = ['name', 'email', 'password'];

export default function SignupPage() {
  const { signup } = useAuth();
  const [params] = useSearchParams();
  const next = params.get('next');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<{ code: string; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs = {
    name: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };

  const focusFirst = (errs: FieldErrors) => {
    const first = FIELD_ORDER.find((f) => errs[f]);
    if (first) refs[first].current?.focus();
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const errs: FieldErrors = {};
    if (!name.trim()) errs.name = 'Enter your name';
    if (!EMAIL_RE.test(email.trim())) errs.email = email.trim() ? 'Enter a valid email address' : 'Enter your email';
    if (password.length < MIN_PASSWORD_LENGTH) {
      errs.password = password ? `Use at least ${MIN_PASSWORD_LENGTH} characters` : 'Create a password';
    }
    setErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length > 0) {
      focusFirst(errs);
      return;
    }
    setSubmitting(true);
    try {
      await signup({ name, email, password });
      // RedirectIfAuthenticated moves the user on (to a safe `next` or /app).
    } catch (err) {
      if (err instanceof AuthError) {
        if (err.code === 'INVALID_INPUT' && err.field) {
          const fieldErrs = { [err.field]: err.message };
          setErrors(fieldErrs);
          focusFirst(fieldErrs);
        } else {
          setFormError({ code: err.code, message: err.message });
          if (err.code === 'EMAIL_TAKEN') refs.email.current?.focus();
        }
      } else {
        setFormError({ code: 'NETWORK', message: 'Something went wrong. Try again.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const loginHref = next ? `/login?next=${encodeURIComponent(next)}` : '/login';

  return (
    <AuthLayout
      title="Create your account"
      intro="Translate your meetings as they happen."
      footer={
        <>
          Already have an account? <Link to={loginHref}>Log in</Link>
        </>
      }
    >
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <TextField
          ref={refs.name}
          label="Name"
          name="name"
          type="text"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
        />
        <TextField
          ref={refs.email}
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
        />
        <PasswordField
          ref={refs.password}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          error={errors.password}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters`}
        />
        {formError ? (
          <p className="auth-form__error" role="alert">
            <Icon name="circle-alert" size={18} />
            <span>
              <span>{formError.message}</span>
              {formError.code === 'EMAIL_TAKEN' ? (
                <>
                  {'. '}
                  <Link to={loginHref}>Log in</Link>
                </>
              ) : null}
            </span>
          </p>
        ) : null}
        <Button type="submit" variant="primary" size="lg" loading={submitting}>
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
