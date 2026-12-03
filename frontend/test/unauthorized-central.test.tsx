import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/net/api';
import { bumpAuthEpoch, onUnauthorized } from '../src/net/http';
import { SpeakersApi } from '../src/speakers/speakers-api';
import { useMeeting } from '../src/state/use-meeting';
import type { SetupValues } from '../src/state/settings';
import { FakeWebSocket } from './fake-websocket';
import { harness } from './meeting-harness';

const values: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

const unauthenticated = {
  type: 'error',
  error: { code: 'UNAUTHENTICATED', message: 'Log in', retryable: false },
  fatal: true,
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWebSocket.reset();
});

describe('central unauthorized handling', () => {
  it('a 401 on speaker rename reaches the unauthorized listeners via apiFetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'x', retryable: false } }), { status: 401 })),
    );
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    await expect(new SpeakersApi().rename('s1', 'spk-1', 'Ana')).rejects.toBeInstanceOf(ApiError);
    off();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  async function startSession() {
    const h = harness();
    const hook = renderHook(() => useMeeting(h.services));
    await act(async () => {
      await hook.result.current.start(values);
    });
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    act(() => FakeWebSocket.last.open());
    return FakeWebSocket.last;
  }

  it('a fatal UNAUTHENTICATED over the WebSocket reaches the unauthorized listeners', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    const socket = await startSession();
    act(() => socket.receive(unauthenticated));
    off();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale UNAUTHENTICATED after a login since the session started', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    const socket = await startSession();
    bumpAuthEpoch();
    act(() => socket.receive(unauthenticated));
    off();
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not report non-fatal or other fatal codes', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    const socket = await startSession();
    act(() => socket.receive({ ...unauthenticated, fatal: false }));
    act(() => socket.receive({ type: 'error', error: { code: 'TOKEN_EXPIRED', message: 'x', retryable: false }, fatal: true }));
    off();
    expect(listener).not.toHaveBeenCalled();
  });
});
