import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { silentLogger } from '../src/log';
import { SessionAudioRecorder, TEMP_AUDIO_MAX_AGE_MS, sweepTempAudio } from '../src/session/audio-retention';
import { makeTmpDir } from './helpers/tmp';

const frame = (ms: number, fill = 1): Uint8Array => new Uint8Array(ms * 32).fill(fill);

describe('SessionAudioRecorder', () => {
  it('appends frames in order; finish() returns the file and its length in ms', async () => {
    const dir = join(makeTmpDir(), 'tmp-audio');
    const rec = new SessionAudioRecorder(dir, 'sess-0001', 1_000_000, silentLogger);
    rec.append(frame(100, 1));
    rec.append(frame(50, 2));
    rec.append(new Uint8Array(0));
    const done = await rec.finish();
    expect(done).toEqual({ path: join(dir, 'sess-0001.pcm'), audioMs: 150 });
    const bytes = readFileSync(done!.path);
    expect(bytes.length).toBe(150 * 32);
    expect(bytes[0]).toBe(1);
    expect(bytes[bytes.length - 1]).toBe(2);
    await rec.discard();
    expect(existsSync(done!.path)).toBe(false);
    await rec.discard(); // idempotent
  });

  it('over the cap: stops, deletes the file, finish() gives null', async () => {
    const dir = makeTmpDir();
    const rec = new SessionAudioRecorder(dir, 'sess-0002', 100 * 32, silentLogger);
    rec.append(frame(80));
    rec.append(frame(30));
    expect(rec.state).toBe('over_cap');
    expect(await rec.finish()).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('an empty recording gives null and leaves no file', async () => {
    const dir = makeTmpDir();
    const rec = new SessionAudioRecorder(dir, 'sess-0003', 1000, silentLogger);
    expect(await rec.finish()).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('discard while recording deletes the file and ignores later frames', async () => {
    const dir = makeTmpDir();
    const rec = new SessionAudioRecorder(dir, 'sess-0004', 1_000_000, silentLogger);
    rec.append(frame(10));
    await rec.discard();
    rec.append(frame(10));
    expect(readdirSync(dir)).toEqual([]);
    expect(await rec.finish()).toBeNull();
  });
});

describe('sweepTempAudio', () => {
  it('removes .pcm files older than 24 h only', async () => {
    const dir = makeTmpDir();
    const now = Date.now();
    const old = join(dir, 'old.pcm');
    const young = join(dir, 'young.pcm');
    const other = join(dir, 'notes.txt');
    for (const p of [old, young, other]) writeFileSync(p, 'x');
    const past = new Date(now - TEMP_AUDIO_MAX_AGE_MS - 60_000);
    utimesSync(old, past, past);
    utimesSync(other, past, past);
    expect(await sweepTempAudio(dir, silentLogger, now)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['notes.txt', 'young.pcm']);
    expect(statSync(young).size).toBe(1);
  });

  it('startup mode (max age -Infinity) removes every .pcm, fresh ones included', async () => {
    const dir = makeTmpDir();
    writeFileSync(join(dir, 'fresh.pcm'), 'x');
    writeFileSync(join(dir, 'keep.txt'), 'x');
    expect(await sweepTempAudio(dir, silentLogger, Date.now(), Number.NEGATIVE_INFINITY)).toBe(1);
    expect(readdirSync(dir)).toEqual(['keep.txt']);
  });

  it('a missing folder is fine', async () => {
    expect(await sweepTempAudio(join(makeTmpDir(), 'nope'), silentLogger)).toBe(0);
  });
});
