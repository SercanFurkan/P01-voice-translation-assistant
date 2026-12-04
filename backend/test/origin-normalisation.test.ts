import { afterEach, describe, expect, it } from 'vitest';
import type { RunningApp } from '../src/app';
import { normalizeOrigin, parseConfig } from '../src/config';
import { startTestApp } from './helpers/app';
import { TestClient } from './helpers/ws-client';

const EXT = `chrome-extension://${'a'.repeat(32)}`;
const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

describe('ALLOWED_ORIGINS normalisation', () => {
  it('lower-cases hosts, drops default ports, keeps others and extension origins as given', () => {
    const c = parseConfig({ ALLOWED_ORIGINS: `https://App.Example.com:443, http://Plain.example:80, https://x.example:8443/, ${EXT}, https://app.example.com` }, { projectRoot: '/p' });
    expect(c.allowedOrigins).toEqual(['https://app.example.com', 'http://plain.example', 'https://x.example:8443', EXT]);
    expect(normalizeOrigin('not a url')).toBe('not a url');
  });

  it('a configured :80 / upper-case origin accepts the browser\'s canonical Origin on WS upgrade and POST', async () => {
    const app = await startTestApp({ MOCK_MODE: 'true', ALLOWED_ORIGINS: 'http://My.App:80' });
    apps.push(app);
    clients.push(await TestClient.connect(app.url, { headers: { Origin: 'http://my.app' } }));
    // The origin check runs first: an allowed origin gets past it (401 without a login), a foreign one is 403.
    const url = `${app.url}/api/sessions/x/share`;
    const ok = await fetch(url, { method: 'POST', headers: { Origin: 'http://my.app' } });
    expect(ok.status).toBe(401);
    const bad = await fetch(url, { method: 'POST', headers: { Origin: 'http://other.app' } });
    expect(bad.status).toBe(403);
  });
});
