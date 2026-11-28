import type { TranscriptDownloads } from '@p01/shared';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { notesDownloadUrl, type NotesView } from '../../state/notes';
import { ButtonLink } from '../button-link';
import './ended.css';

export interface DownloadsProps {
  downloads: TranscriptDownloads | null;
  /** The notes language being read; the notes file follows it. */
  view: NotesView;
  /** At least one notes variant is ready (otherwise there is no notes file to offer yet). */
  notesReady: boolean;
}

/** Transcript and notes files. The transcript is available at once; notes when they are written. */
export function Downloads({ downloads, view, notesReady }: DownloadsProps) {
  if (!downloads) {
    return <p className="dl__none">Downloads are not available for this meeting.</p>;
  }
  const notesUrl = notesReady ? notesDownloadUrl(downloads, view) : null;
  return (
    <ul className="dl" aria-label={copy.end.downloadsTitle}>
      <li>
        <ButtonLink href={downloads.markdown} download variant="secondary">
          <Icon name="download" size={18} />
          {copy.end.transcriptMd}
        </ButtonLink>
      </li>
      <li>
        <ButtonLink href={downloads.text} download variant="secondary">
          <Icon name="download" size={18} />
          {copy.end.transcriptTxt}
        </ButtonLink>
      </li>
      {notesUrl ? (
        <li>
          <ButtonLink href={notesUrl} download variant="primary">
            <Icon name="download" size={18} />
            {copy.end.notesMarkdown}
          </ButtonLink>
        </li>
      ) : null}
    </ul>
  );
}
