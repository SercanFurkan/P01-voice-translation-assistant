/**
 * Audio capture: microphone (getUserMedia) and meeting-tab audio (getDisplayMedia), mixed and
 * encoded to 16 kHz PCM16 by the mixer/worklet (docs/ARCHITECTURE.md §4, error table §8).
 *
 * `AudioCapture.start()` must be called directly from the user's click handler: both
 * getDisplayMedia and AudioContext need a user gesture.
 */
import type { AudioSourceKind, ErrorInfo } from '@p01/shared';
import { AudioMixer, type AudioContextLike, type FrameHandler, type MixerLike } from './mixer';

/** Thrown by start() when no audio source could be opened. */
export class CaptureError extends Error {
  readonly info: ErrorInfo;
  constructor(info: ErrorInfo) {
    super(info.message);
    this.name = 'CaptureError';
    this.info = info;
  }
}

const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
};

/** §4.1. `video: true` is required, Chrome rejects audio-only getDisplayMedia requests. */
const DISPLAY_CONSTRAINTS = {
  video: true,
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  systemAudio: 'include',
  selfBrowserSurface: 'exclude',
  surfaceSwitching: 'include',
  preferCurrentTab: false,
} as unknown as DisplayMediaStreamOptions;

function errorName(e: unknown): string {
  return typeof e === 'object' && e !== null && 'name' in e ? String((e as { name: unknown }).name) : '';
}

/** Maps a getUserMedia / getDisplayMedia rejection to the client error codes of §8. */
export function mapCaptureError(e: unknown, source: AudioSourceKind): ErrorInfo {
  const name = errorName(e);
  if (source === 'mic') {
    switch (name) {
      case 'NotAllowedError':
      case 'SecurityError':
      case 'PermissionDeniedError':
        return {
          code: 'AUDIO_PERMISSION_DENIED',
          message: 'Microphone permission was denied.',
          retryable: true,
        };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
      case 'OverconstrainedError':
        return {
          code: 'AUDIO_DEVICE_NOT_FOUND',
          message: 'No microphone was found.',
          retryable: true,
        };
      default:
        return {
          code: 'AUDIO_CAPTURE_FAILED',
          message: 'The microphone could not be opened. Another app may be using it.',
          retryable: true,
        };
    }
  }
  switch (name) {
    case 'NotAllowedError':
    case 'AbortError':
    case 'SecurityError':
      return {
        code: 'TAB_AUDIO_NOT_SHARED',
        message: 'Tab sharing was cancelled, so the meeting audio is not captured.',
        retryable: true,
      };
    case 'NotSupportedError':
      return {
        code: 'BROWSER_UNSUPPORTED',
        message: 'This browser cannot share tab audio.',
        retryable: false,
      };
    default:
      return {
        code: 'AUDIO_CAPTURE_FAILED',
        message: 'The tab audio could not be captured.',
        retryable: true,
      };
  }
}

export interface CaptureStartOptions {
  mic: boolean;
  tab: boolean;
}

export interface CaptureStartResult {
  active: { mic: boolean; tab: boolean };
  /** Non-fatal problems (e.g. TAB_AUDIO_NOT_SHARED while the mic works). */
  issues: ErrorInfo[];
}

export interface AudioCaptureDeps {
  mediaDevices: Partial<Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia'>>;
  createContext: () => AudioContextLike;
  /** Defaults to the real AudioMixer. */
  createMixer?: (ctx: AudioContextLike, onFrame: FrameHandler) => MixerLike;
  workletUrl: string;
  /** One 100 ms PCM frame plus the mic/tab levels measured before mixing (when the worklet reports them). */
  onFrame: FrameHandler;
  /** Problems after start (e.g. TAB_AUDIO_ENDED). */
  onIssue: (error: ErrorInfo) => void;
}

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

const CAPTURE_NOT_RUNNING: ErrorInfo = {
  code: 'INVALID_STATE',
  message: 'Capture is not running.',
  retryable: false,
};

export class AudioCapture {
  private controller: AbortController | null = null;
  private ctx: AudioContextLike | null = null;
  private mixer: MixerLike | null = null;
  private micStream: MediaStream | null = null;
  private tabStream: MediaStream | null = null;
  private tabRequest: Promise<ErrorInfo | null> | null = null;
  private tabEndedListener: (() => void) | null = null;
  private tabEndedTrack: MediaStreamTrack | null = null;
  private micEnabled = true;

  constructor(private readonly deps: AudioCaptureDeps) {}

  get active(): { mic: boolean; tab: boolean } {
    return { mic: this.micStream !== null, tab: this.tabStream !== null };
  }

  get micMuted(): boolean {
    return !this.micEnabled;
  }

  async start(options: CaptureStartOptions): Promise<CaptureStartResult> {
    if (!options.mic && !options.tab) {
      throw new CaptureError({
        code: 'AUDIO_CAPTURE_FAILED',
        message: 'Choose at least one audio source.',
        retryable: false,
      });
    }
    this.stop();
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const issues: ErrorInfo[] = [];

    try {
      // 1. Synchronously, inside the click gesture.
      const ctx = this.deps.createContext();
      this.ctx = ctx;
      const resumed = ctx.resume().catch(() => undefined);

      // 2. Tab first: the picker needs transient user activation, a mic prompt could eat it.
      if (options.tab) {
        const tab = await this.acquireTab();
        if (signal.aborted) stopStream(tab.stream);
        signal.throwIfAborted();
        if (tab.stream) {
          this.attachTab(tab.stream);
        } else if (tab.error) {
          if (!options.mic) throw new CaptureError(tab.error);
          issues.push(tab.error);
        }
      }

      // 3. Mic. Failing here aborts the start (§8), except that tab-only never reaches this.
      if (options.mic) {
        let stream: MediaStream;
        try {
          const getUserMedia = this.deps.mediaDevices.getUserMedia;
          if (typeof getUserMedia !== 'function') throw new Error('getUserMedia unavailable');
          stream = await getUserMedia.call(this.deps.mediaDevices, MIC_CONSTRAINTS);
        } catch (e) {
          signal.throwIfAborted();
          throw new CaptureError(mapCaptureError(e, 'mic'));
        }
        if (signal.aborted) stopStream(stream);
        signal.throwIfAborted();
        this.micStream = stream;
      }

      // 4. Graph.
      await resumed;
      signal.throwIfAborted();
      const createMixer =
        this.deps.createMixer ?? ((ctx, onFrame) => new AudioMixer(ctx, onFrame));
      const mixer = createMixer(ctx, (frame, levels) => {
        if (!signal.aborted) this.deps.onFrame(frame, levels);
      });
      try {
        await mixer.init(this.deps.workletUrl, signal);
        signal.throwIfAborted();
      } catch {
        mixer.dispose();
        signal.throwIfAborted();
        throw new CaptureError({
          code: 'AUDIO_CAPTURE_FAILED',
          message: 'The audio processor could not be loaded.',
          retryable: true,
        });
      }
      this.mixer = mixer;
      if (this.micStream) {
        mixer.setGain('mic', this.micEnabled ? 1 : 0);
        mixer.addSource('mic', this.micStream);
      }
      if (this.tabStream) mixer.addSource('tab', this.tabStream);
    } catch (e) {
      if (!signal.aborted) this.stop();
      throw e;
    }
    return { active: this.active, issues };
  }

  /** Mute/unmute the mic inside the mixer (gain 0). Frames keep flowing so the timeline continues. */
  setMicEnabled(enabled: boolean): void {
    this.micEnabled = enabled;
    this.mixer?.setGain('mic', enabled ? 1 : 0);
  }

  /** Ask for tab audio again (after TAB_AUDIO_NOT_SHARED / TAB_AUDIO_ENDED). Needs a user gesture. */
  async reshareTab(): Promise<ErrorInfo | null> {
    const mixer = this.mixer;
    const signal = this.controller?.signal;
    if (!mixer || !signal) return CAPTURE_NOT_RUNNING;
    if (this.tabRequest) return this.tabRequest;
    this.detachTab();
    mixer.removeSource('tab');
    const request = this.acquireTab()
      .then((tab) => {
        if (signal.aborted) {
          stopStream(tab.stream);
          return CAPTURE_NOT_RUNNING;
        }
        if (!tab.stream) return tab.error;
        try {
          mixer.addSource('tab', tab.stream);
        } catch (e) {
          stopStream(tab.stream);
          return mapCaptureError(e, 'tab');
        }
        this.attachTab(tab.stream);
        return null;
      })
      .finally(() => {
        if (this.tabRequest === request) this.tabRequest = null;
      });
    this.tabRequest = request;
    return request;
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
    this.tabRequest = null;
    this.detachTab();
    stopStream(this.micStream);
    this.micStream = null;
    this.mixer?.dispose();
    this.mixer = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }

  /* ---------------- internals ---------------- */

  private async acquireTab(): Promise<
    { stream: MediaStream; error: null } | { stream: null; error: ErrorInfo }
  > {
    const getDisplayMedia = this.deps.mediaDevices.getDisplayMedia;
    if (typeof getDisplayMedia !== 'function') {
      return {
        stream: null,
        error: {
          code: 'BROWSER_UNSUPPORTED',
          message: 'This browser cannot share tab audio. Use Chrome or Edge on a computer.',
          retryable: false,
        },
      };
    }
    let stream: MediaStream;
    try {
      stream = await getDisplayMedia.call(this.deps.mediaDevices, DISPLAY_CONSTRAINTS);
    } catch (e) {
      return { stream: null, error: mapCaptureError(e, 'tab') };
    }
    // The user may have forgotten "Also share tab audio" (or picked a window/screen on macOS).
    if (stream.getAudioTracks().length === 0) {
      stopStream(stream);
      return {
        stream: null,
        error: {
          code: 'TAB_AUDIO_NOT_SHARED',
          message: 'The shared source has no audio. Pick the Chrome tab and tick "Also share tab audio".',
          retryable: true,
        },
      };
    }
    // We never render the video. Disabled + 1 fps keeps CPU low; stopping it outright is a
    // manual check pending in Chrome (it might end the audio track too).
    for (const video of stream.getVideoTracks()) {
      video.enabled = false;
      void video.applyConstraints?.({ frameRate: 1 })?.catch?.(() => undefined);
    }
    return { stream, error: null };
  }

  private attachTab(stream: MediaStream): void {
    this.tabStream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    const listener = () => {
      if (this.tabStream !== stream) return;
      this.detachTab();
      this.mixer?.removeSource('tab');
      this.deps.onIssue({
        code: 'TAB_AUDIO_ENDED',
        message: 'Tab sharing stopped. Only your microphone is being captured.',
        retryable: true,
      });
    };
    track.addEventListener('ended', listener);
    this.tabEndedTrack = track;
    this.tabEndedListener = listener;
  }

  private detachTab(): void {
    if (this.tabEndedTrack && this.tabEndedListener) {
      this.tabEndedTrack.removeEventListener('ended', this.tabEndedListener);
    }
    this.tabEndedTrack = null;
    this.tabEndedListener = null;
    stopStream(this.tabStream);
    this.tabStream = null;
  }
}
