import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../log';
import { BYTES_PER_MS } from './audio-ring-buffer';

/*
 * Temporary session audio for the post-meeting speaker pass (ARCHITECTURE §17.13). The file holds exactly the PCM
 * the session accepted (Session.writeAudio, the same bytes the STT supervisor buffers), in arrival order, so byte
 * offset / 32 is the session-timeline ms: the STT timeline is built from the same bytes (§9.2: stream offsets and
 * replays all count received audio, reconnect gaps included). No mapping table is needed; the identity holds as
 * long as every accepted frame is appended, which is why a failed write ends the recording instead of skipping.
 * The file is never served over HTTP, never committed (DATA_DIR is gitignored) and deleted after the pass.
 */

/** Folder of the temp audio files under DATA_DIR. */
export const TEMP_AUDIO_DIR = 'tmp-audio';
/** Leftovers (crash, kill) older than this are removed at startup and by the periodic sweep. */
export const TEMP_AUDIO_MAX_AGE_MS = 24 * 3_600_000;

export function tempAudioDir(dataDir: string): string {
  return join(dataDir, TEMP_AUDIO_DIR);
}

export type RecordingState = 'recording' | 'over_cap' | 'failed' | 'closed' | 'discarded';

/** A finished recording, ready for the speaker pass. */
export interface FinishedRecording {
  path: string;
  audioMs: number;
}

/** Appends one session's PCM to `<dir>/<sessionId>.pcm` (mode 0600). Cheap: one buffered write stream. */
export class SessionAudioRecorder {
  readonly path: string;
  private stream: WriteStream | null = null;
  private bytes = 0;
  private _state: RecordingState = 'recording';
  private failure: Promise<void> | null = null;

  constructor(
    dir: string,
    sessionId: string,
    private readonly maxBytes: number,
    private readonly log: Logger,
  ) {
    this.path = join(dir, `${sessionId}.pcm`);
    try {
      mkdirSync(dir, { recursive: true });
      this.stream = createWriteStream(this.path, { flags: 'w', mode: 0o600 });
      this.stream.on('error', (err: NodeJS.ErrnoException) => {
        if (this._state !== 'recording' && this._state !== 'closed') return;
        this.log.warn('session audio write failed, speaker pass disabled', { code: err.code });
        this.fail('failed');
      });
    } catch (err) {
      this.log.warn('session audio file could not be opened, speaker pass disabled', { code: (err as NodeJS.ErrnoException).code });
      this._state = 'failed';
    }
  }

  get state(): RecordingState {
    return this._state;
  }

  /** Session ms recorded so far. */
  get audioMs(): number {
    return this.bytes / BYTES_PER_MS;
  }

  /** One accepted frame. Past the cap the recording stops and the file is deleted (the pass is skipped). */
  append(pcm: Uint8Array): void {
    if (this._state !== 'recording' || !this.stream || pcm.length === 0) return;
    if (this.bytes + pcm.length > this.maxBytes) {
      this.log.info('session audio over the speaker pass limit, live speakers are kept', { audioMs: Math.round(this.audioMs) });
      this.fail('over_cap');
      return;
    }
    this.bytes += pcm.length;
    this.stream.write(pcm);
  }

  /** Close the file. Resolves with the recording, or null when there is nothing usable (cap, error, empty). */
  async finish(): Promise<FinishedRecording | null> {
    if (this._state !== 'recording' || !this.stream) {
      await this.discard();
      return null;
    }
    this._state = 'closed';
    const stream = this.stream;
    const ok = await new Promise<boolean>((resolve) => {
      stream.once('error', () => resolve(false));
      stream.end(() => resolve(true));
    });
    if (!ok || this.bytes === 0) {
      await this.discard();
      return null;
    }
    return { path: this.path, audioMs: this.audioMs };
  }

  /** Delete the file (idempotent; never rejects). */
  async discard(): Promise<void> {
    if (this.failure) return this.failure;
    this._state = 'discarded';
    this.failure = this.remove();
    return this.failure;
  }

  private fail(state: 'over_cap' | 'failed'): void {
    this._state = state;
    this.failure = this.remove();
  }

  private async remove(): Promise<void> {
    const stream = this.stream;
    this.stream = null;
    if (stream && !stream.destroyed) {
      await new Promise<void>((resolve) => {
        stream.once('close', () => resolve());
        stream.destroy();
      });
    }
    await removeQuietly(this.path, this.log);
  }
}

async function removeQuietly(path: string, log: Logger): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') log.warn('session audio could not be deleted', { code });
  }
}

/**
 * Delete temp audio files older than `maxAgeMs` (crash leftovers). Younger files may belong to a running session of
 * another process on the same DATA_DIR, so they stay. Returns the number of files removed. Never rejects.
 */
export async function sweepTempAudio(dir: string, log: Logger, now: number = Date.now(), maxAgeMs: number = TEMP_AUDIO_MAX_AGE_MS): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0; // no folder yet
  }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.pcm')) continue;
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (!info.isFile() || now - info.mtimeMs < maxAgeMs) continue;
      await unlink(path);
      removed++;
    } catch (err) {
      log.warn('temp audio sweep could not remove a file', { code: (err as NodeJS.ErrnoException).code });
    }
  }
  if (removed > 0) log.info('temp audio sweep removed leftovers', { files: removed });
  return removed;
}
