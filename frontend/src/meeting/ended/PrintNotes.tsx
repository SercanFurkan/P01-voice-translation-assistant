import { createPortal } from 'react-dom';
import type { MeetingNotes, NoteItem, TranscriptSegment } from '@p01/shared';
import { Logo } from '../../components/Logo';
import { copy, UI_LANG } from '../../copy/copy';
import { ownerLabel } from '../../speakers/speaker-index';
import { useSpeakerIndex } from '../../speakers/speakers-context';
import { formatClock } from '../../state/session-store';
import { attributeItem, attributionText, segmentLookup, type SegmentLookup } from './notes-attribution';
import '../../speakers/speakers.css';
import '../../styles/print.css';
import './print-notes.css';

export interface PrintNotesProps {
  /** The notes to print; null prints the transcript only, with a clear message. */
  notes: MeetingNotes | null;
  segments: readonly TranscriptSegment[];
  /** Already formatted, for example "Turkish ⇄ English". */
  languages: string | null;
  startedAt: string | null;
  durationMs: number | null;
}

/** `notes.keywords` is optional; blank or non-string entries are dropped. */
export function readKeywords(notes: MeetingNotes | null): string[] {
  const raw: unknown = notes?.keywords;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => (typeof entry === 'string' ? entry : (entry as { text?: unknown } | null)?.text))
    .filter((text): text is string => typeof text === 'string' && text.trim() !== '')
    .map((text) => text.trim());
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function Missing({ children }: { children: string }) {
  return <span className="pn-missing">{children}</span>;
}

/** Item text with who said it on its own line, so it survives a black and white printout. */
function Item({ item, lookup }: { item: NoteItem; lookup: SegmentLookup }) {
  const speakers = useSpeakerIndex();
  const who = attributionText(attributeItem(item, lookup, speakers));
  return (
    <>
      <span>{item.text}</span>
      {who ? (
        <span className="pn-who">
          <bdi>{who}</bdi>
        </span>
      ) : null}
    </>
  );
}

function NotesSections({ notes, segments }: { notes: MeetingNotes; segments: readonly TranscriptSegment[] }) {
  const lookup = segmentLookup(segments);
  const lang = notes.language;
  const speakers = useSpeakerIndex();
  const keywords = readKeywords(notes);
  return (
    <div className="pn-notes" lang={lang}>
      {notes.overview ? (
        <section className="pn-section">
          <h2 lang={UI_LANG}>Summary</h2>
          <p dir="auto">{notes.overview}</p>
          {keywords.length > 0 ? (
            <ul className="pn-chips" aria-label="Keywords">
              {keywords.map((word) => (
                <li key={word} dir="auto">
                  {word}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section className="pn-section">
        <h2 lang={UI_LANG}>{copy.notes.decisions}</h2>
        {notes.decisions.length === 0 ? (
          <p className="pn-empty">{copy.notes.noDecisions}</p>
        ) : (
          <ol className="pn-decisions">
            {notes.decisions.map((item, index) => (
              <li key={index} dir="auto">
                <Item item={item} lookup={lookup} />
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="pn-section">
        <h2 lang={UI_LANG}>{copy.notes.actionItems}</h2>
        {notes.actionItems.length === 0 ? (
          <p className="pn-empty">{copy.notes.noActions}</p>
        ) : (
          <table className="pn-actions">
            <thead>
              <tr>
                <th scope="col" lang={UI_LANG}>{copy.notes.owner}</th>
                <th scope="col" lang={UI_LANG}>{copy.notes.task}</th>
                <th scope="col" lang={UI_LANG}>{copy.notes.due}</th>
              </tr>
            </thead>
            <tbody>
              {notes.actionItems.map((item, index) => (
                <tr key={index}>
                  <td>{ownerLabel(item, speakers) ? <strong><bdi>{ownerLabel(item, speakers)}</bdi></strong> : <Missing>{copy.notes.unassigned}</Missing>}</td>
                  <td dir="auto">{item.task}</td>
                  <td>{item.due ? <bdi>{item.due}</bdi> : <Missing>{copy.notes.noDue}</Missing>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {notes.keyPoints.length > 0 ? (
        <section className="pn-section">
          <h2 lang={UI_LANG}>Key points</h2>
          <ul className="pn-list">
            {notes.keyPoints.map((item, index) => (
              <li key={index} dir="auto">
                <Item item={item} lookup={lookup} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="pn-section">
        <h2 lang={UI_LANG}>{copy.notes.openQuestions}</h2>
        {notes.openQuestions.length === 0 ? (
          <p className="pn-empty">{copy.notes.noOpenQuestions}</p>
        ) : (
          <ul className="pn-list">
            {notes.openQuestions.map((item, index) => (
              <li key={index} dir="auto">
                <Item item={item} lookup={lookup} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** The designed A4 notes page. Hidden on screen, the only thing that prints (see styles/print.css). */
export function PrintNotes({ notes, segments, languages, startedAt, durationMs }: PrintNotesProps) {
  const speakers = useSpeakerIndex();
  const date = formatDate(startedAt);
  const title = notes?.title || (notes ? copy.notes.title : 'Meeting transcript');
  const meta: Array<[string, string]> = [];
  if (date) meta.push(['Date', date]);
  if (languages) meta.push(['Languages', languages]);
  if (durationMs !== null) meta.push(['Duration', formatClock(durationMs)]);

  return createPortal(
    <article className="print-root" aria-label="Printable meeting notes">
      <header className="pn-head">
        <Logo size={26} />
        <h1 lang={notes?.language} dir="auto">
          {title}
        </h1>
        {meta.length > 0 ? (
          <dl className="pn-meta">
            {meta.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </header>

      {notes ? (
        <NotesSections notes={notes} segments={segments} />
      ) : (
        <p className="pn-banner" role="note">
          Meeting notes are not available for this meeting. The transcript follows.
        </p>
      )}

      <section className="pn-section pn-transcript">
        <h2 lang={UI_LANG}>Transcript</h2>
        {segments.length === 0 ? (
          <p className="pn-empty">{copy.transcript.emptyEnded}</p>
        ) : (
          <ol className="pn-segments">
            {segments.map((segment) => (
              <li key={segment.id} className="pn-segment">
                <time className="pn-time">{formatClock(segment.startMs)}</time>
                <div>
                  {speakers.name(segment.speakerId) ? (
                    <p className="pn-speaker">
                      <bdi>{speakers.name(segment.speakerId)}</bdi>
                    </p>
                  ) : null}
                  <p className="pn-original" lang={segment.language ?? undefined} dir="auto">
                    {segment.text}
                  </p>
                  {segment.translation?.text ? (
                    <p className="pn-translation" lang={segment.translation.language} dir="auto">
                      {segment.translation.text}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </article>,
    document.body,
  );
}
