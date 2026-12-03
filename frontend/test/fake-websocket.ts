import type { ServerEvent, WebSocketLike } from '../src/net/ws-client';

/** Minimal controllable WebSocket for tests. */
export class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = [];
  static reset(): void {
    FakeWebSocket.instances = [];
  }
  static get last(): FakeWebSocket {
    const s = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!s) throw new Error('no socket created yet');
    return s;
  }

  readyState = 0;
  /** Tests set this to simulate bytes still queued when the socket dies. */
  bufferedAmount = 0;
  binaryType = 'blob';
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: (string | ArrayBufferLike | ArrayBufferView)[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  /** Test helpers */
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: ServerEvent | { type: string }): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  receiveRaw(data: unknown): void {
    this.onmessage?.({ data });
  }
  /** Server/network closes the socket. */
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  get jsonSent(): Record<string, unknown>[] {
    return this.sent.filter((s): s is string => typeof s === 'string').map((s) => JSON.parse(s));
  }
  get binarySent(): Uint8Array[] {
    return this.sent.filter((s) => typeof s !== 'string').map((s) => s as Uint8Array);
  }
}
