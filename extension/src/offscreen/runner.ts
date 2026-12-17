import type { ServerMessageV3 } from '@p01/shared';
import type { CaptureOptions, PanelEvent } from '../messages';
import { CaptureError, startCapture, type CaptureDeps, type CaptureHandle } from './capture';
import { LiveConnection, type SocketFactory, type Timers } from './live-connection';

export interface RunnerDeps {
  capture: CaptureDeps;
  createSocket: SocketFactory;
  wsUrl: string;
  publish: (event: PanelEvent) => void;
  /** Tell the service worker the capture is over (ended or failed). */
  onFinished: () => void;
  timers?: Timers;
}

/**
 * One meeting in the offscreen document: capture first (a failed tab capture starts no session), then the
 * connection; frames flow from the worklet to the connection. Stop ends the session and releases the audio.
 */
export class MeetingRunner {
  private capture: CaptureHandle | null = null;
  private connection: LiveConnection | null = null;

  constructor(private readonly deps: RunnerDeps) {}

  get running(): boolean {
    return this.connection !== null;
  }

  async start(streamId: string, token: string, options: CaptureOptions): Promise<void> {
    if (this.connection) return;
    this.deps.publish({ kind: 'phase', phase: 'starting' });
    // Frames produced before the socket is up are buffered by the connection (≤ 10 s).
    let conn: LiveConnection | null = null;
    try {
      this.capture = await startCapture(this.deps.capture, streamId, options.mic, (f) => conn?.sendAudio(f));
    } catch (err) {
      const text = err instanceof CaptureError ? err.message : 'Audio capture failed.';
      this.deps.publish({ kind: 'failure', code: 'TAB_CAPTURE_FAILED', text });
      this.deps.publish({ kind: 'phase', phase: 'failed' });
      this.deps.onFinished();
      return;
    }
    if (this.capture.micWarning) this.deps.publish({ kind: 'warning', code: 'MIC_DENIED', text: this.capture.micWarning });

    conn = new LiveConnection({
      url: this.deps.wsUrl,
      token,
      config: {
        sourceLanguage: options.sourceLanguage,
        targetLanguage: options.targetLanguage,
        ...(options.notesLanguages?.length ? { notesLanguages: options.notesLanguages } : {}),
        ...(options.consent ? { consent: options.consent } : {}),
        audioSources: this.capture.micActive ? ['tab', 'mic'] : ['tab'],
      },
      createSocket: this.deps.createSocket,
      onMessage: (msg: ServerMessageV3) => this.deps.publish({ kind: 'server', msg }),
      onPhase: (phase) => {
        this.deps.publish({ kind: 'phase', phase: phase === 'connecting' ? 'starting' : phase });
        if (phase === 'ended' || phase === 'failed') this.release();
      },
      onDropped: (n) =>
        this.deps.publish({ kind: 'warning', code: 'AUDIO_DROPPED', text: `${(n / 10).toFixed(1)} s of audio were dropped while offline.` }),
      ...(this.deps.timers ? { timers: this.deps.timers } : {}),
    });
    this.connection = conn;
    conn.connect();
  }

  /** Stop button, tab closed or call left. */
  stop(): void {
    this.capture?.stop(); // no more audio after Stop
    this.capture = null;
    this.connection?.end();
  }

  private release(): void {
    this.capture?.stop();
    this.capture = null;
    // Keep the socket briefly for late notes messages; the server closes it.
    this.connection = null;
    this.deps.onFinished();
  }
}
