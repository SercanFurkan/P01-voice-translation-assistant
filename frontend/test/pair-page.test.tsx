import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockAuthService } from '../src/auth/mock-auth';
import { createPairingApi, normalizeCodeInput, type ClaimResult, type PairingApi } from '../src/net/pairing';
import { createAppRouter } from '../src/router';
import { fakeServices } from './meeting-harness';
import { memoryStorage } from './memory-storage';

const CODE = 'K7M2QX';

function fakePairing(...results: ClaimResult[]) {
  const claim = vi.fn<PairingApi['claim']>(async () => results.shift() ?? { ok: true });
  return { api: { claim } as PairingApi, claim };
}

async function renderPair(api: PairingApi, path = '/app/pair?id=pair-1') {
  const auth = new MockAuthService({ storage: memoryStorage() });
  await auth.signup({ name: 'Ana Kaya', email: 'ana@example.com', password: 'correct horse' });
  const router = createAppRouter({ services: fakeServices(), auth, pairing: api, initialEntries: [path] });
  render(<RouterProvider router={router} />);
  const input = (await screen.findByLabelText('Pairing code').catch(() => null)) as HTMLInputElement | null;
  return { router, input };
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe('PairPage input', () => {
  it('is a labelled one-time-code field wired to hint and error', async () => {
    const { input } = await renderPair(fakePairing().api);
    expect(input!.getAttribute('autocomplete')).toBe('one-time-code');
    expect(input!.getAttribute('aria-describedby')).toBeTruthy();
    submit();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('all 6 characters');
    expect(input!.getAttribute('aria-invalid')).toBe('true');
    expect(input!.getAttribute('aria-describedby')).toContain(alert.id);
    expect(document.activeElement).toBe(input);
  });

  it('uppercases, strips spaces and dashes, and caps a pasted code at 6 characters', async () => {
    const { input } = await renderPair(fakePairing().api);
    type(input!, ' k7m-2qx 99');
    expect(input!.value).toBe(CODE);
    expect(normalizeCodeInput('abc-123')).toBe('ABC123');
  });

  it('rejects characters the backend never issues (0, O, 1, I, L) without calling the API', async () => {
    const { api, claim } = fakePairing();
    const { input } = await renderPair(api);
    type(input!, 'ABCDE0');
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('without I, L, O');
    expect(claim).not.toHaveBeenCalled();
  });
});

describe('PairPage states', () => {
  it('claims with the pairing id from the link and shows success', async () => {
    const { api, claim } = fakePairing({ ok: true });
    const { input } = await renderPair(api);
    type(input!, 'k7m2qx');
    submit();
    expect(await screen.findByRole('heading', { name: 'Extension connected' })).toBeTruthy();
    expect(claim).toHaveBeenCalledWith('pair-1', CODE);
    expect(screen.getByRole('link', { name: 'Back to Minuvo' }).getAttribute('href')).toBe('/app');
  });

  it('wrong code: inline error with tries left, field cleared and focused', async () => {
    const { api } = fakePairing({ ok: false, reason: 'wrong-code' });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('4 tries left');
    expect(input!.value).toBe('');
    expect(document.activeElement).toBe(input);
  });

  it('locks after 5 wrong codes and removes the form', async () => {
    const wrong: ClaimResult = { ok: false, reason: 'wrong-code' };
    const { api, claim } = fakePairing(wrong, wrong, wrong, wrong, wrong);
    const { input } = await renderPair(api);
    for (let i = 0; i < 4; i++) {
      type(input!, CODE);
      submit();
      await waitFor(() => expect(claim).toHaveBeenCalledTimes(i + 1));
      await screen.findByText(new RegExp(`${4 - i} tr(y|ies) left`));
    }
    type(input!, CODE);
    submit();
    const heading = await screen.findByRole('heading', { name: 'Too many wrong codes' });
    expect(claim).toHaveBeenCalledTimes(5);
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it('expired or unknown pairing (404): final state without the form', async () => {
    const { api } = fakePairing({ ok: false, reason: 'not-found' });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    expect(await screen.findByRole('heading', { name: 'This code is no longer valid' })).toBeTruthy();
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
  });

  it('already used (409)', async () => {
    const { api } = fakePairing({ ok: false, reason: 'already-used' });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    expect(await screen.findByRole('heading', { name: 'This code was already used' })).toBeTruthy();
  });

  it('rate limited: message with the wait, code kept for a retry', async () => {
    const { api } = fakePairing({ ok: false, reason: 'rate-limited', retryAfterSec: 90 });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Try again in 2 minutes');
    expect(input!.value).toBe(CODE);
  });

  it('network error: friendly message, code kept, retry works', async () => {
    const { api, claim } = fakePairing({ ok: false, reason: 'network' }, { ok: true });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the server');
    expect(input!.value).toBe(CODE);
    submit();
    expect(await screen.findByRole('heading', { name: 'Extension connected' })).toBeTruthy();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it('without ?id= there is nothing to claim and the page says where to get the link', async () => {
    const { api, claim } = fakePairing();
    await renderPair(api, '/app/pair');
    expect(await screen.findByRole('heading', { name: 'Open the link from the extension' })).toBeTruthy();
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
    expect(claim).not.toHaveBeenCalled();
  });

  it('never writes the code or pairing id to localStorage or sessionStorage', async () => {
    const { api } = fakePairing({ ok: false, reason: 'wrong-code' }, { ok: true });
    const { input } = await renderPair(api);
    type(input!, CODE);
    submit();
    await screen.findByRole('alert');
    type(input!, CODE);
    submit();
    await screen.findByRole('heading', { name: 'Extension connected' });
    for (const store of [localStorage, sessionStorage]) {
      const all = JSON.stringify(Object.fromEntries(Object.keys(store).map((k) => [k, store.getItem(k)])));
      expect(all).not.toContain(CODE);
      expect(all).not.toContain('pair-1');
    }
  });
});

describe('PairPage entry point', () => {
  it('the account menu links to /app/pair', async () => {
    const { router } = await renderPair(fakePairing().api, '/app');
    fireEvent.click(await screen.findByRole('button', { name: /Ana Kaya/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Connect the extension' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/pair'));
  });
});

describe('createPairingApi (real status and code mapping)', () => {
  const reply = (status: number, code?: string, headers: Record<string, string> = {}) =>
    createPairingApi(async () =>
      status === 204
        ? new Response(null, { status })
        : new Response(JSON.stringify({ error: { code, message: 'x', retryable: false } }), { status, headers }),
    );

  it('posts {pairingId, code} with cookies to /api/extension/pair/claim', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 204 }));
    await expect(createPairingApi(fetchFn).claim('p', CODE)).resolves.toEqual({ ok: true });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/extension/pair/claim');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(JSON.parse(init.body as string)).toEqual({ pairingId: 'p', code: CODE });
  });

  it('maps every documented backend answer', async () => {
    expect(await reply(204).claim('p', CODE)).toEqual({ ok: true });
    expect(await reply(400, 'INVALID_CREDENTIALS').claim('p', CODE)).toEqual({ ok: false, reason: 'wrong-code' });
    expect(await reply(400, 'INVALID_MESSAGE').claim('p', CODE)).toEqual({ ok: false, reason: 'invalid' });
    expect(await reply(401, 'UNAUTHENTICATED').claim('p', CODE)).toEqual({ ok: false, reason: 'unauthenticated' });
    expect(await reply(404, 'NOT_FOUND').claim('p', CODE)).toEqual({ ok: false, reason: 'not-found' });
    expect(await reply(409, 'INVALID_STATE').claim('p', CODE)).toEqual({ ok: false, reason: 'already-used' });
    expect(await reply(429, 'RATE_LIMITED', { 'retry-after': '30' }).claim('p', CODE)).toEqual({
      ok: false,
      reason: 'rate-limited',
      retryAfterSec: 30,
    });
    expect(await reply(500, 'INTERNAL_ERROR').claim('p', CODE)).toEqual({ ok: false, reason: 'failed' });
    expect(await createPairingApi(async () => Promise.reject(new TypeError('offline'))).claim('p', CODE)).toEqual({
      ok: false,
      reason: 'network',
    });
  });
});
