import { openAsBlob } from 'node:fs';
import type { PostDiarizationRequest, PostDiarizationResult, PostDiarizationToken, PostDiarizeOptions, PostDiarizer } from '@p01/shared';
import { SpeechError } from '../../errors';
import { mapSonioxStatus, sanitizeMessage } from './errors';

/*
 * Post-meeting speaker pass with the Soniox async (file) API (ARCHITECTURE §17.13, DECISIONS §7.7).
 * Checked 2026-12-17 against https://docs.soniox.com:
 *   POST   /v1/files                                   multipart field "file"            -> 201 { id }
 *   POST   /v1/transcriptions                          JSON { model, file_id, ... }      -> 201 { id, status }
 *   GET    /v1/transcriptions/{id}                     status queued|processing|completed|error
 *   GET    /v1/transcriptions/{id}/transcript          { tokens: [{ text, start_ms, end_ms, speaker?, ... }] }
 *   DELETE /v1/transcriptions/{id}, DELETE /v1/files/{id}  -> 204
 * Auth: "Authorization: Bearer <key>". Raw PCM is not a listed input format, so the PCM file gets a WAV header.
 */

export const DEFAULT_ASYNC_MODEL = 'stt-async-v6';
export const DEFAULT_API_URL = 'https://api.soniox.com';
export const DEFAULT_POLL_MS = 2000;
/** Per-request limit for the small JSON calls (the upload has no own limit: the caller's signal bounds it). */
const REQUEST_TIMEOUT_MS = 30_000;
/** Cleanup calls run after an abort too, so they get their own short limit. */
const CLEANUP_TIMEOUT_MS = 10_000;
/** Retries of a status / transcript read on 429, 5xx or a network error. */
const READ_RETRIES = 2;
const MAX_LABEL_LENGTH = 16;

/** WAV header for PCM s16le, 16 kHz, mono with `dataBytes` of samples. */
export function wavHeader(dataBytes: number, sampleRate = 16_000, channels = 1): Buffer {
  const h = Buffer.alloc(44);
  const blockAlign = channels * 2;
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16); // PCM fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * blockAlign, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

export interface SonioxAsyncOptions {
  apiKey: string;
  model?: string;
  apiUrl?: string;
  pollMs?: number;
  /** Tests: fake HTTP. */
  fetch?: typeof fetch;
  /** Tests: file reader (default: `fs.openAsBlob`, which streams from disk). */
  openFile?: (path: string) => Promise<Blob>;
  /** Tests: sleep between polls. */
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

interface TranscriptionJson {
  id?: unknown;
  status?: unknown;
  error_type?: unknown;
  error_message?: unknown;
  audio_duration_ms?: unknown;
}

interface TokenJson {
  start_ms?: unknown;
  end_ms?: unknown;
  speaker?: unknown;
  translation_status?: unknown;
}

function abortError(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function defaultSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Only labelled, well-formed tokens (text is dropped on purpose), sorted by start. */
export function parseTokens(raw: unknown): PostDiarizationToken[] {
  const list = typeof raw === 'object' && raw !== null && Array.isArray((raw as { tokens?: unknown }).tokens) ? (raw as { tokens: unknown[] }).tokens : [];
  const out: PostDiarizationToken[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue;
    const t = entry as TokenJson;
    if (t.translation_status === 'translation') continue; // translated tokens have no audio of their own
    const speaker = typeof t.speaker === 'string' ? t.speaker : typeof t.speaker === 'number' ? String(t.speaker) : null;
    if (speaker === null || speaker === '' || speaker.length > MAX_LABEL_LENGTH) continue;
    if (typeof t.start_ms !== 'number' || typeof t.end_ms !== 'number' || !Number.isFinite(t.start_ms) || !Number.isFinite(t.end_ms)) continue;
    if (t.end_ms < t.start_ms || t.start_ms < 0) continue;
    out.push({ startMs: t.start_ms, endMs: t.end_ms, speaker });
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * {@link PostDiarizer} for Soniox. Uploads the session audio as WAV, creates a transcription with speaker
 * diarization, polls until it is done, reads the tokens and deletes the transcription and the file again (always,
 * also after an error or an abort; a failed delete is left to Soniox's 30-day expiry). Never logs; error messages are
 * sanitized and never contain the key.
 */
export class SonioxAsyncDiarizer implements PostDiarizer {
  readonly provider = 'soniox';
  readonly model: string;
  private readonly apiUrl: string;
  private readonly pollMs: number;
  private readonly http: typeof fetch;
  private readonly openFile: (path: string) => Promise<Blob>;
  private readonly sleep: (ms: number, signal: AbortSignal | undefined) => Promise<void>;

  constructor(private readonly options: SonioxAsyncOptions) {
    this.model = options.model ?? DEFAULT_ASYNC_MODEL;
    this.apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    // The key and the meeting audio never travel in clear text.
    if (!/^https:\/\//i.test(this.apiUrl)) throw new Error('SONIOX_API_URL must be an https:// URL.');
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.http = options.fetch ?? fetch;
    this.openFile = options.openFile ?? ((path) => openAsBlob(path));
    this.sleep = options.sleep ?? defaultSleep;
  }

  async diarize(request: PostDiarizationRequest, opts: PostDiarizeOptions = {}): Promise<PostDiarizationResult> {
    const signal = opts.signal;
    let fileId: string | null = null;
    let transcriptionId: string | null = null;
    try {
      if (signal?.aborted) throw abortError(signal);
      const pcm = await this.openFile(request.audioPath);
      const wav = new Blob([wavHeader(pcm.size), pcm], { type: 'audio/wav' });
      const form = new FormData();
      form.append('file', wav, 'meeting.wav');
      if (request.clientReferenceId) form.append('client_reference_id', request.clientReferenceId);
      const file = (await this.call('POST', '/v1/files', { body: form, signal, timeout: false })) as { id?: unknown };
      fileId = typeof file.id === 'string' ? file.id : null;
      if (fileId === null) throw new SpeechError('STT_UNAVAILABLE', 'Speech service returned no file id.', { retryable: true });
      try {
        opts.onUploaded?.(); // the caller deletes its local copy now
      } catch {
        /* the caller's problem; the transcription goes on */
      }

      const created = (await this.call('POST', '/v1/transcriptions', {
        json: {
          model: this.model,
          file_id: fileId,
          enable_speaker_diarization: true,
          ...(request.languageHints.length > 0 ? { language_hints: request.languageHints } : {}),
          ...(request.clientReferenceId ? { client_reference_id: request.clientReferenceId } : {}),
        },
        signal,
      })) as TranscriptionJson;
      transcriptionId = typeof created.id === 'string' ? created.id : null;
      if (transcriptionId === null) throw new SpeechError('STT_UNAVAILABLE', 'Speech service returned no transcription id.', { retryable: true });

      let state = created;
      while (state.status !== 'completed') {
        if (state.status === 'error') {
          const detail = sanitizeMessage([state.error_type, state.error_message].filter((x) => typeof x === 'string').join(' - '), [this.options.apiKey]);
          throw new SpeechError('STT_BAD_REQUEST', `Speech service could not transcribe the recording${detail ? `: ${detail}` : ''}`, { retryable: false });
        }
        await this.sleep(this.pollMs, signal);
        state = (await this.read(`/v1/transcriptions/${encodeURIComponent(transcriptionId)}`, signal)) as TranscriptionJson;
      }
      const transcript = await this.read(`/v1/transcriptions/${encodeURIComponent(transcriptionId)}/transcript`, signal);
      const audioMs = typeof state.audio_duration_ms === 'number' && Number.isFinite(state.audio_duration_ms) ? state.audio_duration_ms : null;
      return { tokens: parseTokens(transcript), audioMs };
    } finally {
      // Delete what we created, in this order (a transcription references its file). Never throws.
      if (transcriptionId !== null) await this.cleanup(`/v1/transcriptions/${encodeURIComponent(transcriptionId)}`);
      if (fileId !== null) await this.cleanup(`/v1/files/${encodeURIComponent(fileId)}`);
    }
  }

  /** GET with up to READ_RETRIES retries on a retryable error (429, 5xx, network): polling must not fail on a blip. */
  private async read(path: string, signal: AbortSignal | undefined): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.call('GET', path, { signal });
      } catch (err) {
        if (signal?.aborted || attempt >= READ_RETRIES || !(err instanceof SpeechError) || !err.retryable) throw err;
        await this.sleep(Math.max(err.retryAfterMs ?? 0, this.pollMs), signal);
      }
    }
  }

  private async cleanup(path: string): Promise<void> {
    try {
      await this.call('DELETE', path, { signal: AbortSignal.timeout(CLEANUP_TIMEOUT_MS) });
    } catch {
      /* best effort: Soniox deletes files and transcriptions after 30 days */
    }
  }

  private async call(
    method: string,
    path: string,
    o: { json?: unknown; body?: FormData; signal?: AbortSignal | undefined; timeout?: boolean },
  ): Promise<unknown> {
    const signals = [o.signal, o.timeout === false ? undefined : AbortSignal.timeout(REQUEST_TIMEOUT_MS)].filter((s): s is AbortSignal => s !== undefined);
    const headers: Record<string, string> = { Authorization: `Bearer ${this.options.apiKey}` };
    if (o.json !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.http(`${this.apiUrl}${path}`, {
        method,
        headers,
        ...(o.json !== undefined ? { body: JSON.stringify(o.json) } : o.body ? { body: o.body } : {}),
        ...(signals.length > 0 ? { signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) } : {}),
      });
    } catch (err) {
      if (o.signal?.aborted) throw abortError(o.signal);
      throw new SpeechError('STT_UNAVAILABLE', 'Could not reach the speech service.', { retryable: true, cause: err });
    }
    if (res.status === 204) return {};
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      let detail = '';
      try {
        const j = JSON.parse(text) as { error_type?: unknown; message?: unknown; error_message?: unknown };
        detail = [j.error_type, j.message ?? j.error_message].filter((x) => typeof x === 'string').join(' - ');
      } catch {
        /* not JSON */
      }
      const info = mapSonioxStatus(res.status, sanitizeMessage(detail, [this.options.apiKey]));
      // Async calls never "drop a stream": a 5xx is the service being unavailable.
      const dropped = info.code === 'STT_STREAM_DROPPED';
      const message = dropped ? `Speech service error (HTTP ${res.status})` : info.message;
      throw new SpeechError(dropped ? 'STT_UNAVAILABLE' : info.code, message, { retryable: info.retryable, ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}) });
    }
    try {
      return text === '' ? {} : (JSON.parse(text) as unknown);
    } catch {
      throw new SpeechError('STT_UNAVAILABLE', 'Speech service returned an unreadable response.', { retryable: true });
    }
  }
}
