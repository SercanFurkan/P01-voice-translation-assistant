import { describe, expect, it } from 'vitest';
import { TOKEN_REFRESH_MARGIN_MS, TokenProvider } from '../src/background/token';

class MemStorage implements chrome.storage.StorageArea {
  data: Record<string, unknown> = {};
  async get(keys: string | string[]) {
    const out: Record<string, unknown> = {};
    for (const k of Array.isArray(keys) ? keys : [keys]) if (k in this.data) out[k] = this.data[k];
    return out;
  }
  async set(items: Record<string, unknown>) {
    Object.assign(this.data, items);
  }
  async remove(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
}

const NOW = Date.UTC(2026, 11, 2, 12);
const iso = (ms: number) => new Date(ms).toISOString();

function setup(responder: (url: string, init?: RequestInit) => { status: number; body?: unknown }) {
  const storage = new MemStorage();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const timers: Array<() => void> = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const r = responder(url, init);
    return { status: r.status, json: async () => r.body } as Response;
  }) as unknown as typeof fetch;
  const tp = new TokenProvider({ backendUrl: 'http://127.0.0.1:8787', storage, fetch: fetchFn, now: () => NOW, setTimeout: (fn) => timers.push(fn) });
  return { tp, storage, calls, timers };
}

describe('TokenProvider', () => {
  it('gets a token with the web session cookie and stores it in session storage', async () => {
    const { tp, storage, calls } = setup(() => ({ status: 201, body: { token: 'T1', expiresAt: iso(NOW + 12 * 3600_000) } }));
    expect(await tp.getToken()).toBe('T1');
    expect(calls[0]).toMatchObject({ url: 'http://127.0.0.1:8787/api/extension/token', init: { method: 'POST', credentials: 'include' } });
    expect(storage.data.extToken).toEqual({ token: 'T1', expiresAt: iso(NOW + 12 * 3600_000) });
    expect(await tp.getToken()).toBe('T1');
    expect(calls).toHaveLength(1); // cached
  });

  it('refreshes a token that is about to expire', async () => {
    const { tp, storage, calls } = setup(() => ({ status: 201, body: { token: 'T2', expiresAt: iso(NOW + 12 * 3600_000) } }));
    storage.data.extToken = { token: 'T1', expiresAt: iso(NOW + TOKEN_REFRESH_MARGIN_MS - 1) };
    expect(await tp.getToken()).toBe('T2');
    expect(calls).toHaveLength(1);
  });

  it('returns null when not logged in and no token is stored', async () => {
    const { tp } = setup(() => ({ status: 401 }));
    expect(await tp.getToken()).toBeNull();
  });

  it('pairing: shows the code and link, polls with the bearer poll token, stores the approved token', async () => {
    let polls = 0;
    const { tp, storage, calls, timers } = setup((url) => {
      if (url.endsWith('/api/extension/pair')) return { status: 201, body: { pairingId: 'p1', code: 'ABC234', pollToken: 'PT', expiresAt: iso(NOW + 300_000) } };
      polls++;
      return polls < 2
        ? { status: 200, body: { status: 'pending', expiresAt: iso(NOW + 300_000) } }
        : { status: 200, body: { status: 'approved', token: 'T9', expiresAt: iso(NOW + 12 * 3600_000) } };
    });
    const view = await tp.startPairing();
    expect(view).toEqual({ code: 'ABC234', link: 'http://127.0.0.1:8787/app/pair?id=p1', expiresAt: iso(NOW + 300_000) });
    await timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    await timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => c.url.endsWith('/pair/p1')).every((c) => (c.init?.headers as Record<string, string>).Authorization === 'Bearer PT')).toBe(true);
    expect(calls.some((c) => c.url.includes('PT'))).toBe(false);
    expect(storage.data.extToken).toEqual({ token: 'T9', expiresAt: iso(NOW + 12 * 3600_000) });
    expect(tp.currentPairing()).toBeNull();
  });

  it('logout revokes the token with a bearer header and forgets it', async () => {
    const { tp, storage, calls } = setup(() => ({ status: 204 }));
    storage.data.extToken = { token: 'T1', expiresAt: iso(NOW + 3600_000) };
    await tp.logout();
    expect(storage.data.extToken).toBeUndefined();
    expect(calls[0]).toMatchObject({ url: 'http://127.0.0.1:8787/api/extension/token', init: { method: 'DELETE', headers: { Authorization: 'Bearer T1' } } });
  });
});
