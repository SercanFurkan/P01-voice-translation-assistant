import { PCM_WORKLET_NAME } from '../audio/dsp';

/** Minimal Web Audio surface used here (fakes in tests). */
export interface AudioNodeLike {
  connect(target: unknown): unknown;
  disconnect(): void;
}
export interface WorkletNodeLike extends AudioNodeLike {
  port: { onmessage: ((ev: { data: ArrayBuffer }) => void) | null };
}
export interface AudioContextLike {
  readonly destination: unknown;
  audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: MediaStreamLike): AudioNodeLike;
  createGain(): AudioNodeLike & { gain: { value: number } };
  close(): Promise<void>;
}
export interface MediaStreamLike {
  getTracks(): Array<{ stop(): void }>;
}

export interface CaptureDeps {
  getUserMedia(constraints: unknown): Promise<MediaStreamLike>;
  createContext(): AudioContextLike;
  createWorkletNode(ctx: AudioContextLike, name: string): WorkletNodeLike;
  workletUrl: string;
}

export class CaptureError extends Error {
  constructor(
    readonly code: 'TAB_CAPTURE_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

export interface CaptureHandle {
  micActive: boolean;
  /** Set when the mic was wanted but not available (permission denied / no device). */
  micWarning: string | null;
  stop(): void;
}

/**
 * Tab (+ optional mic) → AudioWorklet "pcm-encoder" → 100 ms PCM16 frames (ARCHITECTURE §4.2, §15.2).
 * The tab stream is also played back to the speakers: tab capture mutes the tab otherwise.
 * Mic denied → tab-only with a warning. Tab capture failing throws CaptureError (no session is started).
 */
export async function startCapture(
  deps: CaptureDeps,
  streamId: string,
  wantMic: boolean,
  onFrame: (frame: ArrayBuffer) => void,
): Promise<CaptureHandle> {
  let tab: MediaStreamLike;
  try {
    tab = await deps.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false });
  } catch (err) {
    throw new CaptureError('TAB_CAPTURE_FAILED', `The meeting tab's audio could not be opened (${err instanceof Error ? err.name : 'error'}).`);
  }

  let mic: MediaStreamLike | null = null;
  let micWarning: string | null = null;
  if (wantMic) {
    try {
      mic = await deps.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch {
      micWarning = 'Microphone not available: continuing with the meeting audio only. Allow the microphone from the panel to include your voice.';
    }
  }

  const ctx = deps.createContext();
  const stopAll = () => {
    for (const t of tab.getTracks()) t.stop();
    for (const t of mic?.getTracks() ?? []) t.stop();
    void ctx.close().catch(() => undefined);
  };
  try {
    await ctx.audioWorklet.addModule(deps.workletUrl);
    const node = deps.createWorkletNode(ctx, PCM_WORKLET_NAME);
    const tabSource = ctx.createMediaStreamSource(tab);
    tabSource.connect(ctx.destination); // keep the meeting audible
    tabSource.connect(node);
    if (mic) ctx.createMediaStreamSource(mic).connect(node); // inputs are summed = mixed
    const sink = ctx.createGain();
    sink.gain.value = 0; // pulls the graph without playing the mic back
    node.connect(sink);
    sink.connect(ctx.destination);
    node.port.onmessage = (ev) => onFrame(ev.data);
    return {
      micActive: mic !== null,
      micWarning,
      stop: () => {
        node.port.onmessage = null;
        node.disconnect();
        stopAll();
      },
    };
  } catch (err) {
    stopAll();
    throw new CaptureError('TAB_CAPTURE_FAILED', `Audio processing could not start (${err instanceof Error ? err.message : 'error'}).`);
  }
}
