import { randomBytes } from 'node:crypto';
import type { SpeechServices } from '@p01/shared';
import type { CreateAppOptions, RunningApp } from '../../src/app';
import { createLogger } from '../../src/log';
import { startTestApp } from './app';
import { post } from './auth';
import { startFakeProviders, type FakeProviders } from './fake-providers';

export const TEST_KEY = randomBytes(32).toString('base64');

export const INTEGRATION_ENV = {
  TOKEN_ENCRYPTION_KEY: TEST_KEY,
  OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787',
  NOTION_CLIENT_ID: 'notion-client-id',
  NOTION_CLIENT_SECRET: 'notion-client-secret-xyz',
  GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret-xyz',
};

export interface IntegrationHarness {
  app: RunningApp;
  fakes: FakeProviders;
  logLines: string[];
  /** Mutable clock of the integrations. */
  clock: { now: number };
  /** Every wait the export retries asked for (the fake sleep does not wait). */
  sleeps: number[];
}

export async function bootIntegrations(
  env: Record<string, string> = {},
  services?: SpeechServices,
  extra: Partial<Pick<CreateAppOptions, 'egress' | 'emailSender' | 'pdfRenderer'>> = {},
): Promise<IntegrationHarness> {
  const fakes = await startFakeProviders();
  const logLines: string[] = [];
  const clock = { now: Date.now() };
  const sleeps: number[] = [];
  const app = await startTestApp({ ...INTEGRATION_ENV, ...env }, services, {
    logger: createLogger({ level: 'debug', sink: (l) => logLines.push(l) }),
    integrationEndpoints: fakes.endpoints,
    integrationsNow: () => clock.now,
    integrationsSleep: async (ms) => void sleeps.push(ms),
    notionGapMs: 0,
    egress: { allowInsecureLoopback: true },
    ...extra,
  });
  return { app, fakes, logLines, clock, sleeps };
}

export async function stopIntegrations(h: IntegrationHarness): Promise<void> {
  await h.app.close();
  await h.fakes.close();
}

export const get = (url: string, cookie?: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { redirect: 'manual', headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });

export async function login(base: string, email: string, password = 'password-123'): Promise<string> {
  const res = await post(`${base}/api/auth/login`, { email, password });
  return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
}

/** Full connect round trip: returns the state taken from the authorize redirect. */
export async function startConnect(base: string, provider: string, cookie: string): Promise<{ location: URL; state: string }> {
  const res = await get(`${base}/api/integrations/${provider}/connect`, cookie);
  if (res.status !== 302) throw new Error(`connect answered ${res.status}`);
  const location = new URL(res.headers.get('location')!);
  return { location, state: location.searchParams.get('state')! };
}

export async function connect(base: string, provider: string, cookie: string, code = 'auth-code-1'): Promise<void> {
  const { state } = await startConnect(base, provider, cookie);
  const res = await get(`${base}/api/integrations/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}`, cookie);
  if (res.status !== 302 || !res.headers.get('location')!.includes('result=connected')) throw new Error(`callback answered ${res.status}`);
}
