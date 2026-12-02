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
  /** Present with diarization: opaque, stream-scoped label such as "1", "2". Can change before it settles. */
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

/* ------------------------------------------------------------------ */
/* Client -> server                                                    */
/* ------------------------------------------------------------------ */

/** First (text) message on a new connection. The API key travels in the Authorization header instead. */
export interface SonioxStartMessage {
  model: string;
  audio_format: 'pcm_s16le';
  sample_rate: 16000;
  num_channels: 1;
  language_hints: string[];
  enable_language_identification: true;
  enable_endpoint_detection: true;
  max_endpoint_delay_ms: number;
  /** Only present when diarization is requested (the key is absent otherwise). */
  enable_speaker_diarization?: true;
  client_reference_id?: string;
}

export interface BuildStartMessageInput {
  model: string;
  languageHints: readonly string[];
  maxEndpointDelayMs: number;
  clientReferenceId?: string | undefined;
  diarization?: boolean | undefined;
}

export function buildStartMessage(input: BuildStartMessageInput): SonioxStartMessage {
  const message: SonioxStartMessage = {
    model: input.model,
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    num_channels: 1,
    language_hints: [...input.languageHints],
    enable_language_identification: true,
    enable_endpoint_detection: true,
    max_endpoint_delay_ms: input.maxEndpointDelayMs,
  };
  if (input.diarization === true) message.enable_speaker_diarization = true;
  if (input.clientReferenceId) message.client_reference_id = input.clientReferenceId.slice(0, 256);
  return message;
}

/** Control messages (text frames). Ending the stream is an EMPTY text frame, not JSON. */
export const KEEPALIVE_MESSAGE = JSON.stringify({ type: 'keepalive' });
export const FINALIZE_MESSAGE = JSON.stringify({ type: 'finalize' });

/* ------------------------------------------------------------------ */
/* Server -> client                                                    */
/* ------------------------------------------------------------------ */

/** Parse one text frame. Returns null for anything that is not a JSON object. */
export function parseSonioxResponse(raw: string): SonioxResponse | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  return data as SonioxResponse;
}

export function isErrorResponse(r: SonioxResponse): boolean {
  return typeof r.error_code === 'number' || typeof r.error_type === 'string';
}
