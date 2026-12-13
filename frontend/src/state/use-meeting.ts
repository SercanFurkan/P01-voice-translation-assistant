/**
 * Orchestrates one meeting: REST config, WebSocket session, audio capture and the reducer.
 * All side effects live here so the components stay presentational.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type {
  AudioSourceKind,
  ConfigResponse,
  ErrorCode,
  ErrorInfo,
  LanguageCode,
  ProtocolVersion,
  SegmentId,
  SessionId,
  Speaker,
  SpeakerId,
  TranscriptSegment,
} from '@p01/shared';
import { CaptureError } from '../audio/capture';
import { peakLevel } from '../audio/dsp';
import { ApiError } from '../net/api';
import { currentAuthEpoch, reportUnauthorized } from '../net/http';
import type { ServerEvent, SessionClient } from '../net/ws-client';
import { buildSpeakerIndex, EMPTY_SPEAKER_INDEX, type SpeakerIndex } from '../speakers/speaker-index';
import type { SetupValues } from './settings';
import { pendingLanguages } from './notes';
import { resolveNotesLanguages } from './notes-language';
import { initialSessionState, sessionReducer, type SessionViewState } from './session-store';
import type { AudioCaptureLike, MeetingServices } from './services';

/** REST fallback interval while the WebSocket is gone. */
export const NOTES_POLL_INTERVAL_MS = 3000;
/** Give up polling for pending notes after this long. */
export const NOTES_POLL_MAX_MS = 10 * 60 * 1000;

export interface CaptureSources {
  mic: boolean;
  tab: boolean;
  /** Tab audio was asked for at start (so a "share again" button makes sense). */
  tabRequested: boolean;
}

/** Outcome of a speaker rename / merge. On failure `error` is ready to map to user text. */
export type SpeakerChangeResult = { ok: true; notesStale: boolean } | { ok: false; error: ErrorInfo; status: number };

/** Version to ask for: 2 when /api/config says the server does not speak v3, otherwise the newest. */
export function protocolVersionFor(config: ConfigResponse | null): ProtocolVersion | undefined {
  if (!config) return undefined;
  const supported = config.supportedProtocolVersions ?? [config.protocolVersion];
  return supported.includes(3) ? undefined : 2;
}

export interface Meeting {
  state: SessionViewState;
  /** Current speakers (roots, names, colours) derived from `state.speakers`. */
  speakers: SpeakerIndex;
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
  /** Regenerate the primary notes (and re-translate the other languages). */
  regenerateNotes(): void;
  /** Create or retry the notes variant in `language`. */
  requestNotesLanguage(language: LanguageCode): void;
  /** `displayName: null` resets to the automatic name. */
  renameSpeaker(speakerId: SpeakerId, displayName: string | null): Promise<SpeakerChangeResult>;
  /** Permanent. Merges every speaker in `from` into `into`. */
  mergeSpeakers(from: SpeakerId[], into: SpeakerId): Promise<SpeakerChangeResult>;
  dismiss(code: ErrorCode): void;
  reloadConfig(): void;
  /**
   * Open a session by id without a live connection (reload or pasted link).
   * 'ended': notes and downloads are loaded into `state`; 'live-elsewhere': the server still
   * runs it (or this browser is busy with a meeting) and nothing was loaded; 'not-found': unknown id.
   * Other failures (network) reject.
   */
  loadEnded(sessionId: SessionId): Promise<'ended' | 'live-elsewhere' | 'not-found'>;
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
    const capture = captureRef.current;
    const client = clientRef.current;
    captureRef.current = null;
    clientRef.current = null;
    capture?.stop();
    client?.close();
    setSources({ mic: false, tab: false, tabRequested: false });
    setMicMuted(false);
    setAudioLevel(0);
    setStarting(false);
  }, []);

  useEffect(() => teardown, [teardown]);

  // Capture is pointless once the session is over (user stop, server end, fatal error).
  useEffect(() => {
    if (state.phase === 'ended' || state.phase === 'failed') {
      const capture = captureRef.current;
      captureRef.current = null;
      capture?.stop();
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

      const client = services.createClient({
        resumeGraceMs: configRef.current?.limits.resumeGraceMs,
        protocolVersion: protocolVersionFor(configRef.current),
      });
      clientRef.current = client;
      const startEpoch = currentAuthEpoch();
      client.onMessage((message: ServerEvent) => {
        if (clientRef.current !== client) return;
        if (message.type === 'error' && message.error.code === 'INVALID_MESSAGE') {
          console.error('[server] invalid message:', message.error.message);
        }
        // Same central path as an HTTP 401; a login since the session started makes this one stale.
        if (message.type === 'error' && message.fatal && message.error.code === 'UNAUTHENTICATED' && currentAuthEpoch() === startEpoch) {
          reportUnauthorized();
        }
        dispatch(message);
      });
      client.onConnection((event) => {
        if (clientRef.current === client) dispatch({ type: 'local/connection', event });
      });
      client.onAudioGap((gap) => {
        if (clientRef.current === client) dispatch({ type: 'local/audio-gap', durationMs: gap.durationMs });
      });
      client.onClientError(({ error, fatal }) => {
        if (clientRef.current === client) dispatch({ type: 'local/notice', error, fatal });
      });

      const isCurrentCapture = () => clientRef.current === client && captureRef.current === capture;
      const capture = services.createCapture({
        onFrame: (frame, levels) => {
          if (!isCurrentCapture()) return;
          client.sendAudio(frame, levels);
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
          if (!isCurrentCapture()) return;
          if (error.code === 'TAB_AUDIO_ENDED') setSources((s) => ({ ...s, tab: false }));
          dispatch({ type: 'local/notice', error, fatal: false });
        },
      });
      captureRef.current = capture;

      try {
        const result = await capture.start({ mic: wantMic, tab: wantTab });
        if (!isCurrentCapture()) return;
        setSources({ mic: result.active.mic, tab: result.active.tab, tabRequested: wantTab });
        for (const issue of result.issues) dispatch({ type: 'local/notice', error: issue, fatal: false });
        const audioSources: AudioSourceKind[] = [];
        if (result.active.mic) audioSources.push('mic');
        if (result.active.tab) audioSources.push('tab');
        client.start({
          sourceLanguage: values.sourceLanguage,
          targetLanguage: values.targetLanguage,
          bidirectional: values.bidirectional,
          notesLanguages: resolveNotesLanguages(values.sourceLanguage, values.targetLanguage, values.notesLanguage),
          audioSources,
        });
      } catch (e) {
        if (!isCurrentCapture()) return;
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
        if (clientRef.current === client) setStarting(false);
      }
    },
    [services, teardown],
  );

  const stop = useCallback(() => {
    const client = clientRef.current;
    if (!client || client.connectionState === 'idle') {
      teardown();
      dispatch({ type: 'local/reset' });
      return;
    }

    dispatch({ type: 'local/ending' });
    client.end();
    const capture = captureRef.current;
    captureRef.current = null;
    capture?.stop();
    setAudioLevel(0);
  }, [teardown]);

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
    const client = clientRef.current;
    if (!capture) return;
    const error = await capture.reshareTab();
    if (captureRef.current !== capture || clientRef.current !== client) return;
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

  const notesRequestFailed = useCallback((language: LanguageCode, e: unknown) => {
    const error: ErrorInfo =
      e instanceof ApiError ? e.info : { code: 'INTERNAL_ERROR', message: errorText(e), retryable: true };
    dispatch({ type: 'local/notes-failed', language, error });
  }, []);

  const regenerateNotes = useCallback(() => {
    const { sessionId: id, notes, config: sessionConfig } = stateRef.current;
    if (!id) return;
    const primary = notes?.variants[0]?.language ?? sessionConfig?.notesLanguages[0];
    if (!primary) return;
    dispatch({ type: 'local/notes-requested', scope: 'all', language: primary });
    services.api
      .requestNotes(id)
      .then((accepted) => dispatch({ type: 'local/notes-accepted', notes: accepted.notes }))
      .catch((e: unknown) => notesRequestFailed(primary, e));
  }, [services, notesRequestFailed]);

  const requestNotesLanguage = useCallback(
    (language: LanguageCode) => {
      const id = stateRef.current.sessionId;
      if (!id) return;
      dispatch({ type: 'local/notes-requested', scope: 'language', language });
      services.api
        .requestNotesLanguage(id, language)
        .then(async (accepted) => {
          dispatch({ type: 'local/notes-accepted', notes: accepted.notes });
          // 200 = the variant already exists on the server but we may not hold its text yet.
          const variant = accepted.notes.variants.find((item) => item.language === language);
          if (variant?.status === 'ready' && !stateRef.current.finalNotes[language]) {
            try {
              dispatch({ type: 'local/notes-polled', response: await services.api.getNotes(id) });
            } catch {
              /* transient: WebSocket messages or polling refresh the state; the variant is not failed */
            }
          }
        })
        .catch((e: unknown) => notesRequestFailed(language, e));
    },
    [services, notesRequestFailed],
  );

  const loadEndedSeq = useRef(0);
  const loadEnded = useCallback(
    async (id: SessionId): Promise<'ended' | 'live-elsewhere' | 'not-found'> => {
      const current = stateRef.current;
      // Never clobber a meeting this tab is running.
      if (current.phase === 'live' || current.phase === 'starting' || current.phase === 'ending') {
        return 'live-elsewhere';
      }
      const seq = ++loadEndedSeq.current;
      // Speakers are optional (older servers, sessions without diarization): their failure never fails the page.
      const speakersCall = services.speakers.list(id).then(
        (speakers) => speakers,
        () => null,
      );
      // Rows are optional too: an older server has no /segments route (404) and the page then shows notes only.
      const segmentsCall = services.api.getSegments(id).then(
        (response) => response.segments,
        () => null,
      );
      let info;
      let notesResponse;
      let speakers: Speaker[] | null;
      let segments: TranscriptSegment[] | null;
      try {
        [info, notesResponse, speakers, segments] = await Promise.all([
          services.api.getSession(id),
          services.api.getNotes(id),
          speakersCall,
          segmentsCall,
        ]);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return 'not-found';
        throw e;
      }
      // A newer load (another meeting) started while this one was in flight: it owns the screen now.
      if (seq !== loadEndedSeq.current) return 'ended';
      if (info.state !== 'ended' && info.state !== 'failed') return 'live-elsewhere';
      // The meeting may have started in this tab while the requests were in flight.
      const latest = stateRef.current.phase;
      if (latest === 'live' || latest === 'starting' || latest === 'ending') return 'live-elsewhere';
      if (stateRef.current.sessionId !== id) dispatch({ type: 'local/reset' });
      dispatch({ type: 'local/session-info', info });
      dispatch({ type: 'local/notes-polled', response: notesResponse });
      if (speakers) {
        dispatch({ type: 'local/speakers-loaded', sessionId: id, speakers });
      }
      if (segments) {
        dispatch({ type: 'local/segments-loaded', sessionId: id, segments });
      }
      return 'ended';
    },
    [services],
  );

  /* ---------------- speakers ---------------- */

  const speakerIndexRef = useRef<SpeakerIndex>(EMPTY_SPEAKER_INDEX);
  const speakerIndex = useMemo(() => {
    const next = buildSpeakerIndex(state.speakers, speakerIndexRef.current);
    speakerIndexRef.current = next;
    return next;
  }, [state.speakers]);

  const changeSpeakers = useCallback(
    async (call: (sessionId: SessionId) => Promise<{ speakers: Speaker[]; notesStale: boolean }>): Promise<SpeakerChangeResult> => {
      const id = stateRef.current.sessionId;
      if (!id) {
        return { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'No session.', retryable: false } };
      }
      try {
        const answer = await call(id);
        // While a live v3 socket delivers speakers.update, the socket owns the list (a REST answer may be older).
        const client = clientRef.current;
        const socketOwnsList =
          client !== null && client.protocolVersion >= 3 && stateRef.current.connection === 'connected';
        dispatch({
          type: 'local/speakers-changed',
          sessionId: id,
          speakers: answer.speakers,
          notesStale: answer.notesStale,
          keepList: socketOwnsList,
        });
        return { ok: true, notesStale: answer.notesStale };
      } catch (e) {
        if (e instanceof ApiError) {
          // The speaker may be gone or merged already: refresh the list so the UI shows the truth.
          if (e.status === 404 || e.status === 409) {
            services.speakers
              .list(id)
              .then((speakers) => dispatch({ type: 'local/speakers-loaded', sessionId: id, speakers }))
              .catch(() => undefined);
          }
          return { ok: false, error: e.info, status: e.status };
        }
        return { ok: false, status: 0, error: { code: 'INTERNAL_ERROR', message: errorText(e), retryable: true } };
      }
    },
    [services],
  );

  const renameSpeaker = useCallback(
    (speakerId: SpeakerId, displayName: string | null) =>
      changeSpeakers((id) => services.speakers.rename(id, speakerId, displayName)),
    [services, changeSpeakers],
  );

  const mergeSpeakers = useCallback(
    (from: SpeakerId[], into: SpeakerId) => changeSpeakers((id) => services.speakers.merge(id, from, into)),
    [services, changeSpeakers],
  );

  const dismiss = useCallback((code: ErrorCode) => dispatch({ type: 'local/dismiss', code }), []);

  /* ---------------- REST fallback while the WebSocket is gone ---------------- */

  const { phase, sessionId, connection } = state;
  const hasPendingNotes = pendingLanguages(state.notes).length > 0;
  useEffect(() => {
    if (!sessionId || connection !== 'closed') return;
    const waitingForEnd = phase === 'ending';
    const waitingForNotes = phase === 'ended' && hasPendingNotes;
    if (!waitingForEnd && !waitingForNotes) return;

    const startedAt = Date.now();
    let done = false;
    let pending = false;
    const tick = async () => {
      if (done || pending) return;
      pending = true;
      try {
        if (waitingForEnd) {
          const info = await services.api.getSession(sessionId);
          if (done) return;
          done = info.state === 'ended' || info.state === 'failed';
          dispatch({ type: 'local/session-info', info });
        } else {
          const response = await services.api.getNotes(sessionId);
          if (done) return;
          dispatch({ type: 'local/notes-polled', response });
          done = pendingLanguages(response.notes).length === 0;
          if (!done && Date.now() - startedAt > NOTES_POLL_MAX_MS) {
            done = true;
            const timeout: ErrorInfo = {
              code: 'NOTES_TIMEOUT',
              message: 'The notes took too long to arrive.',
              retryable: true,
            };
            for (const language of pendingLanguages(response.notes)) {
              dispatch({ type: 'local/notes-failed', language, error: timeout });
            }
          }
        }
      } catch (e) {
        if (done || !waitingForEnd || !(e instanceof ApiError) || e.status !== 404) return;
        done = true;
        dispatch({
          type: 'local/notice',
          error: { ...e.info, code: 'SESSION_NOT_FOUND' },
          fatal: true,
        });
      } finally {
        pending = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), NOTES_POLL_INTERVAL_MS);
    return () => {
      done = true;
      clearInterval(timer);
    };
  }, [services, sessionId, connection, phase, hasPendingNotes]);

  return {
    state,
    speakers: speakerIndex,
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
    regenerateNotes,
    requestNotesLanguage,
    renameSpeaker,
    mergeSpeakers,
    dismiss,
    reloadConfig: loadConfig,
    loadEnded,
  };
}
