export type AuthMode = 'mock' | 'api';

export interface AuthModeEnv {
  /** Vite mode: development (default for `vite dev`), demo, production. */
  mode: string;
  VITE_AUTH_MODE?: string;
  VITE_ALLOW_MOCK_AUTH?: string;
}

/**
 * Decides which AuthService a build uses. Imported by vite.config.ts so a production build
 * that would silently ship mock accounts fails at build time.
 */
export function resolveAuthMode(env: AuthModeEnv): AuthMode {
  const requested = env.VITE_AUTH_MODE?.trim() || (env.mode === 'production' ? 'api' : 'mock');
  if (requested !== 'mock' && requested !== 'api') {
    throw new Error(`VITE_AUTH_MODE must be "mock" or "api", got "${requested}"`);
  }
  if (env.mode === 'production' && requested === 'mock' && env.VITE_ALLOW_MOCK_AUTH !== 'true') {
    throw new Error('Mock auth is not allowed in a production build');
  }
  return requested;
}
