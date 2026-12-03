import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MeetingNotes, Speaker, TranscriptSegment } from '@p01/shared';
import { escapeMarkdown } from '../src/export/format';
import { ownerName, renderNotesDocument, selectNotes } from '../src/export/notes-md';
import { attributeSegments, resolveNotesSpeakers, speakerIndex } from '../src/speakers/resolve';
import { renderTranscriptMarkdown } from '../src/export/transcript-md';
import { renderTranscriptText } from '../src/export/transcript-txt';
import { SpeakerRegistry } from '../src/speakers/registry';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const UTC = { timeZone: 'UTC' };
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);
/** Run with UPDATE_GOLDEN=1 to (re)write the golden files of this suite; review the diff before committing. */
const golden = (name: string, actual: string): string => {
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(fixture(name), actual, 'utf8');
  return readFileSync(fixture(name), 'utf8');
};

/** Three diarization speakers (spk-1..3) in a registry, so renames and merges go through the real rules. */
function registry(): SpeakerRegistry {
  const reg = new SpeakerRegistry();
  for (const raw of ['1', '2', '3']) reg.bindFinal(0, raw);
  return reg;
}

/** Segments 1..6 of the sample session: speakers 1, 2, none, 3, 1, none (mixed with / without speaker). */
const SPEAKER_OF: Array<string | undefined> = ['spk-1', 'spk-2', undefined, 'spk-3', 'spk-1', undefined];
const withSpeakers = (reg: SpeakerRegistry, segments?: TranscriptSegment[]): ReturnType<typeof sampleView> => {
  const base = sampleView();
  return sampleView({
    segments: (segments ?? base.segments).map((s, i) => (SPEAKER_OF[i] ? { ...s, speakerId: SPEAKER_OF[i]! } : s)),
    speakers: reg.list(),
    speakersRevision: reg.revision,
  });
};

/** Notes with speaker ids; owners are the generation-time names. */
function speakerNotes(base: MeetingNotes): MeetingNotes {
  return {
    ...base,
    keyPoints: [{ ...base.keyPoints[0]!, speakerIds: ['spk-1', 'spk-2'] }, base.keyPoints[1]!],
    decisions: [{ ...base.decisions[0]!, speakerIds: ['spk-3', 'spk-2'] }],
    actionItems: [
      { ...base.actionItems[0]!, ownerSpeakerId: 'spk-1' },
      { ...base.actionItems[1]!, ownerSpeakerId: 'spk-3' },
    ],
    openQuestions: [{ ...base.openQuestions[0]!, speakerIds: ['spk-99'] }], // unknown id: shows no speaker
  };
}
const withNotes = (view: ReturnType<typeof sampleView>) => ({
  ...view,
  notes: structuredClone(READY_INFO),
  finalNotes: [speakerNotes(SAMPLE_NOTES_TR), speakerNotes(SAMPLE_NOTES_EN)],
});

describe('exports with speakers: golden files', () => {
  it('automatic names (Speaker N), a segment without a speaker keeps the old line format', () => {
    const view = withSpeakers(registry());
    expect(renderTranscriptMarkdown(view, UTC)).toBe(golden('transcript-speakers-auto.md', renderTranscriptMarkdown(view, UTC)));
  });

  it('after a rename', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe');
    reg.rename('spk-2', 'Mehmet');
    const view = withSpeakers(reg);
    expect(renderTranscriptMarkdown(view, UTC)).toBe(golden('transcript-speakers-renamed.md', renderTranscriptMarkdown(view, UTC)));
    expect(renderTranscriptText(view, UTC)).toBe(golden('transcript-speakers-renamed.txt', renderTranscriptText(view, UTC)));
  });

  it('after a merge the merged speaker shows the name of its root and the header lists roots only', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe');
    reg.rename('spk-2', 'Mehmet');
    reg.merge(['spk-3'], 'spk-2');
    const view = withSpeakers(reg);
    expect(renderTranscriptMarkdown(view, UTC)).toBe(golden('transcript-speakers-merged.md', renderTranscriptMarkdown(view, UTC)));
  });

  it('notes.md: item speakers and owners show CURRENT names (owner renamed after the notes were generated)', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe'); // the notes say owner "Ahmet" for spk-1; the current name wins
    reg.rename('spk-2', 'Mehmet');
    reg.merge(['spk-3'], 'spk-2'); // decisions listed spk-3 and spk-2: one name after the merge
    const view = withNotes(withSpeakers(reg));
    const out = renderNotesDocument(view, selectNotes(view, 'all')!, UTC);
    expect(out).toBe(golden('notes-speakers.md', out));
  });

  it('transcript.md and transcript.txt carry the same names inside their notes blocks', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe');
    reg.rename('spk-2', 'Mehmet');
    const view = withNotes(withSpeakers(reg));
    expect(renderTranscriptMarkdown(view, UTC)).toBe(golden('transcript-speakers-notes.md', renderTranscriptMarkdown(view, UTC)));
    expect(renderTranscriptText(view, UTC)).toBe(golden('transcript-speakers-notes.txt', renderTranscriptText(view, UTC)));
  });
});

describe('exports with speakers: rules', () => {
  it('no speakers: byte-identical to a view that never had the fields (header, lines, notes)', () => {
    const plain = sampleView();
    const withEmpty = sampleView({ speakers: [], speakersRevision: 7 });
    expect(renderTranscriptMarkdown(withEmpty, UTC)).toBe(renderTranscriptMarkdown(plain, UTC));
    expect(renderTranscriptText(withEmpty, UTC)).toBe(renderTranscriptText(plain, UTC));
    expect(renderTranscriptMarkdown(plain, UTC)).not.toContain('Speakers');
    expect(renderTranscriptText(plain, UTC)).not.toContain('Speakers');
  });

  it('a speaker list without any segment referencing it adds no header line and no prefixes', () => {
    const reg = registry();
    const unused = sampleView({ speakers: reg.list() });
    expect(renderTranscriptMarkdown(unused, UTC)).toBe(renderTranscriptMarkdown(sampleView(), UTC));
    expect(renderTranscriptText(unused, UTC)).toBe(renderTranscriptText(sampleView(), UTC));
  });

  it('header lists active speakers in ordinal order, only those that spoke', () => {
    const reg = registry();
    reg.rename('spk-3', 'Zeynep');
    const view = sampleView({
      segments: sampleView().segments.map((s, i) => (i === 0 ? { ...s, speakerId: 'spk-3' } : i === 1 ? { ...s, speakerId: 'spk-1' } : s)),
      speakers: reg.list(),
    });
    expect(renderTranscriptMarkdown(view, UTC)).toContain('- Speakers: Speaker 1, Zeynep\n');
    expect(renderTranscriptText(view, UTC)).toContain('\nSpeakers: Speaker 1, Zeynep\n');
  });

  it('plain text: the translation line keeps the indentation of the timestamp, not of the name', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe');
    const txt = renderTranscriptText(withSpeakers(reg), UTC);
    expect(txt).toContain('[00:00:05] Ayşe (tr) Merhaba, herkese günaydın.\n           (en) Hello, good morning everyone.');
  });

  it('Markdown escaping of names: backslash before backslash, *, _, `, [, ], <, >, |', () => {
    expect(escapeMarkdown('a\\b*c_d`e[f]g<h>i|j')).toBe('a\\\\b\\*c\\_d\\`e\\[f\\]g\\<h\\>i\\|j');
    expect(escapeMarkdown('Ayşe Yılmaz (PM) #1 & Co.')).toBe('Ayşe Yılmaz (PM) #1 & Co.');
    expect(escapeMarkdown('~~strike~~')).toBe('\\~\\~strike\\~\\~');
    // bare URLs must not auto-link
    expect(escapeMarkdown('http://evil.example/x')).toBe('http\\://evil.example/x');
    expect(escapeMarkdown('HTTPS://evil.example')).toBe('HTTPS\\://evil.example');
    expect(escapeMarkdown('www.evil.example')).toBe('www\\.evil.example');
    expect(escapeMarkdown('see WWW.Evil.example now')).toBe('see WWW\\.Evil.example now');
    expect(escapeMarkdown('Ayşe: PM (www)')).toBe('Ayşe: PM (www)');
    const reg = registry();
    reg.rename('spk-1', '**Bold** <b>x</b> [l](u) |t|');
    const view = withSpeakers(reg);
    const md = renderTranscriptMarkdown(view, UTC);
    expect(md).toContain('- Speakers: \\*\\*Bold\\*\\* \\<b\\>x\\</b\\> \\[l\\](u) \\|t\\|, ');
    expect(md).toContain('**[00:00:05] \\*\\*Bold\\*\\* \\<b\\>x\\</b\\> \\[l\\](u) \\|t\\| (tr)** Merhaba');
    // plain text is not escaped
    expect(renderTranscriptText(view, UTC)).toContain('[00:00:05] **Bold** <b>x</b> [l](u) |t| (tr) Merhaba');
  });

  it('names stay on one line even if a stored name contains a line break', () => {
    const speakers: Speaker[] = [{ id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: 'Ay\nşe', origin: 'manual', mergedInto: null }];
    const view = sampleView({ segments: sampleView().segments.map((s, i) => (i === 0 ? { ...s, speakerId: 'spk-1' } : s)), speakers });
    for (const out of [renderTranscriptMarkdown(view, UTC), renderTranscriptText(view, UTC)]) {
      expect(out).toContain('Ay şe');
      expect(out).not.toContain('Ay\nşe');
    }
  });

  it('an id that is not in the speaker list renders without a speaker (no crash, no header line)', () => {
    const view = sampleView({ segments: sampleView().segments.map((s, i) => (i === 0 ? { ...s, speakerId: 'spk-9' } : s)) });
    expect(renderTranscriptMarkdown(view, UTC)).toBe(renderTranscriptMarkdown(sampleView(), UTC));
  });

  it('an action item without ownerSpeakerId (or with an unknown one) keeps its owner text; no owner at all is "Not stated"', () => {
    const reg = registry();
    const notes: MeetingNotes = {
      ...SAMPLE_NOTES_EN,
      actionItems: [
        { owner: 'Ahmet', task: 'A', due: null, sourceSegmentIds: [] },
        { owner: 'Fatma', task: 'B', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-99' },
        { owner: null, task: 'C', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-99' },
      ],
    };
    const view = sampleView({ speakers: reg.list(), notes: { variants: [READY_INFO.variants[1]!] }, finalNotes: [notes] });
    const md = renderNotesDocument(view, selectNotes(view, 'all')!, UTC);
    expect(md).toContain('| Ahmet | A |');
    expect(md).toContain('| Fatma | B |');
    expect(md).toContain('| Not stated | C |');
  });

  it('a name with a pipe in the owner cell is escaped once (not double escaped)', () => {
    const reg = registry();
    reg.rename('spk-1', 'A|B');
    const notes: MeetingNotes = {
      ...SAMPLE_NOTES_EN,
      actionItems: [{ owner: 'x', task: 'T', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-1' }],
    };
    const view = sampleView({ speakers: reg.list(), notes: { variants: [READY_INFO.variants[1]!] }, finalNotes: [notes] });
    expect(renderNotesDocument(view, selectNotes(view, 'all')!, UTC)).toContain('| A\\|B | T |');
  });

  it('speakerIds of an item are de-duplicated after merges and unknown ids are dropped', () => {
    const reg = registry();
    reg.rename('spk-1', 'Ayşe');
    reg.merge(['spk-2'], 'spk-1');
    const notes: MeetingNotes = {
      ...SAMPLE_NOTES_TR,
      keyPoints: [{ text: 'Nokta', sourceSegmentIds: [], speakerIds: ['spk-2', 'spk-1', 'spk-99'] }],
    };
    const view = sampleView({ speakers: reg.list(), notes: { variants: [READY_INFO.variants[0]!] }, finalNotes: [notes] });
    const md = renderNotesDocument(view, selectNotes(view, 'all')!, UTC);
    expect(md).toContain('- Nokta _(Ayşe)_\n');
  });
});

describe('channel speakers (Me / Others) and notes', () => {
  /** spk-1 = Me (local user), spk-2 = Others, spk-3 = a diarization speaker. */
  function channelRegistry(): SpeakerRegistry {
    const reg = new SpeakerRegistry();
    reg.channelSpeaker('me');
    reg.channelSpeaker('others');
    reg.bindFinal(0, '1');
    return reg;
  }
  const action = (over: Partial<MeetingNotes['actionItems'][number]>) => ({ owner: 'Ahmet', task: 'T', due: null, sourceSegmentIds: [], ...over });

  it('ownerName: the owner text wins over "Others", but not over Me, a real speaker or a missing text', () => {
    const idx = speakerIndex(channelRegistry().list());
    expect(ownerName(action({ ownerSpeakerId: 'spk-2' }), idx)).toEqual({ name: 'Ahmet', fromSpeaker: false });
    expect(ownerName(action({ ownerSpeakerId: 'spk-1' }), idx)).toEqual({ name: 'Me', fromSpeaker: true });
    expect(ownerName(action({ ownerSpeakerId: 'spk-3' }), idx)).toEqual({ name: 'Speaker 3', fromSpeaker: true });
    expect(ownerName(action({ ownerSpeakerId: 'spk-2', owner: null }), idx)).toEqual({ name: 'Others', fromSpeaker: true });
  });

  it('attributeSegments drops channel speakers; real speakers stay', () => {
    const reg = channelRegistry();
    const segs = [{ id: 'a', speakerId: 'spk-1' }, { id: 'b', speakerId: 'spk-2' }, { id: 'c', speakerId: 'spk-3' }];
    const channelOnly = attributeSegments(reg.list(), segs.slice(0, 2));
    expect(channelOnly.speakers).toEqual([]);
    expect(channelOnly.segments).toEqual([{ id: 'a' }, { id: 'b' }]);
    const mixed = attributeSegments(reg.list(), segs);
    expect(mixed.speakers.map((s) => s.id)).toEqual(['spk-3']);
    expect(mixed.segments.map((s) => s.speakerId)).toEqual([undefined, undefined, 'spk-3']);
  });

  it('a renamed channel speaker counts as a real one', () => {
    const reg = channelRegistry();
    reg.rename('spk-2', 'Ahmet');
    expect(attributeSegments(reg.list(), [{ id: 'b', speakerId: 'spk-2' }]).speakers.map((s) => s.id)).toEqual(['spk-2']);
  });

  it('resolveNotesSpeakers removes channel ids from items and owners', () => {
    const notes = {
      keyPoints: [{ speakerIds: ['spk-1', 'spk-2'] }, { speakerIds: ['spk-2', 'spk-3'] }],
      decisions: [],
      openQuestions: [],
      actionItems: [{ ownerSpeakerId: 'spk-2' }, { ownerSpeakerId: 'spk-3' }],
    };
    resolveNotesSpeakers(notes, channelRegistry().list());
    expect(notes.keyPoints).toEqual([{}, { speakerIds: ['spk-3'] }]);
    expect(notes.actionItems).toEqual([{}, { ownerSpeakerId: 'spk-3' }]);
  });

  it('notes.md shows the text owners when the model pointed at Me / Others', () => {
    const reg = channelRegistry();
    const notes: MeetingNotes = {
      ...SAMPLE_NOTES_EN,
      actionItems: [action({ task: 'A', ownerSpeakerId: 'spk-2' }), action({ owner: 'Fatma', task: 'B', ownerSpeakerId: 'spk-2' })],
    };
    const view = sampleView({ speakers: reg.list(), notes: { variants: [READY_INFO.variants[1]!] }, finalNotes: [notes] });
    const md = renderNotesDocument(view, selectNotes(view, 'all')!, UTC);
    expect(md).toContain('| Ahmet | A |');
    expect(md).toContain('| Fatma | B |');
    expect(md).not.toContain('Others');
  });
});
