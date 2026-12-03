import { describe, expect, it } from 'vitest';
import { resolveAuthMode } from '../src/auth/auth-mode';

describe('resolveAuthMode', () => {
  it('fails a production build that asks for mock auth', () => {
    expect(() => resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: 'mock' })).toThrow(
      'Mock auth is not allowed in a production build',
    );
  });

  it('allows mock in production only with the explicit demo flag', () => {
    expect(resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: 'mock', VITE_ALLOW_MOCK_AUTH: 'true' })).toBe('mock');
    expect(() => resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: 'mock', VITE_ALLOW_MOCK_AUTH: 'yes' })).toThrow();
  });

  it('defaults to mock in demo and development', () => {
    expect(resolveAuthMode({ mode: 'demo' })).toBe('mock');
    expect(resolveAuthMode({ mode: 'development' })).toBe('mock');
  });

  it('defaults to api in production', () => {
    expect(resolveAuthMode({ mode: 'production' })).toBe('api');
  });

  it('lets other modes pick api explicitly and rejects unknown values', () => {
    expect(resolveAuthMode({ mode: 'demo', VITE_AUTH_MODE: 'api' })).toBe('api');
    expect(() => resolveAuthMode({ mode: 'demo', VITE_AUTH_MODE: 'magic' })).toThrow(/VITE_AUTH_MODE/);
  });
});

describe('resolveAuthMode in a production build', () => {
  it('uses the real API when nothing is configured and never falls back to mock', () => {
    expect(resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: '' })).toBe('api');
    expect(resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: '  ' })).toBe('api');
    expect(() => resolveAuthMode({ mode: 'production', VITE_AUTH_MODE: 'mock', VITE_ALLOW_MOCK_AUTH: '' })).toThrow(
      'Mock auth is not allowed',
    );
  });
});
