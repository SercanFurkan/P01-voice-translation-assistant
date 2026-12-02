import type { ServerMessageV3 } from '@p01/shared';

/** The outgoing side of one browser connection, as seen by a session. */
export interface ClientSink {
  send(message: ServerMessageV3): void;
  /** Close the underlying socket. */
  close(code: number, reason: string): void;
}
