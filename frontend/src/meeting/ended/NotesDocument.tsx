import { useId, useMemo } from 'react';
import type { ActionItem, MeetingNotes, NoteItem, SegmentId, TranscriptSegment } from '@p01/shared';
import { Icon } from '../../components/Icon';
import { copy, UI_LANG } from '../../copy/copy';
import { ownerLabel, type ResolvedSpeaker, type SpeakerIndex } from '../../speakers/speaker-index';
import { useSpeakerIndex } from '../../speakers/speakers-context';
import { formatClock } from '../../state/session-store';
import { readKeywords } from './PrintNotes';
import {
  attributeItem,
  ownerSpeaker,
  segmentLookup,
  splitByNames,
  type Attribution,
  type SegmentLookup,
} from './notes-attribution';
import '../../speakers/speakers.css';
import './notes.css';

export interface NotesDocumentProps {
  notes: MeetingNotes;
  /** Compact layout for the live side panel: no title, action items as short rows. */
  compact?: boolean;
  /** The transcript: lets notes show who said what. Without it speakers come from the notes' own speakerIds. */
  segments?: readonly TranscriptSegment[];
  /** Makes speaker chips jump to the cited sentence in the transcript. */
  onJumpToSegment?(id: SegmentId): void;
}

interface Ctx {
  speakers: SpeakerIndex;
  lookup: SegmentLookup | null;
  jump?: (id: SegmentId) => void;
}

/** Text with the names of known speakers set apart (exact whole-word match). Plain text for screen readers. */
function Names({ text, speakers }: { text: string; speakers: SpeakerIndex }) {
  const parts = splitByNames(text, speakers.roots);
  if (parts.length === 1 && parts[0]!.speaker === null) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) =>
        part.speaker ? (
          <span key={index} className="nd-name" data-color={part.speaker.colorIndex}>
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** One speaker as a small chip; a button when it can jump to the source sentence. */
function Chip({ speaker, segmentId, ctx, strong }: { speaker: ResolvedSpeaker; segmentId: SegmentId | null; ctx: Ctx; strong?: boolean }) {
  const inner = (
    <>
      <span className="spk-dot" aria-hidden="true" />
      <bdi>{speaker.name}</bdi>
    </>
  );
  const segment = segmentId ? ctx.lookup?.get(segmentId) : undefined;
  if (ctx.jump && segmentId && segment) {
    const jump = ctx.jump;
    return (
      <button
        type="button"
        className="nd-chip"
        data-color={speaker.colorIndex}
        data-strong={strong ? 'true' : undefined}
        aria-label={`${speaker.name}. ${copy.notes.jumpToSource(formatClock(segment.startMs))}`}
        onClick={() => jump(segmentId)}
      >
        {inner}
      </button>
    );
  }
  return (
    <span className="nd-chip" data-color={speaker.colorIndex} data-strong={strong ? 'true' : undefined}>
      {inner}
    </span>
  );
}

function Who({ attribution, ctx }: { attribution: Attribution; ctx: Ctx }) {
  if (attribution.speakers.length === 0) return null;
  return (
    <span className="nd-who">
      {attribution.speakers.map((speaker) => (
        <Chip key={speaker.id} speaker={speaker} segmentId={attribution.segmentId} ctx={ctx} />
      ))}
      {attribution.extra > 0 ? <span className="nd-more">+{attribution.extra}</span> : null}
    </span>
  );
}

function ItemList({ items, lang, ctx }: { items: readonly NoteItem[]; lang: string; ctx: Ctx }) {
  return (
    <ul className="nd-list" lang={lang}>
      {items.map((item, index) => (
        <li key={index} dir="auto">
          <Names text={item.text} speakers={ctx.speakers} />{' '}
          <Who attribution={attributeItem(item, ctx.lookup, ctx.speakers)} ctx={ctx} />
        </li>
      ))}
    </ul>
  );
}

/** Decisions as numbered cards: the part of the notes people come back for. */
function Decisions({ items, lang, ctx }: { items: readonly NoteItem[]; lang: string; ctx: Ctx }) {
  return (
    <ol className="nd-decisions" lang={lang}>
      {items.map((item, index) => (
        <li key={index} className="nd-decision">
          <span className="nd-decision__no" aria-hidden="true">
            {index + 1}
          </span>
          <div className="nd-decision__body" dir="auto">
            <p>
              <Names text={item.text} speakers={ctx.speakers} />
            </p>
            <Who attribution={attributeItem(item, ctx.lookup, ctx.speakers)} ctx={ctx} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function Missing({ children }: { children: string }) {
  return <span className="nd-missing">{children}</span>;
}

/** Owner of an action item: a colour chip for a known speaker, a neutral chip for a name from the notes' text. */
function Owner({ item, ctx }: { item: ActionItem; ctx: Ctx }) {
  const speaker = ownerSpeaker(item, ctx.speakers);
  const segmentId = attributeItem(item, ctx.lookup, ctx.speakers).segmentId;
  if (speaker) return <Chip speaker={speaker} segmentId={segmentId} ctx={ctx} strong />;
  const label = ownerLabel(item, ctx.speakers);
  if (!label) return <Missing>{copy.notes.unassigned}</Missing>;
  // A name the notes carry as text may still be a known speaker.
  const known = ctx.speakers.roots.find((root) => root.named && root.name.trim().toLowerCase() === label.toLowerCase());
  if (known) return <Chip speaker={known} segmentId={segmentId} ctx={ctx} strong />;
  return (
    <span className="nd-chip nd-chip--plain" data-strong="true">
      <Icon name="user" size={14} />
      <bdi>{label}</bdi>
    </span>
  );
}

function Due({ due }: { due: string | null }) {
  if (!due?.trim()) return <Missing>{copy.notes.noDue}</Missing>;
  return (
    <span className="nd-date">
      <Icon name="clock" size={14} />
      <bdi>{due}</bdi>
    </span>
  );
}

function ActionItems({
  items,
  lang,
  compact,
  labelledBy,
  ctx,
}: {
  items: readonly ActionItem[];
  lang: string;
  compact?: boolean;
  labelledBy: string;
  ctx: Ctx;
}) {
  if (compact) {
    return (
      <ul className="nd-list" lang={lang}>
        {items.map((item, index) => (
          <li key={index}>
            <span dir="auto">
              <Names text={item.task} speakers={ctx.speakers} />
            </span>
            <span className="nd-meta">
              <Owner item={item} ctx={ctx} />
              <Due due={item.due} />
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table className="nd-actions" aria-labelledby={labelledBy} lang={lang}>
      <thead>
        <tr>
          <th scope="col" lang={UI_LANG}>{copy.notes.owner}</th>
          <th scope="col" lang={UI_LANG}>{copy.notes.task}</th>
          <th scope="col" lang={UI_LANG}>{copy.notes.due}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, index) => (
          <tr key={index}>
            <td data-label={copy.notes.owner}>
              <Owner item={item} ctx={ctx} />
            </td>
            <td data-label={copy.notes.task} dir="auto">
              <Names text={item.task} speakers={ctx.speakers} />
            </td>
            <td data-label={copy.notes.due}>
              <Due due={item.due} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One language of meeting notes: summary, highlights, decisions, action items, open questions. */
export function NotesDocument({ notes, compact, segments, onJumpToSegment }: NotesDocumentProps) {
  const actionsTitleId = useId();
  const lang = notes.language;
  const keywords = readKeywords(notes);
  const speakers = useSpeakerIndex();
  const lookup = useMemo(() => (segments && segments.length > 0 ? segmentLookup(segments) : null), [segments]);
  const ctx: Ctx = { speakers, lookup, jump: onJumpToSegment };
  return (
    <div className="nd" data-compact={compact ? 'true' : undefined}>
      {!compact && notes.title ? (
        <h3 className="nd-title" lang={lang} dir="auto">
          {notes.title}
        </h3>
      ) : null}
      {notes.overview ? (
        <section className="nd-section">
          {!compact ? <h4 lang={UI_LANG}>Summary</h4> : null}
          <p className="nd-overview" lang={lang} dir="auto">
            <Names text={notes.overview} speakers={speakers} />
          </p>
          {keywords.length > 0 ? (
            <ul className="nd-chips" aria-label="Keywords" lang={lang}>
              {keywords.map((word) => (
                <li key={word} dir="auto">
                  {word}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section className="nd-section nd-section--decisions">
        <h4 lang={UI_LANG}>{copy.notes.decisions}</h4>
        {notes.decisions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noDecisions}</p>
        ) : (
          <Decisions items={notes.decisions} lang={lang} ctx={ctx} />
        )}
      </section>

      <section className="nd-section">
        <h4 id={actionsTitleId} lang={UI_LANG}>{copy.notes.actionItems}</h4>
        {notes.actionItems.length === 0 ? (
          <p className="nd-empty">{copy.notes.noActions}</p>
        ) : (
          <ActionItems items={notes.actionItems} lang={lang} compact={compact} labelledBy={actionsTitleId} ctx={ctx} />
        )}
      </section>

      {notes.keyPoints.length > 0 ? (
        <section className="nd-section nd-section--quiet">
          <h4 lang={UI_LANG}>{copy.notes.keyPoints}</h4>
          <ItemList items={notes.keyPoints} lang={lang} ctx={ctx} />
        </section>
      ) : null}

      <section className="nd-section nd-section--quiet">
        <h4 lang={UI_LANG}>{copy.notes.openQuestions}</h4>
        {notes.openQuestions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noOpenQuestions}</p>
        ) : (
          <ItemList items={notes.openQuestions} lang={lang} ctx={ctx} />
        )}
      </section>
    </div>
  );
}
