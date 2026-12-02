/**
 * MANUAL end-to-end replay of a meeting recording through a RUNNING backend (ARCHITECTURE §15.9, task KB6).
 * Spends real money when the backend runs with real keys (about $0.01 STT + $0.03 translation and notes per 5 minutes).
 * NOT part of `npm test`. The tests only import the pure helpers of this file and drive it against a mock server.
 *
 *   1. Start the backend yourself, with real keys in .env and speaker labels on:
 *        DIARIZATION=true npm run start -w backend
 *   2. Replay a 2-5 minute multi-speaker recording at real-time speed:
 *        npx tsx backend/scripts/ws-replay.ts meeting.wav --yes
 *
 * What it does, in order: opens /ws as protocol v3, streams the WAV in 100 ms frames at real-time speed, prints every
 * `speakers.update` and every final with its speaker, ends the session, waits for the notes, then calls
 * PATCH /speakers/:id (one name) and POST /speakers/merge (one merge) and re-downloads transcript.md and notes.md to
 * show that the names arrived. It needs no API key itself and never reads .env; the backend holds the keys.
 * Without --yes it only prints the plan and the estimated cost, and exits without any network call.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_ROOT } from '../src/config';
import { WebSocket } from 'ws';
import {
  AUDIO_FORMAT,
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_DURATION_MS,
  LANGUAGE_CODES,
  LATEST_PROTOCOL_VERSION,
  type ConfigResponse,
  type LanguageCode,
  type MeetingNotes,
  type NotesResponse,
  type ServerMessageV3,
  type Speaker,
  type SpeakersChangedResponse,
  type SpeakersResponse,
  type TranscriptSegment,
} from '@p01/shared';

/* ------------------------------------------------------------------ */
/* Pure helpers (unit-tested)                                          */
/* ------------------------------------------------------------------ */

export const USAGE = `Usage: npx tsx backend/scripts/ws-replay.ts <audio.wav> [options] --yes

Replays a recording through a RUNNING backend as protocol v3 at real-time speed, prints speakers and finals,
ends the session, waits for the notes, renames and merges speakers over REST and shows the re-downloaded files.

Options
  --yes                Required. Without it only the plan and the estimated cost are printed (no network call).
  --url <url>          Backend base URL (default http://127.0.0.1:8787).
  --source <lang>      Source language (default tr).
  --target <lang>      Target language (default en).
  --no-diarization     Do not ask for speaker labels (default: ask, config.diarization = true).
  --speed <n>          Replay speed factor (default 1 = real time; tests use more). 0 = as fast as possible.
  --rename <name>      Name given to the first speaker (default "Replay Anna").
  --no-edit            Skip the PATCH / merge steps.
  --notes-timeout <s>  How long to wait for the notes after the end (default 300).
  --out <dir>          Save transcript.md, transcript.txt and notes.md (before and after the edits) there
                       (default <project>/data/replay-out, which git ignores; real meeting text may be in it).
  --help               This text.

Audio: 16 kHz, mono, 16-bit PCM WAV. Convert with:
  ffmpeg -i in.mp3 -ar 16000 -ac 1 -c:a pcm_s16le out.wav

Cost: about $0.002 per audio minute for STT plus about $0.006 per minute for translation and notes
(5 minutes: about $0.01 + $0.03), only when the backend uses real services.`;

/** Under data/ (git-ignored): the saved transcripts come from real recordings and must never be committed. */
export const DEFAULT_OUT_DIR = resolve(PROJECT_ROOT, 'data', 'replay-out');

export interface ReplayArgs {
  file: string;
  url: string;
  source: LanguageCode;
  target: LanguageCode;
  diarization: boolean;
  speed: number;
  rename: string;
  edit: boolean;
  notesTimeoutMs: number;
  /** Directory the transcripts and notes are saved to; null saves nothing. */
  out: string | null;
  yes: boolean;
  help: boolean;
}

export type ParsedArgs = { ok: true; args: ReplayArgs } | { ok: false; error: string };

const isLanguage = (v: string): v is LanguageCode => (LANGUAGE_CODES as readonly string[]).includes(v);

/** Command line -> options. Never throws; unknown options are an error (a typo must not start a paid run). */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const args: ReplayArgs = {
    file: '',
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
  };
  const rest = [...argv];
  /** The value of an option: the next word unless it is another option. */
  const take = (_name: string): string | null => {
    const v = rest[0];
    if (v === undefined || v.startsWith('--')) return null;
    rest.shift();
    return v;
  };
  while (rest.length > 0) {
    const a = rest.shift()!;
    switch (a) {
      case '--yes':
        args.yes = true;
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--no-diarization':
        args.diarization = false;
        break;
      case '--no-edit':
        args.edit = false;
        break;
      case '--url': {
        const v = take(a);
        if (v === null) return { ok: false, error: '--url needs a value.' };
        args.url = v.replace(/\/+$/, '');
        break;
      }
      case '--source':
      case '--target': {
        const v = take(a);
        if (v === null || !isLanguage(v)) return { ok: false, error: `${a} needs a language code (${LANGUAGE_CODES.join(', ')}).` };
        if (a === '--source') args.source = v;
        else args.target = v;
        break;
      }
      case '--speed': {
        const v = take(a);
        const n = v === null ? NaN : Number(v);
        if (!Number.isFinite(n) || n < 0 || n > 1000) return { ok: false, error: '--speed needs a number between 0 and 1000.' };
        args.speed = n;
        break;
      }
      case '--rename': {
        const v = take(a);
        if (v === null) return { ok: false, error: '--rename needs a name.' };
        args.rename = v;
        break;
      }
      case '--notes-timeout': {
        const v = take(a);
        const n = v === null ? NaN : Number(v);
        if (!Number.isFinite(n) || n < 1 || n > 3600) return { ok: false, error: '--notes-timeout needs seconds between 1 and 3600.' };
        args.notesTimeoutMs = Math.round(n * 1000);
        break;
      }
      case '--out': {
        const v = take(a);
        if (v === null) return { ok: false, error: '--out needs a directory.' };
        args.out = v;
        break;
      }
      default:
        if (a.startsWith('--')) return { ok: false, error: `Unknown option ${a}.` };
        if (args.file !== '') return { ok: false, error: 'Only one audio file can be replayed.' };
        args.file = a;
    }
  }
  if (!args.help && args.file === '') return { ok: false, error: 'Missing <audio.wav>.' };
  if (args.source === args.target) return { ok: false, error: '--source and --target must differ.' };
  return { ok: true, args };
}

export interface WavAudio {
  /** Raw PCM (16 kHz, mono, 16-bit little endian), the `data` chunk only. */
  pcm: Buffer;
  durationMs: number;
}

const FFMPEG_HINT = 'Convert it with: ffmpeg -i in.wav -ar 16000 -ac 1 -c:a pcm_s16le out.wav';

/** Minimal RIFF reader for the format the backend wants. Throws an Error with a fix-it message. */
export function parseWav(buf: Buffer): WavAudio {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`Not a WAV file. ${FFMPEG_HINT}`);
  }
  let format: { tag: number; channels: number; rate: number; bits: number } | null = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = { tag: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!format) throw new Error(`WAV file without a fmt chunk before the data. ${FFMPEG_HINT}`);
      if (format.tag !== 1 || format.channels !== AUDIO_FORMAT.channels || format.rate !== AUDIO_FORMAT.sampleRate || format.bits !== 16) {
        throw new Error(
          `Audio must be 16 kHz, mono, 16-bit PCM (this file: ${format.rate} Hz, ${format.channels} channel(s), ${format.bits}-bit, format ${format.tag}). ${FFMPEG_HINT}`,
        );
      }
      // Streaming WAVs may carry 0 or 0xFFFFFFFF as the size: take what is there.
      const available = buf.length - body;
      const length = size === 0 || size > available ? available : size;
      const even = length - (length % 2);
      return { pcm: buf.subarray(body, body + even), durationMs: Math.round(even / 32) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`WAV file without a data chunk. ${FFMPEG_HINT}`);
}

/** Cut PCM into 100 ms frames (the last one may be shorter, always even-sized). */
export function frames(pcm: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < pcm.length; i += AUDIO_FRAME_BYTES) out.push(pcm.subarray(i, Math.min(pcm.length, i + AUDIO_FRAME_BYTES)));
  return out;
}

/** Prices of 2026-12-02 (DECISIONS §6): STT $0.12/h, translation and notes about $0.03 per 5 minutes. */
export const STT_USD_PER_MIN = 0.002;
export const PIPELINE_USD_PER_MIN = 0.006;

export function estimateCostUsd(durationMs: number): { stt: number; pipeline: number; total: number } {
  const minutes = durationMs / 60_000;
  const stt = minutes * STT_USD_PER_MIN;
  const pipeline = minutes * PIPELINE_USD_PER_MIN;
  return { stt, pipeline, total: stt + pipeline };
}

const usd = (n: number): string => `$${n.toFixed(n < 0.1 ? 3 : 2)}`;

const mmss = (ms: number): string => `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

/** The plan printed without --yes. */
export function describePlan(args: ReplayArgs, audio: WavAudio): string[] {
  const cost = estimateCostUsd(audio.durationMs);
  const wall = args.speed === 0 ? 'as fast as possible' : `${mmss(audio.durationMs / args.speed)} at ${args.speed}x`;
  return [
    `Plan: replay ${args.file} (${mmss(audio.durationMs)}, ${(audio.pcm.length / 1024 / 1024).toFixed(1)} MiB) through ${args.url}`,
    `  protocol v${LATEST_PROTOCOL_VERSION}, ${args.source} <-> ${args.target}, speaker labels ${args.diarization ? 'ON' : 'OFF'}, streaming ${wall}`,
    `  then: end the session, wait for the notes${args.edit ? `, rename the first speaker to "${args.rename}", merge, re-download the files` : ''}`,
    `  estimated cost with real services: ${usd(cost.total)} (STT ${usd(cost.stt)} + translation and notes ${usd(cost.pipeline)})`,
    'Nothing was sent. Add --yes to run it (start the backend first: DIARIZATION=true npm run start -w backend).',
  ];
}

/** Lines of a Markdown/plain-text export that show speaker information (header line, first transcript lines, owners). */
export function speakerLines(text: string, limit = 12): string[] {
  const lines = text.split('\n');
  const picked: string[] = [];
  for (const line of lines) {
    if (/^(- )?Speakers: /.test(line) || /^\*\*\[\d\d:\d\d:\d\d\] .+ \([a-z]{2,7}\)\*\*/.test(line) || /^\[\d\d:\d\d:\d\d\] .+ \([a-z]{2,7}\) /.test(line)) {
      picked.push(line);
      if (picked.length >= limit) break;
    }
  }
  return picked;
}

/** Root speakers (not merged) in ordinal order. */
export const rootSpeakers = (speakers: readonly Speaker[]): Speaker[] => speakers.filter((s) => s.mergedInto === null);

export function percentile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
}

/* ------------------------------------------------------------------ */
/* The replay                                                          */
/* ------------------------------------------------------------------ */

export interface ReplayResult {
  sessionId: string;
  finals: TranscriptSegment[];
  speakers: Speaker[];
  speakersUpdates: number;
  notesReady: boolean;
  /** Downloads after the edits. */
  transcriptMd: string;
  notesMd: string | null;
  pipelineMs: { p50: number | null; p95: number | null };
}

export type Out = (line: string) => void;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed with ${res.status}`);
  return (await res.json()) as T;
}

async function send<T>(method: string, url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as T | { error?: { code?: string; message?: string } } | null;
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new Error(`${method} ${url} failed with ${res.status}${e ? ` (${e.code}: ${e.message})` : ''}`);
  }
  return json as T;
}

async function getText(url: string): Promise<{ status: number; text: string }> {
  const res = await fetch(url);
  return { status: res.status, text: await res.text() };
}

/** Run the whole replay against a running backend. Throws on any failure; resolves with what it saw. */
export async function runReplay(args: ReplayArgs, audio: WavAudio, out: Out): Promise<ReplayResult> {
  const base = args.url;
  const config = await getJson<ConfigResponse>(`${base}/api/config`);
  const supported = config.supportedProtocolVersions ?? [config.protocolVersion];
  if (!supported.includes(LATEST_PROTOCOL_VERSION)) {
    throw new Error(`The backend at ${base} does not speak protocol v${LATEST_PROTOCOL_VERSION} (it supports ${supported.join(', ')}).`);
  }
  out(`backend: ${base}  stt=${config.services.stt.provider}(${config.services.stt.mode})  translator=${config.services.translator.mode}  notes=${config.services.notes.mode}  default diarization=${config.features.diarization === true ? 'on' : 'off'}`);
  if (config.services.stt.mode === 'mock') out('NOTE: the backend runs MOCK services: this is not the real check.');

  const finals: TranscriptSegment[] = [];
  let speakers: Speaker[] = [];
  let speakersUpdates = 0;
  const pipeline: number[] = [];
  const notesVariants = new Map<string, string>();
  let sessionId = '';
  let ended = false;
  let notesDone = false;
  let fatal: string | null = null;
  const nameOf = (id: string | undefined): string => {
    if (id === undefined) return '-';
    const s = speakers.find((x) => x.id === id);
    return s ? `${id}${s.displayName ? ` "${s.displayName}"` : ''}` : `${id}?`;
  };

  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`);
  // Every path out of here (timeout, fatal error, a failed REST call) must close the socket: a left-open
  // connection keeps the backend session alive (and, with real services, keeps billing).
  try {
    const waiters: Array<() => void> = [];
    const wake = (): void => waiters.splice(0).forEach((w) => w());
    const waitUntil = async (cond: () => boolean, timeoutMs: number, what: string): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (!cond()) {
        if (fatal) throw new Error(fatal);
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`Timed out waiting for ${what}.`);
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(left, 500));
          waiters.push(() => (clearTimeout(t), resolve()));
        });
      }
    };

    const started = new Date();
    const handle = (m: ServerMessageV3): void => {
      switch (m.type) {
        case 'session.started':
          sessionId = m.sessionId;
          out(`session ${m.sessionId} started, diarization=${m.config.diarization === true ? 'on' : 'off'}`);
          break;
        case 'speakers.update':
          speakers = m.speakers;
          speakersUpdates++;
          out(`speakers.update #${speakersUpdates}: ${m.speakers.map((s) => `${s.id}${s.mergedInto ? `->${s.mergedInto}` : ''}${s.displayName ? ` "${s.displayName}"` : ''}`).join(', ')}`);
          break;
        case 'transcript.final':
          finals.push(m.segment);
          out(`[${mmss(m.segment.startMs)}] ${nameOf(m.segment.speakerId)} (${m.segment.language ?? '??'}) ${m.segment.text}`);
          break;
        case 'translation.final':
          pipeline.push(m.pipelineMs);
          out(`      -> (${m.language}) ${m.text}   [${m.pipelineMs} ms]`);
          break;
        case 'translation.failed':
          out(`      -> translation failed: ${m.error.code}`);
          break;
        case 'status':
          out(`status: stt=${m.stt} translation=${m.translation} state=${m.state}`);
          break;
        case 'error':
          out(`${m.fatal ? 'FATAL ' : ''}error ${m.error.code}: ${m.error.message}`);
          if (m.fatal) fatal = `${m.error.code}: ${m.error.message}`;
          break;
        case 'session.ended':
          ended = true;
          out(`session ended (${m.reason}), ${m.segmentCount} segments`);
          for (const v of m.notes.variants) notesVariants.set(v.language, v.status);
          break;
        case 'notes.status':
          for (const v of m.notes.variants) notesVariants.set(v.language, v.status);
          out(`notes: ${m.notes.variants.map((v) => `${v.language}=${v.status}`).join(' ')}`);
          break;
        case 'notes.ready':
          out(`notes ready (${m.notes.language}): ${m.notes.title}`);
          break;
        default:
          break;
      }
      if ([...notesVariants.values()].length > 0 && [...notesVariants.values()].every((s) => s === 'ready' || s === 'failed')) notesDone = true;
      wake();
    };
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        handle(JSON.parse(data.toString()) as ServerMessageV3);
      } catch {
        /* ignore a malformed frame: the next one carries on */
      }
    });
    ws.on('close', (code) => {
      if (!ended) fatal ??= `The connection closed early (code ${code}).`;
      wake();
    });
    ws.on('error', (err) => {
      fatal ??= `WebSocket error: ${(err as Error).message}`;
      wake();
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    ws.send(
      JSON.stringify({
        type: 'session.start',
        protocolVersion: LATEST_PROTOCOL_VERSION,
        config: { sourceLanguage: args.source, targetLanguage: args.target, audioSources: ['mic'], ...(args.diarization ? { diarization: true } : {}) },
        audio: { ...AUDIO_FORMAT },
      }),
    );
    await waitUntil(() => sessionId !== '', 30_000, 'session.started');

    // Stream at real-time speed: frame i is due i * 100 ms / speed after the start (no drift).
    const all = frames(audio.pcm);
    out(`streaming ${all.length} frames (${mmss(audio.durationMs)}) at ${args.speed === 0 ? 'full' : `${args.speed}x`} speed`);
    const t0 = Date.now();
    for (const [i, frame] of all.entries()) {
      if (fatal) throw new Error(fatal);
      if (args.speed > 0) {
        const due = t0 + (i * AUDIO_FRAME_DURATION_MS) / args.speed;
        const wait = due - Date.now();
        if (wait > 0) await sleep(wait);
      } else if (i % 50 === 0) await sleep(0);
      ws.send(frame);
    }
    // Give the last speech time to be finalized, then end the meeting.
    await sleep(args.speed === 0 ? 300 : 2500);
    ws.send(JSON.stringify({ type: 'session.end' }));
    await waitUntil(() => ended, 60_000, 'session.ended');
    await waitUntil(() => notesDone, args.notesTimeoutMs, 'the notes');
    ws.close();

    const downloads = {
      md: `${base}/api/sessions/${sessionId}/transcript?format=md`,
      txt: `${base}/api/sessions/${sessionId}/transcript?format=txt`,
      notes: `${base}/api/sessions/${sessionId}/notes?format=md`,
    };
    const saveOut = (name: string, text: string): void => {
      if (args.out === null) return;
      mkdirSync(resolve(args.out), { recursive: true });
      writeFileSync(join(resolve(args.out), name), text, 'utf8');
    };

    const before = await getText(downloads.md);
    saveOut('transcript.before.md', before.text);
    out('--- transcript.md before the edits ---');
    for (const l of speakerLines(before.text, 6)) out(l);

    const listed = await getJson<SpeakersResponse>(`${base}/api/sessions/${sessionId}/speakers`);
    speakers = listed.speakers;
    const roots = rootSpeakers(speakers);
    out(`speakers over REST: ${speakers.length} (${roots.length} after merges)`);

    if (args.edit && roots.length > 0) {
      const first = roots[0]!;
      const renamed = await send<SpeakersChangedResponse>('PATCH', `${base}/api/sessions/${sessionId}/speakers/${first.id}`, { displayName: args.rename });
      out(`PATCH ${first.id} -> "${args.rename}"  notesStale=${renamed.notesStale}`);
      speakers = renamed.speakers;
      if (roots.length >= 2) {
        const last = roots[roots.length - 1]!;
        const merged = await send<SpeakersChangedResponse>('POST', `${base}/api/sessions/${sessionId}/speakers/merge`, { from: [last.id], into: first.id });
        out(`POST merge ${last.id} -> ${first.id}  notesStale=${merged.notesStale}`);
        speakers = merged.speakers;
      } else out('only one speaker was found: no merge to try');
    } else if (args.edit) out('no speakers were found (does the backend run with DIARIZATION and real services?): skipping the edits');

    const after = await getText(downloads.md);
    const afterTxt = await getText(downloads.txt);
    const notes = await getText(downloads.notes);
    saveOut('transcript.md', after.text);
    saveOut('transcript.txt', afterTxt.text);
    if (notes.status === 200) saveOut('notes.md', notes.text);
    out('--- transcript.md after the edits ---');
    for (const l of speakerLines(after.text, 8)) out(l);
    out('--- transcript.txt after the edits ---');
    for (const l of speakerLines(afterTxt.text, 4)) out(l);
    if (notes.status === 200) {
      out('--- notes.md (action items and speakers) ---');
      for (const l of notes.text.split('\n').filter((x) => /^\|[^-]/.test(x) || /_\(.+\)_/.test(x)).slice(0, 10)) out(l);
    } else out(`notes.md is not available (HTTP ${notes.status})`);

    const notesJson = await getJson<NotesResponse>(`${base}/api/sessions/${sessionId}/notes`);
    const owners = notesJson.finalNotes.flatMap((n: MeetingNotes) => n.actionItems.map((a) => a.ownerSpeakerId).filter((x): x is string => x !== undefined));
    out(`summary: ${finals.length} finals, ${finals.filter((s) => s.speakerId !== undefined).length} with a speaker, ${roots.length} speaker(s), ${speakersUpdates} speakers.update, ${owners.length} action item owner(s) with a speaker id, wall time ${Math.round((Date.now() - started.getTime()) / 1000)} s`);
    const p50 = percentile(pipeline, 0.5);
    const p95 = percentile(pipeline, 0.95);
    out(`translation pipeline latency p50/p95: ${p50 ?? '-'} / ${p95 ?? '-'} ms`);

    return {
      sessionId,
      finals,
      speakers,
      speakersUpdates,
      notesReady: notesDone,
      transcriptMd: after.text,
      notesMd: notes.status === 200 ? notes.text : null,
      pipelineMs: { p50, p95 },
    };
  } finally {
    if (ws.readyState === WebSocket.OPEN) {
      // A run that failed half way must not leave the meeting running (and billing): end it, then close gracefully.
      if (sessionId !== '' && !ended) {
        try {
          ws.send(JSON.stringify({ type: 'session.end' }));
        } catch {
          /* the socket is going away anyway */
        }
      }
      ws.close();
      setTimeout(() => ws.terminate(), 2000).unref(); // a peer that never answers the close handshake
    } else if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export async function main(argv: readonly string[], out: Out = console.log): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    console.error(`${parsed.error}\n\n${USAGE}`);
    return 2;
  }
  const { args } = parsed;
  if (args.help) {
    out(USAGE);
    return 0;
  }
  let audio: WavAudio;
  try {
    audio = parseWav(readFileSync(args.file));
  } catch (err) {
    console.error(`Cannot use ${args.file}: ${(err as Error).message}`);
    return 2;
  }
  if (!args.yes) {
    for (const line of describePlan(args, audio)) out(line);
    return 1;
  }
  for (const line of describePlan(args, audio).slice(0, -1)) out(line);
  try {
    await runReplay(args, audio, out);
    return 0;
  } catch (err) {
    console.error(`FAILED: ${(err as Error).message}`);
    return 1;
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`FAILED: ${(err as Error).message}`);
      process.exit(1);
    },
  );
}
