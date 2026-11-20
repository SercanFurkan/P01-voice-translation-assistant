import type { ServerMessage } from '@p01/shared';

/** The outgoing side of one browser connection, as seen by a session. */
export interface ClientSink {
  send(message: ServerMessage): void;
  /** Close the underlying socket. */
  close(code: number, reason: string): void;
}
