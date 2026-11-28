import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SessionInfoResponse, SessionState } from '@p01/shared';
import { ApiError } from '../src/net/api';
import { useMeeting } from '../src/state/use-meeting';
import { downloads, notes, readyInfo, sessionConfig } from './fixtures';
import { harness } from './meeting-harness';

const info = (state: SessionState, over: Partial<SessionInfoResponse> = {}): SessionInfoResponse => ({
  sessionId: 's1',
  state,
  config: sessionConfig,
  startedAt: '2026-11-20T14:00:00.000Z',
  endedAt: state === 'ended' ? '2026-11-20T14:30:00.000Z' : null,
  durationMs: 1_800_000,
  segmentCount: 12,
  notes: readyInfo,
  downloads,
  ...over,
});

function setup(sessionInfo: SessionInfoResponse | Error) {
  const h = harness();
  h.api.getSession.mockImplementation(async () => {
    if (sessionInfo instanceof Error) throw sessionInfo;
    return sessionInfo;
  });
  h.api.getNotes.mockImplementation(async () => ({ notes: readyInfo, finalNotes: [notes], liveNotes: null }));
  const hook = renderHook(() => useMeeting(h.services));
  return { h, hook };
}

describe('useMeeting.loadEnded', () => {
  it('hydrates notes and downloads for an ended session', async () => {
    const { hook } = setup(info('ended'));
    let result: string | undefined;
    await act(async () => {
      result = await hook.result.current.loadEnded('s1');
    });
    expect(result).toBe('ended');
    const state = hook.result.current.state;
    expect(state.phase).toBe('ended');
    expect(state.sessionId).toBe('s1');
    expect(state.downloads).toEqual(downloads);
    expect(state.finalNotes.tr).toEqual(notes);
    expect(state.ended?.segmentCount).toBe(12);
    expect(state.segments).toEqual([]);
  });

  it('treats a failed session like an ended one', async () => {
    const { hook } = setup(info('failed'));
    await act(async () => {
      expect(await hook.result.current.loadEnded('s1')).toBe('ended');
    });
    expect(hook.result.current.state.phase).toBe('failed');
  });

  it.each<SessionState>(['active', 'detached', 'ending'])('reports live-elsewhere for a %s session', async (state) => {
    const { hook } = setup(info(state));
    await act(async () => {
      expect(await hook.result.current.loadEnded('s1')).toBe('live-elsewhere');
    });
    expect(hook.result.current.state.phase).toBe('idle');
    expect(hook.result.current.state.sessionId).toBeNull();
  });

  it('reports not-found on API 404', async () => {
    const { hook } = setup(
      new ApiError({ code: 'SESSION_NOT_FOUND', message: 'unknown session', retryable: false }, 404),
    );
    await act(async () => {
      expect(await hook.result.current.loadEnded('nope')).toBe('not-found');
    });
    expect(hook.result.current.state.phase).toBe('idle');
  });

  it('rejects on other failures so the page can offer a retry', async () => {
    const { hook } = setup(new Error('offline'));
    await act(async () => {
      await expect(hook.result.current.loadEnded('s1')).rejects.toThrow('offline');
    });
  });

  it('replaces a different ended session held in memory', async () => {
    const { h, hook } = setup(info('ended'));
    await act(async () => {
      await hook.result.current.loadEnded('s1');
    });
    h.api.getSession.mockImplementation(async () => info('ended', { sessionId: 's2', segmentCount: 3 }));
    await act(async () => {
      await hook.result.current.loadEnded('s2');
    });
    expect(hook.result.current.state.sessionId).toBe('s2');
    expect(hook.result.current.state.ended?.segmentCount).toBe(3);
  });
});
