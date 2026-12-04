import type { SpeechServices, TranslateOptions, TranslationRequest, TranslationResult, Translator } from '@p01/shared';
import { startApp, type RunningApp } from '../../src/app';
import { silentLogger, type Logger } from '../../src/log';
import type { UsagePrices } from '../../src/usage/prices';
import { signup, type Account } from './auth';
import { FAKE_MODES, FakeLiveNotes, FakeNotesGenerator, FakeNotesTranslator, createFakeServices, fakeNotes } from './fake-services';
import { CapturingSink, FakeStt, tick } from './fakes';
import { makeTmpDir } from './tmp';

export const T_START = Date.UTC(2026, 11, 4, 22, 0, 0);

/** Prices large enough that a few calls reach a small daily limit; fake models are "real" (priced) here. */
export const TEST_PRICES: UsagePrices = {
  sttUsdPerHour: { 'stt-rt-v6': 3.6 }, // 1 micro-USD per ms of audio
  llm: {
    'fake-translator': { inUsdPerMTok: 1000, outUsdPerMTok: 2000 },
    'fake-notes': { inUsdPerMTok: 1000, outUsdPerMTok: 2000 },
    'fake-live-notes': { inUsdPerMTok: 1000, outUsdPerMTok: 2000 },
    'fake-notes-translator': { inUsdPerMTok: 1000, outUsdPerMTok: 2000 },
  },
};

/** Translator that counts calls and optionally reports token usage like the real one will (TranslateOptions.onUsage). */
export class CountingTranslator implements Translator {
  readonly model = 'fake-translator';
  calls = 0;
  reportUsage: { inputTokens: number; outputTokens: number } | null = null;
  async translate(req: TranslationRequest, options: TranslateOptions = {}): Promise<TranslationResult> {
    this.calls++;
    if (this.reportUsage) options.onUsage?.(this.reportUsage);
    return { segmentId: req.segmentId, text: `[${req.targetLanguage}] ${req.text}`, targetLanguage: req.targetLanguage, model: this.model, latencyMs: 1 };
  }
}

export interface UsageApp {
  app: RunningApp;
  stt: FakeStt;
  translator: CountingTranslator;
  notes: FakeNotesGenerator;
  clock: { v: number; now(): number };
  accounts: Record<string, Account>;
  dataDir: string;
}

const STT_IN = { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] } as const;
export const startInput = (extra: Record<string, unknown> = {}) => ({ ...STT_IN, ...extra }) as never;

/**
 * App with counting fakes on a fake UTC clock. `real` marks the services as real so prices apply.
 * Accounts (ana, bob) exist in the database so usage rows may reference them.
 */
export async function bootUsage(
  opts: { env?: Record<string, string>; real?: boolean; clockStart?: number; dataDir?: string; logger?: Logger; accounts?: boolean; services?: Partial<SpeechServices> } = {},
): Promise<UsageApp> {
  const stt = new FakeStt();
  const translator = new CountingTranslator();
  const notes = new FakeNotesGenerator();
  notes.impl = async (req, options) => {
    options?.onUsage?.({ inputTokens: 100, outputTokens: 10 });
    return fakeNotes({ sessionId: req.sessionId, language: req.language, coveredSegmentCount: req.segments.length });
  };
  const modeOf = <T extends { mode: 'real' | 'mock' }>(m: T): T => ({ ...m, mode: opts.real ? 'real' : 'mock' });
  const services: SpeechServices = createFakeServices({
    stt,
    translator,
    notes,
    liveNotes: new FakeLiveNotes(),
    notesTranslator: new FakeNotesTranslator(),
    modes: { stt: modeOf(FAKE_MODES.stt), translator: modeOf(FAKE_MODES.translator), notes: modeOf(FAKE_MODES.notes), liveNotes: { ...modeOf(FAKE_MODES.liveNotes), enabled: false } },
    ...(opts.services ?? {}),
  });
  const clock = { v: opts.clockStart ?? T_START, now() { return this.v; } };
  const dataDir = opts.dataDir ?? makeTmpDir('p01-usage-');
  const app = await startApp({
    env: { PORT: '0', HOST: '127.0.0.1', MOCK_MODE: 'true', LIVE_NOTES: 'false', DATA_DIR: dataDir, ...(opts.env ?? {}) },
    services,
    logger: opts.logger ?? silentLogger,
    usageClock: { now: () => clock.v },
    usagePrices: TEST_PRICES,
  });
  const accounts: Record<string, Account> = {};
  if (opts.accounts !== false) {
    accounts.ana = await signup(app.url, 'Ana', 'ana@example.com');
    accounts.bob = await signup(app.url, 'Bob', 'bob@example.com');
  }
  return { app, stt, translator, notes, clock, accounts, dataDir };
}

/** Starts a session through the manager (no WebSocket). */
export async function startSession(h: UsageApp, owner: Account | null, extra: Record<string, unknown> = {}) {
  const sink = new CapturingSink();
  const session = await h.app.context.sessions.start(startInput(extra), sink, owner?.user.id ?? null);
  return { session, sink };
}

/** Speaks one sentence and waits for its translation to arrive. */
export async function speak(h: UsageApp, sink: CapturingSink, text = 'Merhaba dunya', endMs = 1000, streamIndex = h.stt.streams.length - 1): Promise<void> {
  const before = sink.ofType('translation.final').length;
  h.stt.streams[streamIndex]!.final(text, 'tr', 0, endMs);
  for (let i = 0; i < 50 && sink.ofType('translation.final').length === before; i++) await tick(5);
}

/** `ms` of audio as one frame (16 kHz, 16-bit mono = 32 bytes per ms). */
export const audio = (ms: number): Uint8Array => new Uint8Array(ms * 32);
