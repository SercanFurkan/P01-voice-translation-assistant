import { useEffect, useRef, useState } from 'react';
import type { MeetingNotes, TranscriptSegment } from '@p01/shared';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { Toast } from '../../components/Toast';
import { useSpeakerIndex } from '../../speakers/speakers-context';
import { buildNotesMarkdown, notesFilename } from './notes-markdown';
import './ended.css';

export const NOTEBOOKLM_URL = 'https://notebooklm.google.com';

export interface NotesExportsProps {
  /** The notes being read; null exports the transcript only. */
  notes: MeetingNotes | null;
  segments: readonly TranscriptSegment[];
  /** Overridable for tests. */
  now?: () => Date;
}

type Message = { tone: 'success' | 'info' | 'error'; text: string; link?: boolean };

/** Saves text as a file through a temporary link; no server round trip. */
function saveTextFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * "Copy for Notion" writes Notion friendly Markdown to the clipboard (paste it into a page).
 * "Add to NotebookLM" downloads the same text as a .md file to add as a source.
 * Neither is a connection to those services.
 */
export function NotesExports({ notes, segments, now = () => new Date() }: NotesExportsProps) {
  const speakers = useSpeakerIndex();
  const [message, setMessage] = useState<Message | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  if (!notes && segments.length === 0) return null;

  const show = (next: Message) => {
    setMessage(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), 9000);
  };
  const markdown = () => buildNotesMarkdown({ notes, segments, date: now(), speakers });

  const copyForNotion = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(markdown());
      show({ tone: 'success', text: 'Copied. Paste it into a Notion page.' });
    } catch {
      show({
        tone: 'error',
        text: 'Copying is not available here. Use Add to NotebookLM to download the notes file instead.',
      });
    }
  };

  const addToNotebook = () => {
    try {
      saveTextFile(notesFilename(now()), markdown());
      show({ tone: 'info', text: 'In NotebookLM, add this file as a source.', link: true });
    } catch {
      show({ tone: 'error', text: 'The notes file could not be saved. Try again.' });
    }
  };

  return (
    <div className="dl-export">
      <ul className="dl" aria-label="Send the notes elsewhere">
        <li>
          <Button variant="secondary" onClick={copyForNotion}>
            <Icon name="file-text" size={18} />
            Copy for Notion
          </Button>
        </li>
        <li>
          <Button variant="secondary" onClick={addToNotebook}>
            <Icon name="download" size={18} />
            Add to NotebookLM
          </Button>
        </li>
      </ul>
      {message ? (
        <Toast tone={message.tone} onDismiss={() => setMessage(null)}>
          {message.text}
          {message.link ? (
            <>
              {' '}
              <a href={NOTEBOOKLM_URL} target="_blank" rel="noopener noreferrer">
                Open NotebookLM
              </a>
            </>
          ) : null}
        </Toast>
      ) : null}
    </div>
  );
}
