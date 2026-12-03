import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { onUnauthorized } from '../net/http';
import type { AuthMode } from './auth-mode';
import type { AuthService, LoginInput, SignupInput, User } from './auth-service';
import { MockAuthService } from './mock-auth';

export interface AuthContextValue {
  user: User | null;
  status: 'loading' | 'ready';
  signup(input: SignupInput): Promise<User>;
  login(input: LoginInput): Promise<User>;
  logout(): Promise<void>;
  mode: AuthMode;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  service: AuthService;
  /** Defaults to "mock" for MockAuthService, otherwise "api". */
  mode?: AuthMode;
  children: ReactNode;
}

export function AuthProvider({ service, mode, children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const serviceRef = useRef(service);
  serviceRef.current = service;

  useEffect(() => {
    let active = true;
    service
      .me()
      .then((u) => active && setUser(u))
      .catch(() => active && setUser(null))
      .finally(() => active && setStatus('ready'));
    return () => {
      active = false;
    };
  }, [service]);

  // Any 401 from the API means the login is gone: dropping the user makes RequireAuth send
  // them to /login?next=<current route>, and login brings them back.
  useEffect(() => onUnauthorized(() => setUser(null)), []);

  const signup = useCallback(async (input: SignupInput) => {
    const u = await serviceRef.current.signup(input);
    setUser(u);
    return u;
  }, []);

  const login = useCallback(async (input: LoginInput) => {
    const u = await serviceRef.current.login(input);
    setUser(u);
    return u;
  }, []);

  const logout = useCallback(async () => {
    try {
      await serviceRef.current.logout();
    } finally {
      setUser(null);
    }
  }, []);

  const resolvedMode = mode ?? (service instanceof MockAuthService ? 'mock' : 'api');
  const value = useMemo<AuthContextValue>(
    () => ({ user, status, signup, login, logout, mode: resolvedMode }),
    [user, status, signup, login, logout, resolvedMode],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
