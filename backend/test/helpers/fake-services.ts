import type {
  LiveNotesRequest,
  LiveNotesUpdater,
  MeetingNotes,
  NotesCallOptions,
  NotesGenerator,
  NotesRequest,
  NotesTranslationRequest,
  NotesTranslator,
  ServiceModes,
  SpeechServices,
  SttProvider,
  Translator,
} from '@p01/shared';

export const FAKE_MODES: ServiceModes = {
  stt: { provider: 'fake', mode: 'mock' },
  translator: { model: 'fake-translator', mode: 'mock' },
  notes: { model: 'fake-notes', mode: 'mock' },
  liveNotes: { model: 'fake-live-notes', mode: 'mock', enabled: true },
};

export function fakeNotes(over: Partial<MeetingNotes> & Pick<MeetingNotes, 'sessionId' | 'language'>): MeetingNotes {
  return {
    kind: 'final',
    origin: 'generated',
    translatedFrom: null,
    title: 'Fake',
    overview: 'Fake overview.',
    keyPoints: [],
    decisions: [],
    actionItems: [],
    openQuestions: [],
    coveredSegmentCount: 0,
    generatedAt: '2026-11-20T15:00:00.000Z',
    model: 'fake-notes',
    ...over,
  };
}

/** Counting fakes: tests read `.calls` and swap `.impl` to script behaviour. */
export class FakeNotesGenerator implements NotesGenerator {
  readonly model = 'fake-notes';
  calls: NotesRequest[] = [];
  impl: (req: NotesRequest, options?: NotesCallOptions) => Promise<MeetingNotes> = async (req) =>
    fakeNotes({ sessionId: req.sessionId, language: req.language, coveredSegmentCount: req.segments.length });
  generate(req: NotesRequest, options?: NotesCallOptions): Promise<MeetingNotes> {
    this.calls.push(req);
    return this.impl(req, options);
  }
}

export class FakeLiveNotes implements LiveNotesUpdater {
  readonly model = 'fake-live-notes';
  calls: LiveNotesRequest[] = [];
  impl: (req: LiveNotesRequest, options?: NotesCallOptions) => Promise<MeetingNotes> = async (req) =>
    fakeNotes({ sessionId: req.sessionId, language: req.language, kind: 'live', coveredSegmentCount: req.segments.length, model: this.model });
  update(req: LiveNotesRequest, options?: NotesCallOptions): Promise<MeetingNotes> {
    this.calls.push(req);
    return this.impl(req, options);
  }
}

export class FakeNotesTranslator implements NotesTranslator {
  readonly model = 'fake-notes-translator';
  calls: NotesTranslationRequest[] = [];
  impl: (req: NotesTranslationRequest, options?: NotesCallOptions) => Promise<MeetingNotes> = async (req) => ({
    ...req.notes,
    language: req.targetLanguage,
    origin: 'translated',
    translatedFrom: req.notes.language,
    title: `[${req.targetLanguage}] ${req.notes.title}`,
    model: this.model,
  });
  translateNotes(req: NotesTranslationRequest, options?: NotesCallOptions): Promise<MeetingNotes> {
    this.calls.push(req);
    return this.impl(req, options);
  }
}

/** Minimal services that never touch the network; individual tests override parts. */
export function createFakeServices(overrides: Partial<SpeechServices> = {}): SpeechServices {
  const stt: SttProvider = {
    name: 'fake',
    async openStream() {
      throw new Error('fake stt: openStream not configured for this test');
    },
  };
  const translator: Translator = {
    model: 'fake-translator',
    async translate(req) {
      return {
        segmentId: req.segmentId,
        text: `[${req.targetLanguage}] ${req.text}`,
        targetLanguage: req.targetLanguage,
        model: 'fake-translator',
        latencyMs: 1,
      };
    },
  };
  return {
    stt,
    translator,
    notes: new FakeNotesGenerator(),
    liveNotes: new FakeLiveNotes(),
    notesTranslator: new FakeNotesTranslator(),
    modes: FAKE_MODES,
    ...overrides,
  };
}
