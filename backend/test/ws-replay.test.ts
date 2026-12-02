import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SttStreamHandlers, SttStreamOptions, SttStream } from '@p01/shared';
import type { RunningApp } from '../src/app';
import {
  DEFAULT_OUT_DIR,
  USAGE,
  describePlan,
  estimateCostUsd,
  frames,
  main,
  parseArgs,
  parseWav,
  percentile,
  rootSpeakers,
  runReplay,
  speakerLines,
  type ReplayArgs,
} from '../scripts/ws-replay';
import { startTestApp } from './helpers/app';
import { createFakeServices, FakeNotesGenerator } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { makeTmpDir } from './helpers/tmp';

/** A WAV file in memory: `chunks` between the fmt chunk and the end, `dataSize` overrides the declared data size. */
function wav(opts: { rate?: number; channels?: number; bits?: number; tag?: number; seconds?: number; dataSize?: number; extra?: Buffer } = {}): Buffer {
  const { rate = 16000, channels = 1, bits = 16, tag = 1, seconds = 1 } = opts;
  const data = Buffer.alloc(Math.round(rate * channels * (bits / 8) * seconds));
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'ascii');
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(tag, 8);
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(rate, 12);
  fmt.writeUInt32LE((rate * channels * bits) / 8, 16);
  fmt.writeUInt16LE((channels * bits) / 8, 20);
  fmt.writeUInt16LE(bits, 22);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(4 + fmt.length + (opts.extra?.length ?? 0) + 8 + data.length, 4);
  head.write('WAVE', 8, 'ascii');
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(opts.dataSize ?? data.length, 4);
  return Buffer.concat([head, fmt, opts.extra ?? Buffer.alloc(0), dataHead, data]);
}

const baseArgs = (over: Partial<ReplayArgs> = {}): ReplayArgs => {
  const parsed = parseArgs(['meeting.wav', '--yes']);
  if (!parsed.ok) throw new Error(parsed.error);
  // Tests never write into the repository's data/ directory.
  return { ...parsed.args, out: null, ...over };
};

describe('default output directory', () => {
  it('lives under data/ of the project (git ignores it): saved transcripts come from real recordings', () => {
    expect(DEFAULT_OUT_DIR).toBe(resolve(__dirname, '..', '..', 'data', 'replay-out'));
  });
});

describe('parseArgs', () => {
  it('defaults: real-time, v3 diarization on, local backend, edits on, not confirmed', () => {
    const r = parseArgs(['meeting.wav']);
    expect(r).toEqual({
      ok: true,
      args: {
        file: 'meeting.wav',
        url: 'http://127.0.0.1:8787',
        source: 'tr',
        target: 'en',
        diarization: true,
        speed: 1,
        rename: 'Replay Anna',
        edit: true,
        notesTimeoutMs: 300_000,
        out: DEFAULT_OUT_DIR,
        yes: false,
        help: false,
      },
    });
  });

  it('reads every option', () => {
    const r = parseArgs(['a.wav', '--yes', '--url', 'http://localhost:9000/', '--source', 'en', '--target', 'de', '--no-diarization', '--speed', '4', '--rename', 'Zed', '--no-edit', '--notes-timeout', '20', '--out', 'results']);
    expect(r).toMatchObject({
      ok: true,
      args: { yes: true, url: 'http://localhost:9000', source: 'en', target: 'de', diarization: false, speed: 4, rename: 'Zed', edit: false, notesTimeoutMs: 20_000, out: 'results' },
    });
  });

  it('--help needs no file', () => {
    expect(parseArgs(['--help'])).toMatchObject({ ok: true, args: { help: true } });
  });

  it.each([
    ['no file', []],
    ['two files', ['a.wav', 'b.wav']],
    ['unknown option (a typo must not start a paid run)', ['a.wav', '--yess']],
    ['--url without a value', ['a.wav', '--url']],
    ['--url followed by another option', ['a.wav', '--url', '--yes']],
    ['bad language', ['a.wav', '--source', 'xx']],
    ['same languages', ['a.wav', '--source', 'tr', '--target', 'tr']],
    ['bad speed', ['a.wav', '--speed', 'fast']],
    ['negative speed', ['a.wav', '--speed', '-1']],
    ['bad timeout', ['a.wav', '--notes-timeout', '0']],
  ])('error: %s', (_name, argv) => {
    expect(parseArgs(argv)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});

describe('parseWav', () => {
  it('reads 16 kHz mono 16-bit PCM and reports the duration', () => {
    const audio = parseWav(wav({ seconds: 2.5 }));
    expect(audio.durationMs).toBe(2500);
    expect(audio.pcm.length).toBe(80_000);
  });

  it('skips chunks before data (LIST) and honours a streaming data size of 0 or 0xFFFFFFFF', () => {
    const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]);
    expect(parseWav(wav({ extra: list })).durationMs).toBe(1000);
    expect(parseWav(wav({ dataSize: 0 })).durationMs).toBe(1000);
    expect(parseWav(wav({ dataSize: 0xffffffff })).durationMs).toBe(1000);
  });

  it.each([
    ['44.1 kHz', { rate: 44100 }],
    ['stereo', { channels: 2 }],
    ['8-bit', { bits: 8 }],
    ['float', { tag: 3 }],
  ])('rejects %s with the ffmpeg command', (_name, over) => {
    expect(() => parseWav(wav(over))).toThrow(/ffmpeg -i in.wav -ar 16000 -ac 1 -c:a pcm_s16le out.wav/);
  });

  it('rejects files that are not WAV or have no data', () => {
    expect(() => parseWav(Buffer.from('not a wav file at all, definitely not, no way, really not'))).toThrow(/Not a WAV/);
    const noData = wav();
    expect(() => parseWav(noData.subarray(0, 36))).toThrow();
  });
});

describe('small helpers', () => {
  it('frames cuts 100 ms frames, last one shorter and even', () => {
    const f = frames(Buffer.alloc(3200 * 2 + 1000));
    expect(f.map((x) => x.length)).toEqual([3200, 3200, 1000]);
    expect(frames(Buffer.alloc(0))).toEqual([]);
  });

  it('estimateCostUsd: about $0.01 STT + $0.03 pipeline for 5 minutes', () => {
    const c = estimateCostUsd(5 * 60_000);
    expect(c.stt).toBeCloseTo(0.01, 5);
    expect(c.pipeline).toBeCloseTo(0.03, 5);
    expect(c.total).toBeCloseTo(0.04, 5);
  });

  it('describePlan shows the file, the duration, the cost and says that nothing was sent', () => {
    const lines = describePlan(baseArgs({ file: 'm.wav' }), parseWav(wav({ seconds: 120 })));
    const text = lines.join('\n');
    expect(text).toContain('m.wav');
    expect(text).toContain('02:00');
    expect(text).toMatch(/\$0\.0\d/);
    expect(text).toContain('Nothing was sent');
    expect(text).toContain('DIARIZATION=true npm run start -w backend');
  });

  it('speakerLines picks the header and speaker-prefixed transcript lines of md and txt', () => {
    const md = ['# T', '- Speakers: A, B', '', '**[00:00:05] A (tr)** hi', '> **(en)** hello', '**[00:00:06] (tr)** nobody'].join('\n');
    expect(speakerLines(md)).toEqual(['- Speakers: A, B', '**[00:00:05] A (tr)** hi']);
    const txt = ['Speakers: A, B', '[00:00:05] A (tr) hi', '           (en) hello'].join('\n');
    expect(speakerLines(txt)).toEqual(['Speakers: A, B', '[00:00:05] A (tr) hi']);
    expect(speakerLines(md, 1)).toHaveLength(1);
  });

  it('percentile and rootSpeakers', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5, 1, 3], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4], 0.95)).toBe(4);
    expect(rootSpeakers([{ mergedInto: null }, { mergedInto: 'x' }] as never)).toHaveLength(1);
  });
});

describe('main: it refuses to run without --yes', () => {
  const file = (): string => {
    const dir = makeTmpDir('p01-replay-');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'm.wav');
    writeFileSync(path, wav({ seconds: 3 }));
    return path;
  };

  afterEach(() => vi.restoreAllMocks());

  it('prints the plan, returns a non-zero code and makes no network call at all', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const lines: string[] = [];
    const code = await main([file()], (l) => lines.push(l));
    expect(code).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('Add --yes to run it');
    expect(lines.join('\n')).toContain('estimated cost');
  });

  it('--help prints the usage and runs nothing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const lines: string[] = [];
    expect(await main(['--help'], (l) => lines.push(l))).toBe(0);
    expect(lines.join('\n')).toBe(USAGE);
    expect(USAGE).toContain('--yes');
    expect(USAGE).toContain('ffmpeg');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a missing or unusable file, or bad options, is exit code 2 without a network call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['/does/not/exist.wav', '--yes'])).toBe(2);
    expect(await main([])).toBe(2);
    const bad = join(makeTmpDir('p01-replay-'), 'bad.wav');
    mkdirSync(join(bad, '..'), { recursive: true });
    writeFileSync(bad, wav({ rate: 44100 }));
    expect(await main([bad, '--yes'])).toBe(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/** A fake STT that "hears" one 2 s sentence per 2 s of audio, speaker label alternating 1 and 2. */
class TalkingStt extends FakeStt {
  override async openStream(options: SttStreamOptions, handlers: SttStreamHandlers): Promise<SttStream> {
    const stream = await super.openStream(options, handlers);
    let bytes = 0;
    let n = 0;
    const write = stream.write.bind(stream);
    stream.write = (pcm: Uint8Array): void => {
      write(pcm);
      bytes += pcm.length;
      while (bytes >= (n + 1) * 64_000) {
        n++;
        const speaker = options.diarization ? String(((n - 1) % 2) + 1) : undefined;
        (stream as unknown as { final: FakeStt['current']['final'] }).final(`Sentence ${n}.`, 'tr', (n - 1) * 2000, n * 2000, speaker);
      }
    };
    return stream;
  }
}

describe('runReplay against a running backend (mock services, offline)', () => {
  let app: RunningApp | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('streams as v3, shows speakers and finals, renames, merges and shows the names in the downloads', async () => {
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt() }));
    const lines: string[] = [];
    const outDir = join(makeTmpDir('p01-replay-out-'), 'out');
    const result = await runReplay(baseArgs({ url: app.url, speed: 0, out: outDir, notesTimeoutMs: 10_000 }), parseWav(wav({ seconds: 7 })), (l) => lines.push(l));
    const text = lines.join('\n');

    expect(result.finals.length).toBeGreaterThanOrEqual(3);
    expect(result.finals.every((f) => f.speakerId !== undefined)).toBe(true);
    expect(result.speakersUpdates).toBeGreaterThanOrEqual(2);
    expect(text).toContain('speakers.update #1: spk-1');
    expect(text).toMatch(/\[00:0\d\] spk-1 \(tr\) Sentence 1\./);
    expect(text).toContain('PATCH spk-1 -> "Replay Anna"');
    expect(text).toContain('POST merge spk-2 -> spk-1');
    expect(text).toContain('MOCK services');

    // after the edits both speakers are one root named by the user
    expect(rootSpeakers(result.speakers).map((s) => s.displayName)).toEqual(['Replay Anna']);
    expect(result.transcriptMd).toContain('- Speakers: Replay Anna\n');
    expect(result.transcriptMd).toContain('**[00:00:00] Replay Anna (tr)** Sentence 1.');
    expect(result.notesReady).toBe(true);
    expect(result.notesMd).not.toBeNull();
    expect(text).toContain('summary:');

    const { readFileSync } = await import('node:fs');
    expect(readFileSync(join(outDir, 'transcript.md'), 'utf8')).toContain('Replay Anna');
    expect(readFileSync(join(outDir, 'transcript.before.md'), 'utf8')).toContain('Speaker 1');
  }, 20_000);

  it('--no-diarization: finals have no speaker and the edit steps are skipped with a message', async () => {
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt() }));
    const lines: string[] = [];
    const result = await runReplay(baseArgs({ url: app.url, speed: 0, diarization: false, notesTimeoutMs: 10_000 }), parseWav(wav({ seconds: 7 })), (l) => lines.push(l));
    expect(result.finals.every((f) => f.speakerId === undefined)).toBe(true);
    expect(result.speakers).toEqual([]);
    expect(lines.join('\n')).toContain('no speakers were found');
  }, 20_000);

  it('--no-edit leaves the names alone', async () => {
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt() }));
    const result = await runReplay(baseArgs({ url: app.url, speed: 0, edit: false, notesTimeoutMs: 10_000 }), parseWav(wav({ seconds: 7 })), () => {});
    expect(result.transcriptMd).toContain('Speaker 1');
    expect(result.speakers.every((s) => s.displayName === null && s.mergedInto === null)).toBe(true);
  }, 20_000);

  it('closes the WebSocket when the run fails half way (notes never arrive: timeout)', async () => {
    const notes = new FakeNotesGenerator();
    notes.impl = () => new Promise(() => {}); // never resolves
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt(), notes }));
    await expect(
      runReplay(baseArgs({ url: app.url, speed: 0, notesTimeoutMs: 1000 }), parseWav(wav({ seconds: 7 })), () => {}),
    ).rejects.toThrow(/Timed out waiting for the notes/);
    // the client closed its socket: the backend sees no connection left
    for (let i = 0; i < 50 && app.gateway.connectionCount > 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(app.gateway.connectionCount).toBe(0);
  }, 20_000);

  it('a run that fails after the session started ends the meeting on the backend before closing', async () => {
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt() }));
    let id = '';
    await expect(
      runReplay(baseArgs({ url: app.url, speed: 0, notesTimeoutMs: 10_000 }), parseWav(wav({ seconds: 7 })), (l) => {
        const m = /^session (\S+) started/.exec(l);
        if (m) id = m[1]!;
        if (l.startsWith('streaming ')) throw new Error('boom while streaming');
      }),
    ).rejects.toThrow(/boom/);
    expect(id).not.toBe('');
    let state = '';
    for (let i = 0; i < 100 && state !== 'ended'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      state = (await app.context.sessions.find(id))?.state ?? '';
    }
    expect(state).toBe('ended');
    expect(app.gateway.connectionCount).toBe(0);
  }, 20_000);

  it('fails clearly when the backend is not reachable or does not speak v3', async () => {
    await expect(runReplay(baseArgs({ url: 'http://127.0.0.1:9' }), parseWav(wav()), () => {})).rejects.toThrow();
    app = await startTestApp({}, createFakeServices({ stt: new TalkingStt() }));
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const res = await real(input, init);
      if (String(input).endsWith('/api/config')) {
        const body = (await res.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, protocolVersion: 2, supportedProtocolVersions: [2] }), { status: 200 });
      }
      return res;
    });
    await expect(runReplay(baseArgs({ url: app.url }), parseWav(wav()), () => {})).rejects.toThrow(/does not speak protocol v3/);
    vi.restoreAllMocks();
  });
});
