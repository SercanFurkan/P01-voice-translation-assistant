import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { SpeakerId } from '@p01/shared';
import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';
import { Button } from '../components/Button';
import { copy } from '../copy/copy';
import { describeSpeakerError } from '../copy/messages';
import type { SpeakerChangeResult } from '../state/use-meeting';
import { MergeDialog } from './MergeDialog';
import { SpeakerLabel } from './SpeakerLabel';
import { checkSpeakerName, type ResolvedSpeaker, type SpeakerIndex } from './speaker-index';
import './speakers.css';

export interface SpeakersBarProps {
  speakers: SpeakerIndex;
  onRename(speakerId: SpeakerId, displayName: string | null): Promise<SpeakerChangeResult>;
  onMerge(from: SpeakerId[], into: SpeakerId): Promise<SpeakerChangeResult>;
}

function RenameForm({
  speaker,
  onSubmit,
  onCancel,
}: {
  speaker: ResolvedSpeaker;
  onSubmit(value: string | null): Promise<string | null>;
  onCancel(): void;
}) {
  const inputId = useId();
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  // An automatic name is not a value worth editing: start empty so typing replaces it.
  const [draft, setDraft] = useState(speaker.named ? speaker.name : '');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const check = checkSpeakerName(draft);
    if (!check.ok) {
      setError(
        check.error === 'too-long' ? copy.speakers.errorTooLong(MAX_SPEAKER_NAME_LENGTH) : copy.speakers.errorBadChars,
      );
      input.current?.focus();
      return;
    }
    setError(null);
    setPending(true);
    const failure = await onSubmit(check.value);
    setPending(false);
    if (failure) {
      setError(failure);
      input.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  return (
    <form className="spkedit" onSubmit={(event) => void submit(event)} noValidate>
      <label className="spkedit__label" htmlFor={inputId}>
        {copy.speakers.renameField}
      </label>
      <div className="spkedit__row">
        <input
          ref={input}
          id={inputId}
          className="mn-field__input spkedit__input"
          type="text"
          value={draft}
          placeholder={speaker.name}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={messageId}
          disabled={pending}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
        />
        <Button variant="primary" type="submit" loading={pending}>
          {pending ? copy.speakers.saving : copy.speakers.save}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {copy.speakers.cancel}
        </Button>
      </div>
      <div id={messageId}>
        {error ? (
          <p className="spkedit__error" role="alert">
            {error}
          </p>
        ) : (
          <p className="spkedit__hint">{copy.speakers.renameHint}</p>
        )}
      </div>
    </form>
  );
}

/**
 * Who is in the meeting: one chip per speaker with inline rename and (from two speakers on) merge.
 * Used in the live and the ended view. Colour is only decoration, the name is always written out.
 */
export function SpeakersBar({ speakers, onRename, onMerge }: SpeakersBarProps) {
  const titleId = useId();
  const [editing, setEditing] = useState<SpeakerId | null>(null);
  const [merging, setMerging] = useState<SpeakerId | null>(null);
  const [status, setStatus] = useState('');
  const focusAfter = useRef<{ id: SpeakerId; action: 'rename' | 'merge' } | null>(null);
  const list = useRef<HTMLUListElement>(null);

  // Hand focus back to the control that opened the editor or dialog (the chip is re-rendered meanwhile).
  useEffect(() => {
    const target = focusAfter.current;
    if (!target || editing !== null || merging !== null) return;
    focusAfter.current = null;
    const buttons = list.current?.querySelectorAll<HTMLElement>('button[data-speaker]') ?? [];
    for (const button of buttons) {
      if (button.dataset.speaker === target.id && button.dataset.action === target.action) {
        button.focus();
        break;
      }
    }
  }, [editing, merging]);

  const roots = speakers.roots;
  if (roots.length === 0) return null;
  const canMerge = roots.length >= 2;
  const mergeFrom = merging ? (roots.find((speaker) => speaker.id === merging) ?? null) : null;

  const closeEditor = (id: SpeakerId) => {
    focusAfter.current = { id, action: 'rename' };
    setEditing(null);
  };

  const rename = async (speaker: ResolvedSpeaker, value: string | null): Promise<string | null> => {
    const unchanged = value === null ? !speaker.named : value === speaker.name;
    if (unchanged) {
      closeEditor(speaker.id);
      return null;
    }
    const result = await onRename(speaker.id, value);
    if (!result.ok) return describeSpeakerError(result.error, result.status);
    setStatus(value ? copy.speakers.renamed(value) : copy.speakers.renamedReset);
    closeEditor(speaker.id);
    return null;
  };

  const merge = async (from: ResolvedSpeaker, into: SpeakerId): Promise<string | null> => {
    const target = roots.find((speaker) => speaker.id === into);
    const result = await onMerge([from.id], into);
    if (!result.ok) return describeSpeakerError(result.error, result.status);
    setStatus(copy.speakers.merged(from.name, target?.name ?? ''));
    focusAfter.current = { id: into, action: 'rename' };
    setMerging(null);
    return null;
  };

  return (
    <section className="spkbar" aria-labelledby={titleId}>
      <h2 id={titleId} className="spkbar__title">
        {copy.speakers.title}
      </h2>
      <ul ref={list} className="spkbar__list" aria-label={copy.speakers.list}>
        {roots.map((speaker) => (
          <li key={speaker.id} className="spkbar__item">
            {editing === speaker.id ? (
              <RenameForm speaker={speaker} onSubmit={(value) => rename(speaker, value)} onCancel={() => closeEditor(speaker.id)} />
            ) : (
              <>
                <SpeakerLabel speaker={speaker} />
                {speaker.isLocalUser ? <span className="spkbar__you">{copy.speakers.youBadge}</span> : null}
                <button
                  type="button"
                  className="spkbar__action"
                  data-speaker={speaker.id}
                  data-action="rename"
                  aria-label={copy.speakers.renameLabel(speaker.name)}
                  onClick={() => setEditing(speaker.id)}
                >
                  {copy.speakers.rename}
                </button>
                {canMerge ? (
                  <button
                    type="button"
                    className="spkbar__action"
                    data-speaker={speaker.id}
                    data-action="merge"
                    aria-label={copy.speakers.mergeLabel(speaker.name)}
                    onClick={() => {
                      focusAfter.current = { id: speaker.id, action: 'merge' };
                      setMerging(speaker.id);
                    }}
                  >
                    {copy.speakers.merge}
                  </button>
                ) : null}
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="spkbar__status visually-hidden" role="status">
        {status}
      </p>
      {mergeFrom ? (
        <MergeDialog
          from={mergeFrom}
          targets={roots.filter((speaker) => speaker.id !== mergeFrom.id)}
          onConfirm={(into) => merge(mergeFrom, into)}
          onCancel={() => setMerging(null)}
        />
      ) : null}
    </section>
  );
}
