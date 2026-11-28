import type { ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { useAuth } from './auth-context';

/**
 * Accepts only same-origin paths inside /app. Anything else (absolute URLs, protocol-relative
 * URLs, backslash tricks) falls back to /app so `next` can never be an open redirect.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !/^\/app(?:[/?#]|$)/.test(next) || next.includes('\\') || next.startsWith('//')) return '/app';
  return next;
}

function Loading() {
  return (
    <div role="status" aria-live="polite" className="visually-hidden">
      Loading
    </div>
  );
}

/** Wrap protected routes. Logged-out visitors go to /login?next=<path+search>. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <Loading />;
  if (!user) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <>{children}</>;
}

/** Wrap /login and /signup. Logged-in users are sent on to `next` (if safe) or /app. */
export function RedirectIfAuthenticated({ children }: { children: ReactNode }) {
  const { user, status } = useAuth();
  const [params] = useSearchParams();
  if (status === 'loading') return <Loading />;
  if (user) return <Navigate to={safeNextPath(params.get('next'))} replace />;
  return <>{children}</>;
}
