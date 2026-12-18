import type { ServerMessageV3 } from '@p01/shared';
import type { CaptureOptions, PanelEvent } from '../messages';
import { CaptureError, startCapture, type CaptureDeps, type CaptureHandle } from './capture';
import type { MeetSignal } from '../meet/contract';
import { LiveConnection, realTimers, type SocketFactory, type Timers } from './live-connection';
import { MeetSignalForwarder } from './meet-signals';
import { SessionTimeline } from './timeline';

export interface RunnerDeps {
  capture: CaptureDeps;
  createSocket: SocketFactory;
  wsUrl: string;
  publish: (event: PanelEvent) => void;
  /** Tell the service worker the capture is over (ended or failed). */
  onFinished: () => void;
  /**
   * Does the server accept the Meet speaker messages (`GET /api/config` -> `features.platformSpeakers === true`)?
   * Missing or rejecting = no. Asked once per meeting.
   */
  fetchPlatformSpeakers?: () => Promise<boolean>;
  /** Is the backend HTTP API reachable (`GET /api/config` answers)? Used to word a failed connection. */
  probeServer?: () => Promise<boolean>;
  timers?: Timers;
}

/**
 * One meeting in the offscreen document: capture first (a failed tab capture starts no session), then the
 * connection; frames flow from the worklet to the connection. Stop ends the session and releases the audio.
 */
export class MeetingRunner {
  private capture: CaptureHandle | null = null;
  private connection: LiveConnection | null = null;
  private meet: MeetSignalForwarder | null = null;

  constructor(private readonly deps: RunnerDeps) {}

  get running(): boolean {
    return this.connection !== null;
  }

  async start(streamId: string, token: string, options: CaptureOptions): Promise<void> {
    if (this.connection) return;
    this.deps.publish({ kind: 'phase', phase: 'starting' });
    // Frames produced before the socket is up are buffered by the connection (≤ 10 s).
    let conn: LiveConnection | null = null;
    const timers = this.deps.timers ?? realTimers;
    const timeline = new SessionTimeline();
    try {
      this.capture = await startCapture(this.deps.capture, streamId, options.mic, (f) => {
        timeline.onFrame(timers.now());
        conn?.sendAudio(f);
      });
    } catch (err) {
      const text = err instanceof CaptureError ? err.message : 'Audio capture failed.';
      this.deps.publish({ kind: 'failure', code: 'TAB_CAPTURE_FAILED', text });
      this.deps.publish({ kind: 'phase', phase: 'failed' });
      this.deps.onFinished();
      return;
    }
    if (this.capture.micWarning) this.deps.publish({ kind: 'warning', code: 'MIC_DENIED', text: this.capture.micWarning });

    const meet = new MeetSignalForwarder({ timeline, send: (m) => conn?.sendMeet(m) ?? false, timers });
    this.meet = meet;
    void this.resolveGate(meet);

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
      onFailure: (code, text) => this.deps.publish({ kind: 'failure', code, text }),
      ...(this.deps.probeServer ? { probeServer: this.deps.probeServer } : {}),
      onActive: () => meet.onOnline(),
      onLost: () => meet.onOffline(),
      onDropped: (n) => {
        timeline.dropFrames(n); // the server never gets these frames: its audio clock stands still for them
        this.deps.publish({ kind: 'warning', code: 'AUDIO_DROPPED', text: `${(n / 10).toFixed(1)} s of audio were dropped while offline.` });
      },
      ...(this.deps.timers ? { timers: this.deps.timers } : {}),
    });
    this.connection = conn;
    conn.connect();
  }

  /** A Meet speaker signal from the content script (ignored when no meeting runs). */
  handleMeetSignal(signal: MeetSignal): void {
    this.meet?.handle(signal);
  }

  /** Stop button, tab closed or call left. */
  stop(): void {
    this.meet?.stop(); // close open speaking intervals while the socket is still up
    this.capture?.stop(); // no more audio after Stop
    this.capture = null;
    this.connection?.end();
  }

  private async resolveGate(meet: MeetSignalForwarder): Promise<void> {
    let open = false;
    try {
      open = (await this.deps.fetchPlatformSpeakers?.()) === true;
    } catch {
      open = false; // the server could not be asked: stay on the safe side
    }
    meet.setGate(open);
  }

  private release(): void {
    this.meet?.stop();
    this.meet = null;
    this.capture?.stop();
    this.capture = null;
    // Keep the socket briefly for late notes messages; the server closes it.
    this.connection = null;
    this.deps.onFinished();
  }
}
