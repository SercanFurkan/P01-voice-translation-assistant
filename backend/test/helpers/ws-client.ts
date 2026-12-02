import { WebSocket, type ClientOptions } from 'ws';
import type { ClientMessage, ProtocolVersion, ServerMessageV3 as ServerMessage } from '@p01/shared';

/** Test WS client that records every server message and lets tests await specific ones. */
export class TestClient {
  readonly messages: ServerMessage[] = [];
  /** Raw JSON text of every frame, in arrival order (to check what a client really received). */
  readonly rawFrames: string[] = [];
  closeInfo: { code: number; reason: string } | null = null;
  private waiters: Array<{ pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }> = [];
  private closeWaiters: Array<() => void> = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.rawFrames.push(data.toString());
      const msg = JSON.parse(data.toString()) as ServerMessage;
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(msg)) {
          w.resolve(msg);
          return false;
        }
        return true;
      });
    });
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const r of this.closeWaiters) r();
      this.closeWaiters = [];
    });
  }

  static async connect(url: string, options: ClientOptions = {}): Promise<TestClient> {
    const ws = new WebSocket(url.replace(/^http/, 'ws') + '/ws', options);
    const client = new TestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return client;
  }

  /** Resolves with the HTTP status when the upgrade is rejected. */
  static rejectedStatus(url: string, options: ClientOptions = {}, path = '/ws'): Promise<number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url.replace(/^http/, 'ws') + path, options);
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
        ws.terminate();
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('upgrade unexpectedly succeeded'));
      });
      ws.once('error', () => {});
    });
  }

  send(msg: ClientMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  sendAudio(bytes: number | Uint8Array): void {
    this.ws.send(typeof bytes === 'number' ? new Uint8Array(bytes) : bytes);
  }

  /** Send `ms` milliseconds of silence as 100 ms frames. */
  sendAudioMs(ms: number): void {
    for (let sent = 0; sent < ms; sent += 100) this.sendAudio(3200);
  }

  waitFor<T extends ServerMessage['type']>(
    type: T,
    pred: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true,
    timeoutMs = 3000,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const matches = (m: ServerMessage): m is Extract<ServerMessage, { type: T }> =>
      m.type === type && pred(m as Extract<ServerMessage, { type: T }>);
    const existing = this.messages.find(matches);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timeout waiting for ${type}; got: ${this.messages.map((m) => m.type).join(',')}`)),
        timeoutMs,
      );
      this.waiters.push({
        pred: matches,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as Extract<ServerMessage, { type: T }>);
        },
      });
    });
  }

  ofType<T extends ServerMessage['type']>(type: T): Array<Extract<ServerMessage, { type: T }>> {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }

  waitClosed(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) return Promise.resolve(this.closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for close')), timeoutMs);
      this.closeWaiters.push(() => {
        clearTimeout(timer);
        resolve(this.closeInfo!);
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}

export function startMessage(over: Record<string, unknown> = {}, protocolVersion: ProtocolVersion = 2): ClientMessage {
  return {
    type: 'session.start',
    protocolVersion,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] },
    audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
    ...over,
  } as ClientMessage;
}
