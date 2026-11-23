import { useEffect, useId, useRef, useState } from 'react';
import type { TranscriptDownloads } from '@p01/shared';
import { copy } from './copy';
import { Icon } from './Icon';

export interface DownloadMenuProps {
  downloads: TranscriptDownloads | null;
  /** Notes .md URL; only offered when the notes can be downloaded already. */
  notesUrl?: string | null;
}

/** "İndir" button with a popover of plain download links. Escape closes it and returns focus to the button. */
export function DownloadMenu({ downloads, notesUrl }: DownloadMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  if (!downloads) return null;
  return (
    <div
      className="download-menu"
      ref={root}
      onBlur={(event) => {
        if (open && !root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="btn"
        aria-label={copy.live.download}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((previous) => !previous)}
      >
        <Icon name="download" />
        <span className="btn__label">{copy.live.download}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="download-menu__popover" id={popoverId} role="group" aria-label={copy.live.downloadMenu}>
          <a href={downloads.markdown} download aria-label={copy.end.transcriptMarkdown} onClick={() => setOpen(false)}>
            <Icon name="download" />{copy.end.transcriptMd}
          </a>
          <a href={downloads.text} download aria-label={copy.end.transcriptText} onClick={() => setOpen(false)}>
            <Icon name="download" />{copy.end.transcriptTxt}
          </a>
          {notesUrl && (
            <a href={notesUrl} download aria-label={copy.notes.download} onClick={() => setOpen(false)}>
              <Icon name="download" />{copy.end.notesMarkdown}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
