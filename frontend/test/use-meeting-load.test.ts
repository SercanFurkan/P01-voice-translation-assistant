import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SessionInfoResponse, SessionState } from '@p01/shared';
import { ApiError } from '../src/net/api';
import { useMeeting } from '../src/state/use-meeting';
import { deferred, downloads, notes, readyInfo, segment, sessionConfig } from './fixtures';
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

  describe('transcript rows', () => {
    it('loads the rows in index order', async () => {
      const { h, hook } = setup(info('ended'));
      h.api.getSegments.mockResolvedValue({ segments: [segment(2), segment(0), segment(1)] });
      await act(async () => {
        expect(await hook.result.current.loadEnded('s1')).toBe('ended');
      });
      expect(h.api.getSegments).toHaveBeenCalledWith('s1');
      expect(hook.result.current.state.segments.map((s) => s.index)).toEqual([0, 1, 2]);
    });

    it('still shows the meeting without rows when the route is missing (404)', async () => {
      const { h, hook } = setup(info('ended'));
      h.api.getSegments.mockRejectedValue(
        new ApiError({ code: 'NOT_FOUND', message: 'no route', retryable: false }, 404),
      );
      await act(async () => {
        expect(await hook.result.current.loadEnded('s1')).toBe('ended');
      });
      expect(hook.result.current.state.phase).toBe('ended');
      expect(hook.result.current.state.finalNotes.tr).toEqual(notes);
      expect(hook.result.current.state.segments).toEqual([]);
    });

    it('still shows the meeting without rows on a network error', async () => {
      const { h, hook } = setup(info('ended'));
      h.api.getSegments.mockRejectedValue(new Error('offline'));
      await act(async () => {
        expect(await hook.result.current.loadEnded('s1')).toBe('ended');
      });
      expect(hook.result.current.state.phase).toBe('ended');
      expect(hook.result.current.state.segments).toEqual([]);
    });

    it('keeps not-found when the session itself is unknown', async () => {
      const { h, hook } = setup(new ApiError({ code: 'SESSION_NOT_FOUND', message: 'x', retryable: false }, 404));
      h.api.getSegments.mockResolvedValue({ segments: [segment(0)] });
      await act(async () => {
        expect(await hook.result.current.loadEnded('nope')).toBe('not-found');
      });
      expect(hook.result.current.state.segments).toEqual([]);
    });

    it('ignores the rows of a load that a newer load replaced', async () => {
      const { h, hook } = setup(info('ended'));
      const slow = deferred<{ segments: ReturnType<typeof segment>[] }>();
      h.api.getSegments.mockImplementationOnce(() => slow.promise);
      let first!: Promise<string>;
      act(() => {
        first = hook.result.current.loadEnded('s1');
      });
      h.api.getSession.mockImplementation(async () => info('ended', { sessionId: 's2' }));
      h.api.getSegments.mockResolvedValue({ segments: [segment(5, { text: 'second meeting' })] });
      await act(async () => {
        await hook.result.current.loadEnded('s2');
      });
      await act(async () => {
        slow.resolve({ segments: [segment(0, { text: 'first meeting' })] });
        await first;
      });
      expect(hook.result.current.state.sessionId).toBe('s2');
      expect(hook.result.current.state.segments.map((s) => s.text)).toEqual(['second meeting']);
    });

    it('returns live-elsewhere when a meeting starts while the rows are still loading', async () => {
      const { h, hook } = setup(info('ended'));
      const slow = deferred<{ segments: ReturnType<typeof segment>[] }>();
      h.api.getSegments.mockImplementation(() => slow.promise);
      let load!: Promise<string>;
      act(() => {
        load = hook.result.current.loadEnded('s1');
      });
      await act(async () => {
        void hook.result.current.start({
          sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, mic: true, tab: false, notesLanguage: null,
        });
      });
      await act(async () => {
        slow.resolve({ segments: [segment(0, { text: 'old meeting' })] });
        expect(await load).toBe('live-elsewhere');
      });
      expect(hook.result.current.state.segments).toEqual([]);
    });

    it('does not clobber a live meeting', async () => {
      const { h, hook } = setup(info('ended'));
      h.api.getSegments.mockResolvedValue({ segments: [segment(0, { text: 'old meeting' })] });
      await act(async () => {
        void hook.result.current.start({
          sourceLanguage: 'tr',
          targetLanguage: 'en',
          bidirectional: true,
          mic: true,
          tab: false,
          notesLanguage: null,
        });
      });
      expect(['starting', 'live']).toContain(hook.result.current.state.phase);
      await act(async () => {
        expect(await hook.result.current.loadEnded('s1')).toBe('live-elsewhere');
      });
      expect(h.api.getSegments).not.toHaveBeenCalled();
      expect(hook.result.current.state.segments).toEqual([]);
    });
  });
});
