import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

export interface Received {
  kind: 'text' | 'binary';
  data: Buffer;
  text: string;
}

/** Loopback-only fake of the Soniox real-time endpoint. */
export class FakeSoniox {
  readonly received: Received[] = [];
  headers: IncomingHttpHeaders | null = null;
  socket: WebSocket | null = null;
  connections = 0;
  /** If set, the HTTP upgrade is rejected with this status. */
  rejectStatus: number | null = null;
  /** Called for every received frame (after it was recorded). */
  onFrame: ((frame: Received, socket: WebSocket) => void) | null = null;

  private constructor(private readonly wss: WebSocketServer) {}

  static async start(): Promise<FakeSoniox> {
    let fake!: FakeSoniox;
    const wss = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      verifyClient: (_info, cb) => {
        if (fake.rejectStatus !== null) cb(false, fake.rejectStatus, 'rejected');
        else cb(true);
      },
    });
    fake = new FakeSoniox(wss);
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    wss.on('connection', (ws, req) => {
      fake.connections++;
      fake.headers = req.headers;
      fake.socket = ws;
      ws.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const frame: Received = { kind: isBinary ? 'binary' : 'text', data: buf, text: isBinary ? '' : buf.toString('utf8') };
        fake.received.push(frame);
        fake.onFrame?.(frame, ws);
      });
      ws.on('error', () => undefined);
    });
    return fake;
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.wss.address() as AddressInfo).port}`;
  }

  get texts(): string[] {
    return this.received.filter((r) => r.kind === 'text').map((r) => r.text);
  }

  get binaries(): Buffer[] {
    return this.received.filter((r) => r.kind === 'binary').map((r) => r.data);
  }

  sendJson(obj: unknown): void {
    this.socket?.send(JSON.stringify(obj));
  }

  sendRaw(text: string): void {
    this.socket?.send(text);
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

export async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
