import { setMaxListeners } from 'node:events';
import type {
  ErrorInfo,
  Glossary,
  ServerMessageV3 as ServerMessage,
  SpeechServices,
  SttCloseEvent,
  SttFinalEvent,
  SttPartialEvent,
  SttProvider,
  SttStream,
  SttStreamHandlers,
  SttStreamOptions,
  TranslateOptions,
  TranslationRequest,
  TranslationResult,
  Translator,
} from '@p01/shared';
import { BookmarkService } from '../../src/bookmarks/service';
import { parseConfig } from '../../src/config';
import { silentLogger, type Logger } from '../../src/log';
import { Session, type SessionDeps } from '../../src/session/session';
import { FileSessionStore } from '../../src/storage/session-store';
import { makeTmpDir } from './tmp';
import type { ClientSink, SendOptions } from '../../src/session/types';
import { FAKE_MODES, FakeLiveNotes, FakeNotesGenerator, FakeNotesTranslator, createFakeServices } from './fake-services';

export function err(code: ErrorInfo['code'], retryable = false, message = code): Error & ErrorInfo {
  return Object.assign(new Error(message), { code, retryable }) as Error & ErrorInfo;
}

/** Scriptable STT: tests push events through the handlers of the opened stream. */
export class FakeStt implements SttProvider {
  readonly name = 'fake';
  streams: FakeSttStream[] = [];
  openError: Error | null = null;
  openOptions: SttStreamOptions[] = [];

  async openStream(options: SttStreamOptions, handlers: SttStreamHandlers): Promise<SttStream> {
    this.openOptions.push(options);
    if (this.openError) throw this.openError;
    const s = new FakeSttStream(handlers);
    this.streams.push(s);
    return s;
  }

  get current(): FakeSttStream {
    return this.streams[this.streams.length - 1]!;
  }
}

export class FakeSttStream implements SttStream {
  written: Uint8Array[] = [];
  finalizeCalls = 0;
  aborted = false;
  ended = false;
  closed = false;
  /** Events emitted by end() before closing (so tests can simulate trailing finals). */
  onEndEmit: (() => void) | null = null;

  constructor(private readonly handlers: SttStreamHandlers) {}

  write(pcm: Uint8Array): void {
    if (!this.closed) this.written.push(pcm);
  }
  finalize(): void {
    this.finalizeCalls++;
  }
  async end(): Promise<void> {
    this.ended = true;
    this.onEndEmit?.();
    this.close({ reason: 'completed' });
  }
  abort(): void {
    this.aborted = true;
    this.close({ reason: 'completed' });
  }

  /** `speaker` = raw provider label (stream-scoped), only given by diarization tests. */
  partial(text: string, language: SttPartialEvent['language'] = 'tr', startMs = 0, speaker?: string): void {
    this.handlers.onPartial({ text, language, startMs, ...(speaker !== undefined ? { speaker } : {}) });
  }
  final(text: string, language: SttFinalEvent['language'] = 'tr', startMs = 0, endMs = 1000, speaker?: string): void {
    this.handlers.onFinal({ text, language, startMs, endMs, confidence: 0.9, ...(speaker !== undefined ? { speaker } : {}) });
  }
  close(event: SttCloseEvent): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.onClose(event);
  }
  drop(retryable = true): void {
    this.close({ reason: 'error', error: { code: 'STT_STREAM_DROPPED', message: 'dropped', retryable } });
  }
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(e: unknown): void;
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface TranslatorCall {
  request: TranslationRequest;
  options: TranslateOptions;
  result: Deferred<TranslationResult>;
  startedAt: number;
  /** Complete successfully with `[tgt] text` (or custom). */
  succeed(text?: string): void;
  fail(error: unknown): void;
}

/** Translator whose calls stay pending until the test settles them. */
export class ManualTranslator implements Translator {
  readonly model = 'manual-translator';
  calls: TranslatorCall[] = [];

  translate(request: TranslationRequest, options: TranslateOptions = {}): Promise<TranslationResult> {
    const result = deferred<TranslationResult>();
    const call: TranslatorCall = {
      request,
      options,
      result,
      startedAt: Date.now(),
      succeed: (text) =>
        result.resolve({
          segmentId: request.segmentId,
          text: text ?? `[${request.targetLanguage}] ${request.text}`,
          targetLanguage: request.targetLanguage,
          model: this.model,
          latencyMs: Date.now() - call.startedAt,
        }),
      fail: (e) => result.reject(e),
    };
    this.calls.push(call);
    const onAbort = (): void => result.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (options.signal) setMaxListeners(100, options.signal);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = (): void => options.signal?.removeEventListener('abort', onAbort);
    result.promise.then(cleanup, cleanup);
    return result.promise;
  }
}

export class CapturingSink implements ClientSink {
  messages: ServerMessage[] = [];
  /** Indexes into `messages` of the ones sent with `{ v3Only: true }` (a v2 socket would drop them). */
  v3Only = new Set<number>();
  closed: { code: number; reason: string } | null = null;
  send(message: ServerMessage, options?: SendOptions): void {
    if (options?.v3Only === true) this.v3Only.add(this.messages.length);
    this.messages.push(structuredClone(message));
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  ofType<T extends ServerMessage['type']>(type: T): Array<Extract<ServerMessage, { type: T }>> {
    return this.messages.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }
  get types(): string[] {
    return this.messages.map((m) => m.type);
  }
  clear(): void {
    this.messages = [];
    this.v3Only.clear();
  }
}

export interface Harness {
  session: Session;
  sink: CapturingSink;
  stt: FakeStt;
  translator: ManualTranslator;
  notes: FakeNotesGenerator;
  liveNotes: FakeLiveNotes;
  notesTranslator: FakeNotesTranslator;
  services: SpeechServices;
  deps: SessionDeps;
  store: FileSessionStore;
  /** Glossaries the session can read after the meeting; replace an entry to simulate an edit. */
  glossaries: Map<string, Glossary>;
}

export async function openHarness(
  opts: {
    env?: Record<string, string | undefined>;
    config?: Partial<{ sourceLanguage: 'tr' | 'en' | 'de'; targetLanguage: 'tr' | 'en' | 'de'; bidirectional: boolean; diarization: boolean; extraTargetLanguages: Array<'tr' | 'en' | 'de' | 'fr' | 'es'> }>;
    translator?: Translator;
    /** Replace the STT fake (e.g. one that fails the first open). */
    stt?: FakeStt;
    /** Logger of the session (tests that inspect log output). */
    log?: Logger;
    /** Replace the notes fakes (they stay reachable through the harness fields). */
    notes?: FakeNotesGenerator;
    liveNotes?: FakeLiveNotes;
    notesTranslator?: FakeNotesTranslator;
    notesLanguages?: Array<'tr' | 'en' | 'de'>;
    liveNotesClock?: SessionDeps['liveNotesClock'];
    timeouts?: SessionDeps['timeouts'];
    supervisor?: SessionDeps['supervisor'];
    /** A glossary the session starts with (ARCHITECTURE §22.2); later edits go through `Harness.glossaries`. */
    glossary?: Glossary;
    /** Bookmark service with a test clock (ARCHITECTURE §22.4). Default: an in-memory one with the real clock. */
    bookmarks?: BookmarkService;
    /** Post-meeting speaker pass (ARCHITECTURE §17.13); absent like in mock mode. */
    postDiarizer?: SpeechServices['postDiarizer'];
    usage?: SessionDeps['usage'];
    metrics?: SessionDeps['metrics'];
    /** Recording consent set before open (as the session manager does). */
    consent?: Session['consent'];
  } = {},
): Promise<Harness> {
  const stt = opts.stt ?? new FakeStt();
  const translator = new ManualTranslator();
  const notes = opts.notes ?? new FakeNotesGenerator();
  const liveNotes = opts.liveNotes ?? new FakeLiveNotes();
  const notesTranslator = opts.notesTranslator ?? new FakeNotesTranslator();
  const services: SpeechServices = createFakeServices({ stt, translator: opts.translator ?? translator, notes, liveNotes, notesTranslator, modes: FAKE_MODES, ...(opts.postDiarizer ? { postDiarizer: opts.postDiarizer } : {}) });
  const config = parseConfig({ DATA_DIR: makeTmpDir('p01-data-'), ...(opts.env ?? {}) });
  const store = new FileSessionStore(config.dataDir, opts.log ?? silentLogger);
  const glossaries = new Map<string, Glossary>(opts.glossary ? [[opts.glossary.id, opts.glossary]] : []);
  const deps: SessionDeps = { ...(opts.bookmarks ? { bookmarks: opts.bookmarks } : {}), glossaries: { get: (id) => glossaries.get(id) ?? null }, config, services, log: opts.log ?? silentLogger, store, ...(opts.timeouts ? { timeouts: opts.timeouts } : {}), ...(opts.supervisor ? { supervisor: opts.supervisor } : {}), ...(opts.liveNotesClock ? { liveNotesClock: opts.liveNotesClock } : {}), ...(opts.usage ? { usage: opts.usage } : {}), ...(opts.metrics ? { metrics: opts.metrics } : {}) };
  const sink = new CapturingSink();
  const session = new Session(
    { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], ...(opts.glossary ? { glossaryId: opts.glossary.id } : {}), ...(opts.notesLanguages ? { notesLanguages: opts.notesLanguages } : {}), ...opts.config },
    sink,
    deps,
  );
  if (opts.glossary) session.setGlossary(opts.glossary);
  if (opts.consent) session.consent = opts.consent;
  await session.open();
  sink.clear();
  return { session, sink, stt, translator, notes, liveNotes, notesTranslator, services, deps, store, glossaries };
}

/** Let queued microtasks / timers settle. */
export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
