import WebSocket from 'ws';
import type { SttProvider, SttStream, SttStreamHandlers, SttStreamOptions } from '@p01/shared';
import { SpeechError } from '../../errors';
import { DEFAULTS } from '../../env';
import { mapSonioxStatus, sanitizeMessage } from './errors';
import { buildStartMessage } from './messages';
import type { SonioxResponse } from './messages';
import { SonioxStream } from './stream';

export interface SonioxProviderOptions {
  apiKey: string;
  model?: string;
  wsUrl?: string;
  /** Idle time before a keepalive is sent. Default 10 s (Soniox requires one every 20 s). */
  keepaliveIdleMs?: number;
  keepaliveCheckMs?: number;
  /** WebSocket handshake timeout. Default 10 s. */
  connectTimeoutMs?: number;
  /** Wait after the start message for an immediate rejection (bad key etc.). Default 250 ms. */
  openSettleMs?: number;
  /** end(): max wait for `finished`. Default 5 s. */
  endTimeoutMs?: number;
  /** Soniox `endpoint_sensitivity` (-1..1). Absent = not sent (start message unchanged). */
  endpointSensitivity?: number | undefined;
  /** Soniox `endpoint_latency_adjustment_level` (0..3). Absent = not sent (start message unchanged). */
  endpointLatencyLevel?: number | undefined;
  /** Assembler short-turn pause (STT_TURN_GAP_MS); 0 = rule off. Absent = DEFAULT_TURN_GAP_MS. */
  turnGapMs?: number | undefined;
  /**
   * Debug tap: called with every parsed server message before the assembler sees it. Used only by
   * the diarization eval script; never wired by `createSpeechServices`, never logs.
   */
  onRawResponse?: (response: SonioxResponse) => void;
}

/**
 * Soniox real-time STT over a raw WebSocket (`ws`). The key is sent only in the
 * `Authorization: Bearer` header and is never logged or included in error messages.
 */
export class SonioxSttProvider implements SttProvider {
  readonly name = 'soniox';
  readonly #apiKey: string;
  private readonly model: string;
  private readonly wsUrl: string;
  private readonly keepaliveIdleMs: number;
  private readonly keepaliveCheckMs: number;
  private readonly connectTimeoutMs: number;
  private readonly openSettleMs: number;
  private readonly endTimeoutMs: number;
  private readonly onRawResponse: ((response: SonioxResponse) => void) | undefined;
  private readonly endpointSensitivity: number | undefined;
  private readonly endpointLatencyLevel: number | undefined;
  private readonly turnGapMs: number | undefined;

  constructor(options: SonioxProviderOptions) {
    if (!options.apiKey) throw new SpeechError('STT_AUTH_FAILED', 'Soniox API key is missing', { retryable: false });
    this.#apiKey = options.apiKey;
    this.model = options.model ?? DEFAULTS.sonioxModel;
    this.wsUrl = options.wsUrl ?? DEFAULTS.sonioxWsUrl;
    this.keepaliveIdleMs = options.keepaliveIdleMs ?? 10_000;
    this.keepaliveCheckMs = options.keepaliveCheckMs ?? Math.max(10, Math.min(1000, Math.floor(this.keepaliveIdleMs / 4)));
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.openSettleMs = options.openSettleMs ?? 250;
    this.endTimeoutMs = options.endTimeoutMs ?? 5000;
    this.onRawResponse = options.onRawResponse;
    this.endpointSensitivity = options.endpointSensitivity;
    this.endpointLatencyLevel = options.endpointLatencyLevel;
    this.turnGapMs = options.turnGapMs;
  }

  /** Never expose the key via util.inspect / JSON.stringify. */
  toJSON(): Record<string, unknown> {
    return { name: this.name, model: this.model };
  }

  openStream(options: SttStreamOptions, handlers: SttStreamHandlers): Promise<SttStream> {
    const secrets = [this.#apiKey];
    return new Promise<SttStream>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.wsUrl, {
          headers: { Authorization: `Bearer ${this.#apiKey}` },
          handshakeTimeout: this.connectTimeoutMs,
          perMessageDeflate: false,
        });
      } catch (err) {
        reject(new SpeechError('STT_UNAVAILABLE', `Cannot connect to the speech service: ${sanitizeMessage(String((err as Error).message), secrets)}`));
        return;
      }

      const fail = (error: SpeechError): void => {
        if (settled) return;
        settled = true;
        ws.off('open', onOpen);
        ws.off('error', onError);
        ws.off('unexpected-response', onUnexpected);
        ws.on('error', () => undefined); // swallow the late error emitted by terminate()
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        reject(error);
      };

      const onError = (err: Error): void => {
        fail(new SpeechError('STT_UNAVAILABLE', `Cannot connect to the speech service: ${sanitizeMessage(err.message, secrets)}`, { retryable: true }));
      };
      const onUnexpected = (_req: unknown, res: { statusCode?: number; resume(): void }): void => {
        res.resume();
        const info = mapSonioxStatus(res.statusCode, '');
        // A 5xx during the handshake means "can't connect", which is how the contract names it.
        const code = info.code === 'STT_STREAM_DROPPED' ? 'STT_UNAVAILABLE' : info.code;
        fail(new SpeechError(code, info.message, { retryable: info.retryable, ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}) }));
      };
      const onOpen = (): void => {
        if (settled) return;
        ws.off('open', onOpen);
        ws.off('error', onError);
        ws.off('unexpected-response', onUnexpected);
        const stream = new SonioxStream(ws, handlers, {
          keepaliveIdleMs: this.keepaliveIdleMs,
          keepaliveCheckMs: this.keepaliveCheckMs,
          endTimeoutMs: this.endTimeoutMs,
          secrets,
          ...(this.onRawResponse ? { onRawResponse: this.onRawResponse } : {}),
          ...(this.turnGapMs !== undefined ? { assembler: { turnGapMs: this.turnGapMs } } : {}),
        });
        const start = buildStartMessage({
          model: this.model,
          languageHints: options.languageHints,
          maxEndpointDelayMs: options.maxEndpointDelayMs,
          endpointSensitivity: this.endpointSensitivity,
          endpointLatencyLevel: this.endpointLatencyLevel,
          clientReferenceId: options.clientReferenceId,
          diarization: options.diarization,
          terms: options.terms,
        });
        ws.send(JSON.stringify(start), (err) => {
          if (err) stream.abort();
        });
        stream.whenReady(this.openSettleMs).then(
          () => {
            settled = true;
            resolve(stream);
          },
          (e: unknown) => {
            settled = true;
            reject(e);
          },
        );
      };

      ws.once('open', onOpen);
      ws.once('error', onError);
      ws.once('unexpected-response', onUnexpected);
    });
  }
}
