import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MeetingNotes } from '@p01/shared';
import { NotesDocument } from '../src/meeting/ended/NotesDocument';
import { attributeItem, attributionText, segmentLookup, splitByNames } from '../src/meeting/ended/notes-attribution';
import { buildNotesMarkdown } from '../src/meeting/ended/notes-markdown';
import { buildSpeakerIndex } from '../src/speakers/speaker-index';
import { SpeakersContext } from '../src/speakers/speakers-context';
import { notes, segment, speaker } from './fixtures';

const speakers = buildSpeakerIndex([
  speaker(1, { displayName: 'Rita' }),
  speaker(2, { displayName: 'Jason' }),
  speaker(3, { displayName: 'İlker' }),
  speaker(4, { displayName: 'Ali' }),
  speaker(5, { mergedInto: 'spk-1' }),
  speaker(6),
]);
const rows = [
  segment(0, { speakerId: 'spk-1' }),
  segment(1, { speakerId: 'spk-2' }),
  segment(2, { speakerId: 'spk-5' }), // merged into Rita
  segment(3, { speakerId: 'spk-3' }),
  segment(4, { speakerId: 'spk-4' }),
  segment(5, { speakerId: 'gone' }),
  segment(6),
];
const lookup = segmentLookup(rows);
const id = (n: number) => rows[n]!.id;

describe('attributeItem', () => {
  it('lists the current speakers of the cited segments, merged speakers once, in speaking order', () => {
    const result = attributeItem({ sourceSegmentIds: [id(1), id(0), id(2)] }, lookup, speakers);
    expect(result.speakers.map((s) => s.name)).toEqual(['Jason', 'Rita']);
    expect(result.extra).toBe(0);
    expect(result.segmentId).toBe(id(1));
    expect(attributionText(result)).toBe('Jason, Rita');
  });

  it('keeps at most three names and counts the rest', () => {
    const result = attributeItem({ sourceSegmentIds: [id(0), id(1), id(3), id(4)] }, lookup, speakers);
    expect(result.speakers.map((s) => s.name)).toEqual(['Rita', 'Jason', 'İlker']);
    expect(result.extra).toBe(1);
    expect(attributionText(result)).toBe('Rita, Jason, İlker +1');
  });

  it('skips unknown segment ids, unknown speakers and segments without a speaker', () => {
    const result = attributeItem({ sourceSegmentIds: ['nope', id(5), id(6), id(4)] }, lookup, speakers);
    expect(result.speakers.map((s) => s.name)).toEqual(['Ali']);
    expect(result.segmentId).toBe(id(5));
  });

  it('falls back to the notes own speakerIds when the segments say nothing, and is empty without anything', () => {
    expect(attributeItem({ sourceSegmentIds: ['nope'], speakerIds: ['spk-2', 'spk-5', 'spk-1'] }, lookup, speakers).speakers.map((s) => s.name)).toEqual(['Jason', 'Rita']);
    expect(attributeItem({ sourceSegmentIds: ['nope'] }, lookup, speakers)).toEqual({ speakers: [], extra: 0, segmentId: null });
    expect(attributeItem({ sourceSegmentIds: [id(0)] }, null, speakers).speakers).toEqual([]);
  });
});

const marks = (text: string) => splitByNames(text, speakers.roots).filter((p) => p.speaker).map((p) => p.text);

describe('splitByNames', () => {
  it('finds exact names regardless of case and keeps the original text', () => {
    const parts = splitByNames('rita and JASON met. Rita\'s plan', speakers.roots);
    expect(parts.map((p) => p.text).join('')).toBe('rita and JASON met. Rita\'s plan');
    expect(marks('rita and JASON met. Rita\'s plan')).toEqual(['rita', 'JASON', 'Rita']);
  });

  it('matches whole words only', () => {
    expect(marks('Alice bought kalite parts, Ali agreed')).toEqual(['Ali']);
    expect(marks('Ritahan and Margarita')).toEqual([]);
  });

  it('handles Turkish dotted and dotless I', () => {
    expect(marks('ilker geldi, İLKER de')).toEqual(['ilker', 'İLKER']);
    expect(marks('Rita ve Irmak')).toEqual(['Rita']);
  });

  it('never marks automatic names or very short names', () => {
    expect(marks('Speaker 6 spoke, Speaker 1 too')).toEqual([]);
    const short = buildSpeakerIndex([speaker(1, { displayName: 'A' })]);
    expect(splitByNames('A day', short.roots)).toEqual([{ text: 'A day', speaker: null }]);
  });

  it('prefers the longest name', () => {
    const index = buildSpeakerIndex([speaker(1, { displayName: 'Sue' }), speaker(2, { displayName: 'Sue Carpenter' })]);
    expect(splitByNames('Sue Carpenter agreed', index.roots).filter((p) => p.speaker).map((p) => p.text)).toEqual(['Sue Carpenter']);
  });
});

const demo: MeetingNotes = {
  ...notes,
  overview: 'Rita and Jason agreed on the launch.',
  decisions: [
    { text: 'Launch on Dec 1', sourceSegmentIds: [id(0), id(1), id(2)] },
    { text: 'No decision owner', sourceSegmentIds: [] },
  ],
  keyPoints: [{ text: 'Budget is fine', sourceSegmentIds: [id(3)] }],
  actionItems: [
    { owner: 'Rita', ownerSpeakerId: 'spk-5', task: 'Send the plan', due: 'Friday', sourceSegmentIds: [id(1)] },
    { owner: 'Priya', task: 'Book the room', due: null, sourceSegmentIds: [] },
    { owner: null, task: 'Order cake', due: null, sourceSegmentIds: [] },
  ],
};

function renderDoc(onJump?: (id: string) => void) {
  return render(
    <SpeakersContext.Provider value={speakers}>
      <NotesDocument notes={demo} segments={rows} onJumpToSegment={onJump} />
    </SpeakersContext.Provider>,
  );
}

describe('NotesDocument highlights', () => {
  it('shows decisions as a numbered list with who decided', () => {
    renderDoc();
    const items = Array.from(document.querySelectorAll('.nd-decisions > li'));
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).getByText('Launch on Dec 1')).toBeTruthy();
    expect(Array.from(items[0]!.querySelectorAll('.nd-chip')).map((c) => c.textContent)).toEqual(['Rita', 'Jason']);
    expect(items[1]!.querySelectorAll('.nd-chip')).toHaveLength(0);
  });

  it('puts the current owner name first, falls back to the owner text and marks missing owner and date', () => {
    renderDoc();
    const rowsEl = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(within(rowsEl[0]!).getByText('Rita')).toBeTruthy(); // ownerSpeakerId merged into Rita
    expect(within(rowsEl[0]!).getByText('Friday')).toBeTruthy();
    expect(within(rowsEl[1]!).getByText('Priya')).toBeTruthy();
    expect(within(rowsEl[1]!).getByText('No date')).toBeTruthy();
    expect(within(rowsEl[2]!).getByText('Unassigned')).toBeTruthy();
  });

  it('marks known names in the overview without changing its text', () => {
    renderDoc();
    const overview = document.querySelector('.nd-overview')!;
    expect(overview.textContent).toBe('Rita and Jason agreed on the launch.');
    expect(Array.from(overview.querySelectorAll('.nd-name')).map((n) => n.textContent)).toEqual(['Rita', 'Jason']);
  });

  it('makes chips jump to the first cited sentence when it can', () => {
    const onJump = vi.fn();
    renderDoc(onJump);
    const chip = document.querySelector('.nd-decisions button.nd-chip') as HTMLElement;
    expect(chip.getAttribute('aria-label')).toMatch(/^Rita\. Jump to 00:00 in the transcript$/);
    fireEvent.click(chip);
    expect(onJump).toHaveBeenCalledWith(id(0));
  });

  it('renders plain chips when there is no jump handler', () => {
    renderDoc();
    expect(document.querySelectorAll('button.nd-chip')).toHaveLength(0);
    expect(document.querySelectorAll('.nd-chip').length).toBeGreaterThan(0);
  });
});

describe('notes Markdown with who', () => {
  const md = buildNotesMarkdown({ notes: demo, segments: rows, speakers });
  it('numbers decisions and appends who decided', () => {
    expect(md).toContain('1. Launch on Dec 1 — Rita, Jason');
    expect(md).toContain('2. No decision owner\n');
  });
  it('bolds owners and keeps the due date', () => {
    expect(md).toContain('- [ ] **Rita**: Send the plan (due: Friday)');
    expect(md).toContain('- [ ] **Priya**: Book the room');
    expect(md).toContain('- [ ] Order cake');
  });
  it('adds who to key points too', () => {
    expect(md).toContain('- Budget is fine — İlker'.replace('İ', 'İ'));
  });
});
