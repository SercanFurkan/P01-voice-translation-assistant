import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NotesResponse, SessionInfoResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, getDownload, getJson, request } from './meeting-harness';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const FIXTURES = fileURLToPath(new URL('../fixtures/legacy-v1/', import.meta.url));
const READY = 'bbbbbbbb-0000-4000-8000-000000000001';
const FAILED = 'bbbbbbbb-0000-4000-8000-000000000002';
const INTERRUPTED = 'bbbbbbbb-0000-4000-8000-000000000003';

/** A fresh DATA_DIR holding a copy of the v1 fixture folders. */
async function legacyDataDir() {
  const dataDir = await mkdtemp(join(tmpdir(), 'p01-legacy-'));
  await mkdir(join(dataDir, 'sessions'), { recursive: true });
  await cp(FIXTURES, join(dataDir, 'sessions'), { recursive: true });
  return dataDir;
}

/** name → sha256 of every file in a session folder. */
async function hashFolder(dataDir: string, id: string) {
  const dir = join(dataDir, 'sessions', id);
  const entries: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    entries[name] = createHash('sha256').update(await readFile(join(dir, name))).digest('hex');
  }
  return entries;
}

it('serves a v1 session with a ready summary as final notes, without rewriting any file', async () => {
  const dataDir = await legacyDataDir();
  const before = await hashFolder(dataDir, READY);
  const { app } = await boot({ dataDir });
  const base = `/api/sessions/${READY}`;

  const info = await getJson<SessionInfoResponse>(app, base);
  expect(info).toMatchObject({ state: 'ended', segmentCount: 2, config: { notesLanguages: ['en'], liveNotes: false } });
  expect(info.notes.variants).toEqual([{ language: 'en', origin: 'generated', status: 'ready', error: null }]);

  const body = await getJson<NotesResponse>(app, `${base}/notes`);
  expect(body.liveNotes).toBeNull();
  expect(body.finalNotes).toHaveLength(1);
  expect(body.finalNotes[0]).toMatchObject({
    sessionId: READY, kind: 'final', language: 'en', origin: 'generated', translatedFrom: null,
    title: 'Release planning', overview: 'The team agreed to ship on Friday.',
    keyPoints: [{ text: 'Tests are complete', sourceSegmentIds: [] }, { text: 'No critical bugs', sourceSegmentIds: [] }],
    decisions: [{ text: 'Ship version 2 on Friday', sourceSegmentIds: ['seg-000001'] }],
    actionItems: [
      { owner: 'Ahmet', task: 'Update the docs', due: 'Friday' },
      { owner: null, task: 'Send the notes', due: null },
    ],
    openQuestions: [],
    coveredSegmentCount: 2,
    model: 'claude-opus-5-5',
  });

  const notesMd = await getDownload(app, `${base}/notes?format=md`, 'text/markdown');
  expect(notesMd.body).toContain('# Release planning');
  expect(notesMd.body).toContain('Update the docs');
  expect(notesMd.body).toContain('Not stated');
  const enOnly = await getDownload(app, `${base}/notes?format=md&lang=en`, 'text/markdown');
  expect(enOnly.body).toBe(notesMd.body);

  const transcript = await getDownload(app, info.downloads.markdown, 'text/markdown');
  expect(transcript.body).toContain('Release planning');
  expect(transcript.body).toContain('Merhaba, herkese günaydın.');
  expect(transcript.body).toContain('Hello, good morning everyone.');
  const text = await getDownload(app, info.downloads.text, 'text/plain');
  expect(text.body).toContain('Release planning');

  expect(await hashFolder(dataDir, READY)).toEqual(before);
});

it('maps a failed v1 summary to a failed notes variant and keeps the folder untouched', async () => {
  const dataDir = await legacyDataDir();
  const before = await hashFolder(dataDir, FAILED);
  const { app } = await boot({ dataDir });
  const body = await getJson<NotesResponse>(app, `/api/sessions/${FAILED}/notes`);
  expect(body.finalNotes).toEqual([]);
  expect(body.notes.variants[0]).toMatchObject({
    language: 'en', status: 'failed', error: { code: 'NOTES_TIMEOUT', retryable: true },
  });
  expect((await request(app, `/api/sessions/${FAILED}/notes?format=md`)).status).toBe(404);
  const transcript = await getDownload(app, `/api/sessions/${FAILED}/transcript?format=md`, 'text/markdown');
  expect(transcript.body).toContain('Merhaba, herkese günaydın.');
  expect(await hashFolder(dataDir, FAILED)).toEqual(before);
});

it('turns an interrupted pending v1 summary into a retryable failure', async () => {
  const dataDir = await legacyDataDir();
  const before = await hashFolder(dataDir, INTERRUPTED);
  const { app } = await boot({ dataDir });
  const body = await getJson<NotesResponse>(app, `/api/sessions/${INTERRUPTED}/notes`);
  expect(body.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
  expect(await hashFolder(dataDir, INTERRUPTED)).toEqual(before);
});

it('never rewrites a v1 folder on the db backend: a POST regenerates in the database only', async () => {
  const dataDir = await legacyDataDir();
  const failedBefore = await hashFolder(dataDir, FAILED);
  const readyBefore = await hashFolder(dataDir, READY);
  const { app } = await boot({ dataDir });
  const base = `/api/sessions/${FAILED}/notes`;

  expect((await request(app, base, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, base)).notes.variants[0]?.status).toBe('ready');
  expect((await getDownload(app, `${base}?format=md`, 'text/markdown')).body).toContain('# Mock notes');

  const readyBase = `/api/sessions/${READY}/notes`;
  expect((await request(app, readyBase, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, readyBase)).finalNotes[0]?.title).toBe('Mock notes');
  expect((await request(app, `${readyBase}/tr`, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, readyBase)).finalNotes.map(({ language }) => language))
    .toEqual(['en', 'tr']);

  // Give any stray late write a chance to land, then compare every source file byte for byte.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await hashFolder(dataDir, FAILED)).toEqual(failedBefore);
  expect(await hashFolder(dataDir, READY)).toEqual(readyBefore);
});

it('rewrites a v1 folder as v2 only on a POST, keeping summary.json byte-identical (files storage)', async () => {
  const dataDir = await legacyDataDir();
  const before = await hashFolder(dataDir, FAILED);
  const readyBefore = await hashFolder(dataDir, READY);
  const { app } = await boot({ dataDir, env: { STORAGE_BACKEND: 'files' } });
  const base = `/api/sessions/${FAILED}/notes`;

  expect((await request(app, base, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, base)).notes.variants[0]?.status).toBe('ready');
  // The REST view can lead the disk by a few ms: wait for the atomic write to land.
  await expect.poll(async () => Object.keys(await hashFolder(dataDir, FAILED))).toEqual(
    expect.arrayContaining(['notes.json', 'notes.md', 'session.json', 'segments.jsonl']));
  await expect.poll(async () => (JSON.parse(await readFile(join(dataDir, 'sessions', FAILED, 'session.json'), 'utf8'))).notes?.variants?.[0]?.status).toBe('ready');
  const after = await hashFolder(dataDir, FAILED);
  expect(Object.keys(after)).toEqual(expect.arrayContaining(['notes.json', 'notes.md', 'session.json', 'segments.jsonl']));
  expect(after['segments.jsonl']).toBe(before['segments.jsonl']);
  expect(JSON.parse(await readFile(join(dataDir, 'sessions', FAILED, 'session.json'), 'utf8')).notes.variants[0].status).toBe('ready');
  const notesMd = await getDownload(app, `${base}?format=md`, 'text/markdown');
  expect(notesMd.body).toContain('# Mock notes');

  // A ready legacy session: regenerate keeps summary.json (read-only, never deleted or rewritten).
  const readyBase = `/api/sessions/${READY}/notes`;
  expect((await request(app, readyBase, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, readyBase)).finalNotes[0]?.title).toBe('Mock notes');
  await expect.poll(async () => Object.keys(await hashFolder(dataDir, READY))).toContain('notes.json');
  const readyAfter = await hashFolder(dataDir, READY);
  expect(readyAfter['summary.json']).toBe(readyBefore['summary.json']);
  expect(readyAfter['summary.md']).toBe(readyBefore['summary.md']);
  expect(readyAfter['notes.json']).toBeDefined();

  // The translation of a legacy session works too (notes language en → add tr).
  expect((await request(app, `${readyBase}/tr`, 'POST')).status).toBe(202);
  await expect.poll(async () => (await getJson<NotesResponse>(app, readyBase)).finalNotes.map(({ language }) => language))
    .toEqual(['en', 'tr']);
});
