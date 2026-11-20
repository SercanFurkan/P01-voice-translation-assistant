/**
 * Orchestrates one meeting: REST config, WebSocket session, audio capture and the reducer.
 * All side effects live here so the components stay presentational.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { AudioSourceKind, ConfigResponse, ErrorCode, SegmentId, ServerMessage } from '@p01/shared';
import { CaptureError } from '../audio/capture';
import { peakLevel } from '../audio/dsp';
import { ApiError } from '../net/api';
import type { SessionClient } from '../net/ws-client';
import type { SetupValues } from '../ui/settings';
import { initialSessionState, sessionReducer, type SessionViewState } from './session-store';
import type { AudioCaptureLike, MeetingServices } from './services';

export const SUMMARY_POLL_INTERVAL_MS = 3000;

export interface CaptureSources {
  mic: boolean;
  tab: boolean;
  /** Tab audio was asked for at start (so a "share again" button makes sense). */
  tabRequested: boolean;
}

export interface Meeting {
  state: SessionViewState;
  config: ConfigResponse | null;
  configError: string | null;
  sources: CaptureSources;
  micMuted: boolean;
  audioLevel: number;
  starting: boolean;
  start(values: SetupValues): Promise<void>;
  stop(): void;
  newSession(): void;
  toggleMic(): void;
  reshareTab(): Promise<void>;
  retryTranslation(segmentId: SegmentId): void;
  retrySummary(): void;
  dismiss(code: ErrorCode): void;
  reloadConfig(): void;
}

function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.info.message;
  return e instanceof Error ? e.message : 'Unknown error';
}

export function useMeeting(services: MeetingServices): Meeting {
  const [state, dispatch] = useReducer(sessionReducer, initialSessionState);
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [sources, setSources] = useState<CaptureSources>({ mic: false, tab: false, tabRequested: false });
  const [micMuted, setMicMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [starting, setStarting] = useState(false);

  const clientRef = useRef<SessionClient | null>(null);
  const captureRef = useRef<AudioCaptureLike | null>(null);
  const levelRef = useRef({ at: 0, value: 0 });
  const configRef = useRef<ConfigResponse | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  /* ---------------- config ---------------- */

  const loadConfig = useCallback(() => {
    const controller = new AbortController();
    setConfigError(null);
    services.api
      .getConfig(controller.signal)
      .then((c) => {
        configRef.current = c;
        setConfig(c);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setConfigError(errorText(e));
      });
    return () => controller.abort();
  }, [services]);

  useEffect(() => loadConfig(), [loadConfig]);

  /* ---------------- teardown ---------------- */

  const teardown = useCallback(() => {
    captureRef.current?.stop();
    captureRef.current = null;
    clientRef.current?.close();
    clientRef.current = null;
    setSources({ mic: false, tab: false, tabRequested: false });
    setMicMuted(false);
    setAudioLevel(0);
  }, []);

  useEffect(() => teardown, [teardown]);

  // Capture is pointless once the session is over (user stop, server end, fatal error).
  useEffect(() => {
    if (state.phase === 'ended' || state.phase === 'failed') {
      captureRef.current?.stop();
      captureRef.current = null;
      setAudioLevel(0);
    }
  }, [state.phase]);

  /* ---------------- start / stop ---------------- */

  const start = useCallback(
    async (values: SetupValues) => {
      // Everything up to capture.start() runs synchronously inside the click handler (user gesture).
      teardown();
      dispatch({ type: 'local/start' });
      setStarting(true);

      const wantMic = values.mic && services.browser.canCaptureMic;
      const wantTab = values.tab && services.browser.canCaptureTab;

      const client = services.createClient({ resumeGraceMs: configRef.current?.limits.resumeGraceMs });
      clientRef.current = client;
      client.onMessage((message: ServerMessage) => {
        if (message.type === 'error' && message.error.code === 'INVALID_MESSAGE') {
          console.error('[server] invalid message:', message.error.message);
        }
        dispatch(message);
      });
      client.onConnection((event) => dispatch({ type: 'local/connection', event }));
      client.onAudioGap((gap) => dispatch({ type: 'local/audio-gap', durationMs: gap.durationMs }));
      client.onClientError(({ error, fatal }) => dispatch({ type: 'local/notice', error, fatal }));

      const capture = services.createCapture({
        onFrame: (frame) => {
          client.sendAudio(frame);
          const now = Date.now();
          const level = peakLevel(new Int16Array(frame));
          const last = levelRef.current;
          if (now - last.at > 250) {
            levelRef.current = { at: now, value: level };
            setAudioLevel(level);
          } else if (level > last.value) {
            levelRef.current = { at: last.at, value: level };
          }
        },
        onIssue: (error) => {
          if (error.code === 'TAB_AUDIO_ENDED') setSources((s) => ({ ...s, tab: false }));
          dispatch({ type: 'local/notice', error, fatal: false });
        },
      });
      captureRef.current = capture;

      try {
        const result = await capture.start({ mic: wantMic, tab: wantTab });
        if (captureRef.current !== capture) return; // superseded (user left meanwhile)
        setSources({ mic: result.active.mic, tab: result.active.tab, tabRequested: wantTab });
        for (const issue of result.issues) dispatch({ type: 'local/notice', error: issue, fatal: false });
        const audioSources: AudioSourceKind[] = [];
        if (result.active.mic) audioSources.push('mic');
        if (result.active.tab) audioSources.push('tab');
        client.start({
          sourceLanguage: values.sourceLanguage,
          targetLanguage: values.targetLanguage,
          bidirectional: values.bidirectional,
          audioSources,
        });
      } catch (e) {
        if (captureRef.current !== capture) return;
        teardown();
        dispatch({ type: 'local/reset' });
        dispatch({
          type: 'local/notice',
          error:
            e instanceof CaptureError
              ? e.info
              : { code: 'AUDIO_CAPTURE_FAILED', message: errorText(e), retryable: true },
          fatal: false,
        });
      } finally {
        setStarting(false);
      }
    },
    [services, teardown],
  );

  const stop = useCallback(() => {
    dispatch({ type: 'local/ending' });
    clientRef.current?.end();
    captureRef.current?.stop();
    captureRef.current = null;
    setAudioLevel(0);
  }, []);

  const newSession = useCallback(() => {
    teardown();
    dispatch({ type: 'local/reset' });
  }, [teardown]);

  /* ---------------- in-session actions ---------------- */

  const toggleMic = useCallback(() => {
    setMicMuted((muted) => {
      captureRef.current?.setMicEnabled(muted); // muted -> enable, otherwise disable
      return !muted;
    });
  }, []);

  const reshareTab = useCallback(async () => {
    const capture = captureRef.current;
    if (!capture) return;
    const error = await capture.reshareTab();
    if (error) {
      dispatch({ type: 'local/notice', error, fatal: false });
    } else {
      setSources((s) => ({ ...s, tab: true }));
      dispatch({ type: 'local/dismiss', code: 'TAB_AUDIO_NOT_SHARED' });
      dispatch({ type: 'local/dismiss', code: 'TAB_AUDIO_ENDED' });
      dispatch({ type: 'local/dismiss', code: 'BROWSER_UNSUPPORTED' });
    }
  }, []);

  const retryTranslation = useCallback((segmentId: SegmentId) => {
    if (clientRef.current?.retryTranslation(segmentId)) {
      dispatch({ type: 'local/translation-retrying', segmentId });
    }
  }, []);

  const retrySummary = useCallback(() => {
    const id = stateRef.current.sessionId;
    if (!id) return;
    dispatch({ type: 'local/summary-requested' });
    services.api.requestSummary(id).catch((e: unknown) => {
      const error =
        e instanceof ApiError
          ? e.info
          : { code: 'INTERNAL_ERROR' as const, message: errorText(e), retryable: true };
      dispatch({ type: 'local/summary-polled', response: { status: 'failed', error } });
    });
  }, [services]);

  const dismiss = useCallback((code: ErrorCode) => dispatch({ type: 'local/dismiss', code }), []);

  /* ---------------- REST fallback while the WebSocket is gone ---------------- */

  const { phase, sessionId, connection, summaryStatus } = state;
  useEffect(() => {
    if (!sessionId || connection !== 'closed') return;
    const waitingForEnd = phase === 'ending' || (phase === 'failed' && state.ended === null);
    const waitingForSummary = phase === 'ended' && (summaryStatus === 'pending' || summaryStatus === 'not_started');
    if (!waitingForEnd && !waitingForSummary) return;

    let cancelled = false;
    const tick = () => {
      if (waitingForEnd) {
        services.api
          .getSession(sessionId)
          .then((info) => !cancelled && dispatch({ type: 'local/session-info', info }))
          .catch(() => undefined);
      } else {
        services.api
          .getSummary(sessionId)
          .then((response) => !cancelled && dispatch({ type: 'local/summary-polled', response }))
          .catch(() => undefined);
      }
    };
    tick();
    const timer = setInterval(tick, SUMMARY_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [services, sessionId, connection, phase, summaryStatus, state.ended]);

  return {
    state,
    config,
    configError,
    sources,
    micMuted,
    audioLevel,
    starting,
    start,
    stop,
    newSession,
    toggleMic,
    reshareTab,
    retryTranslation,
    retrySummary,
    dismiss,
    reloadConfig: loadConfig,
  };
}
