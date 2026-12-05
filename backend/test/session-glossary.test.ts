import { describe, expect, it } from 'vitest';
import type { Glossary } from '@p01/shared';
import { createLogger } from '../src/log';
import type { Clock } from '../src/session/live-notes-scheduler';
import { openHarness, tick, type Harness } from './helpers/fakes';

const GLOSSARY: Glossary = {
  id: '11111111-1111-4111-8111-111111111111',
  ownerId: null,
  name: 'Product',
  entries: [
    { term: 'Ar-Ge', translations: { en: 'R&D', de: 'F&E' } },
    { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'product name' },
    { term: 'sprint', translations: { en: 'sprint' } },
  ],
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
};

class ManualClock implements Clock {
  t = 1_000_000;
  fn: (() => void) | null = null;
  now(): number {
    return this.t;
  }
  setInterval(fn: () => void): unknown {
    this.fn = fn;
    return 1;
  }
  clearInterval(): void {
    this.fn = null;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

const settle = async (h: Harness): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await tick();
    for (const c of h.translator.calls) c.succeed();
  }
};

describe('glossary in the translator request', () => {
  it('a matching sentence carries the hits for its target language; the rest of the request is as before', async () => {
    const h = await openHarness({ glossary: GLOSSARY, config: { extraTargetLanguages: ['de'] } });
    h.stt.current.final('Ar-Ge bütçesi için Minuvo kullanıyoruz.', 'tr', 0, 1000);
    await settle(h);
    const [en, de] = h.translator.calls.map((c) => c.request);
    expect(en!.glossary).toEqual([
      { term: 'Minuvo', doNotTranslate: true, note: 'product name' },
      { term: 'Ar-Ge', translation: 'R&D' },
    ]);
    // German has no entry for Minuvo's translation, but "keep" applies to every language.
    expect(de!.glossary).toEqual([
      { term: 'Minuvo', doNotTranslate: true, note: 'product name' },
      { term: 'Ar-Ge', translation: 'F&E' },
    ]);
  });

  it('nothing matches: the request has no glossary key at all (byte-identical to a session without a glossary)', async () => {
    const withGlossary = await openHarness({ glossary: GLOSSARY });
    const without = await openHarness();
    for (const h of [withGlossary, without]) {
      h.stt.current.final('Merhaba dünya.', 'tr', 0, 1000);
      h.stt.current.final('Toplantı başlıyor.', 'tr', 1000, 2000);
      await settle(h);
    }
    const bytes = (h: Harness) => JSON.stringify(h.translator.calls.map((c) => c.request));
    expect(bytes(withGlossary)).toBe(bytes(without));
    expect(bytes(withGlossary)).not.toContain('glossary');
  });

  it('a term in a context line (the previous sentence) is passed too', async () => {
    const h = await openHarness({ glossary: GLOSSARY });
    h.stt.current.final('Ar-Ge toplantısı başladı.', 'tr', 0, 1000);
    await settle(h);
    h.stt.current.final('Bütçe artıyor.', 'tr', 1000, 2000);
    await settle(h);
    expect(h.translator.calls[1]!.request.glossary).toEqual([{ term: 'Ar-Ge', translation: 'R&D' }]);
  });

  it('config.glossaryId is part of the session config and the started snapshot', async () => {
    const h = await openHarness({ glossary: GLOSSARY });
    expect(h.session.config.glossaryId).toBe(GLOSSARY.id);
  });
});

describe('glossary terms for the speech service', () => {
  it('the stream options carry the terms of the glossary (original spelling, glossary order)', async () => {
    const h = await openHarness({ glossary: GLOSSARY });
    expect(h.stt.openOptions[0]!.terms).toEqual(['Ar-Ge', 'Minuvo', 'sprint']);
  });

  it('without a glossary the options have no terms key at all', async () => {
    const h = await openHarness();
    expect('terms' in h.stt.openOptions[0]!).toBe(false);
  });
});

describe('glossary in the notes calls', () => {
  async function ended(h: Harness): Promise<void> {
    h.stt.current.final('Ar-Ge bütçesi için Minuvo kullanıyoruz.', 'tr', 0, 1000);
    await settle(h);
    await h.session.end('user');
    await h.session.settled();
  }

  it('final notes get the hits of the transcript in the notes language; the translation gets those of the notes', async () => {
    const h = await openHarness({ glossary: GLOSSARY, notesLanguages: ['en', 'de'], config: { extraTargetLanguages: ['de'] } });
    h.notes.impl = async (req) => ({
      sessionId: req.sessionId, language: req.language, kind: 'final', origin: 'generated', translatedFrom: null, title: 'Plan', overview: 'Budget for Ar-Ge.',
      keyPoints: [], decisions: [], actionItems: [], openQuestions: [], coveredSegmentCount: 1, generatedAt: '2026-11-20T15:00:00.000Z', model: 'm',
    });
    await ended(h);
    expect(h.notes.calls[0]!.glossary).toEqual([
      { term: 'Minuvo', doNotTranslate: true, note: 'product name' },
      { term: 'Ar-Ge', translation: 'R&D' },
    ]);
    expect(h.notesTranslator.calls[0]!.targetLanguage).toBe('de');
    expect(h.notesTranslator.calls[0]!.glossary).toEqual([{ term: 'Ar-Ge', translation: 'F&E' }]);
  });

  it('notes written after the meeting read the glossary as it is then (an edit applies, a deletion drops it)', async () => {
    const h = await openHarness({ glossary: GLOSSARY, notesLanguages: ['en'] });
    await ended(h);
    h.glossaries.set(GLOSSARY.id, { ...GLOSSARY, updatedAt: '2026-11-21T10:00:00.000Z', entries: [{ term: 'Ar-Ge', translations: { en: 'Research & Development' } }] });
    h.session.regenerateNotes();
    await h.session.settled();
    expect(h.notes.calls.at(-1)!.glossary).toEqual([{ term: 'Ar-Ge', translation: 'Research & Development' }]);
    h.glossaries.delete(GLOSSARY.id);
    h.session.regenerateNotes();
    await h.session.settled();
    expect('glossary' in h.notes.calls.at(-1)!).toBe(false);
  });

  it("someone else's glossary is never used after the meeting", async () => {
    const h = await openHarness({ glossary: GLOSSARY, notesLanguages: ['en'] });
    h.session.ownerId = 'user-a';
    await ended(h);
    h.glossaries.set(GLOSSARY.id, { ...GLOSSARY, ownerId: 'user-b', updatedAt: '2026-11-21T10:00:00.000Z' });
    h.session.regenerateNotes();
    await h.session.settled();
    expect('glossary' in h.notes.calls.at(-1)!).toBe(false);
  });

  it('live notes use the snapshot taken at start', async () => {
    const clock = new ManualClock();
    const h = await openHarness({
      glossary: GLOSSARY,
      notesLanguages: ['en'],
      env: { LIVE_NOTES_MIN_NEW_SEGMENTS: '1', LIVE_NOTES_INTERVAL_MS: '1000' },
      liveNotesClock: clock,
    });
    h.stt.current.final('Ar-Ge bütçesi artıyor.', 'tr', 0, 1000);
    await settle(h);
    clock.advance(2000);
    await clock.fn!();
    await h.session.liveScheduler!.settled();
    expect(h.liveNotes.calls).toHaveLength(1);
    expect(h.liveNotes.calls[0]!.glossary).toEqual([{ term: 'Ar-Ge', translation: 'R&D' }]);
  });
});

describe('glossary content is never logged at info or above', () => {
  it('a whole meeting with matches, notes and an edit leaves no term, translation or note in the log', async () => {
    const lines: string[] = [];
    const secret: Glossary = {
      ...GLOSSARY,
      entries: [{ term: 'Zorbatron', translations: { en: 'Zorbatron-EN' }, note: 'confidential-note-xyz' }, { term: 'Quuxify', translations: {}, doNotTranslate: true }],
    };
    const h = await openHarness({ glossary: secret, notesLanguages: ['en'], log: createLogger({ level: 'info', sink: (l) => lines.push(l) }) });
    h.stt.current.final('Zorbatron ve Quuxify toplantısı.', 'tr', 0, 1000);
    await settle(h);
    await h.session.end('user');
    await h.session.settled();
    h.session.regenerateNotes();
    await h.session.settled();
    const log = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const word of ['Zorbatron', 'Quuxify', 'confidential-note-xyz']) expect(log).not.toContain(word);
  });
});
