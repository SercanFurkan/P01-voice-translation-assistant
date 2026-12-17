import type { ServerMessageV3 } from '@p01/shared';

export interface SendOptions {
  /**
   * Deliver only to a protocol v3 socket; a v2 socket drops the message. Used for messages that only change v3 fields
   * of something the client already has (a backfilled `segment.speakerId`, ARCHITECTURE §17.3).
   */
  v3Only?: boolean;
}

/** The outgoing side of one browser connection, as seen by a session. */
export interface ClientSink {
  send(message: ServerMessageV3, options?: SendOptions): void;
  /** Close the underlying socket. */
  close(code: number, reason: string): void;
}
