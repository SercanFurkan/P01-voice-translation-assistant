/**
 * Soniox real-time WebSocket protocol types (server -> client), as far as we use them.
 * Docs: https://docs.soniox.com/api-reference/stt/websocket-api
 */

/** Endpoint marker: always final, closes the current segment. Never part of the text. */
export const END_TOKEN = '<end>';
/** Finalization marker after `{"type":"finalize"}`: always final. Never part of the text. */
export const FIN_TOKEN = '<fin>';

export interface SonioxToken {
  text: string;
  /** Omitted for translated tokens and for the special tokens. */
  start_ms?: number;
  end_ms?: number;
  /** 0..1 */
  confidence?: number;
  is_final?: boolean;
  /** Present with language identification, e.g. "tr", "en". */
  language?: string;
  speaker?: string;
  translation_status?: string;
  source_language?: string;
}

/** One message from the server. A normal message has `tokens`; the last one has `finished: true`. */
export interface SonioxResponse {
  tokens?: SonioxToken[];
  final_audio_proc_ms?: number;
  total_audio_proc_ms?: number;
  finished?: boolean;
  /** Error responses (the server closes the connection right after). */
  error_code?: number;
  error_type?: string;
  error_message?: string;
  request_id?: string;
}

export function isSpecialToken(text: string): boolean {
  return text === END_TOKEN || text === FIN_TOKEN;
}
