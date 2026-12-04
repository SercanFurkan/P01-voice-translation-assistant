import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NotesResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { boot, FAST_LIVE_NOTES, getDownload, getJson, request, startMeeting } from './meeting-harness';

const SENTENCE_FRAMES = 30;
/** The live scheduler ticks every few seconds, so live notes need more than the default wait. */
const LIVE_WAIT_MS = 15_000;

it.each(['db', 'files'] as const)('runs the v2 notes flow: live draft, primary + translated final notes, files and downloads (%s storage)', async (backend) => {
  const files = backend === 'files';
  const { app, dataDir } = await boot({ env: { ...FAST_LIVE_NOTES, STORAGE_BACKEND: backend } });
  const { client, started } = await startMeeting(app, ['tr', 'en']);
  const { sessionId } = started;
  const sessionDir = join(dataDir, 'sessions', sessionId);
  expect(started.config).toMatchObject({ notesLanguages: ['tr', 'en'], liveNotes: true });
  expect(started.services.liveNotes).toMatchObject({ mode: 'mock', enabled: true });

  client.sendAudio(SENTENCE_FRAMES);
  const first = await client.waitFor('transcript.final');
  client.sendAudio(SENTENCE_FRAMES);
  const second = await client.waitFor('transcript.final', ({ segment }) => segment.index === 1);
  await client.waitFor('translation.final', (message) => message.segmentId === second.segment.id);

  // Live draft: primary language only, replaces the previous draft, never a final.
  const live = await client.waitFor('notes.live', () => true, undefined, LIVE_WAIT_MS);
  expect(live.notes).toMatchObject({ sessionId, kind: 'live', language: 'tr', title: 'Mock live notes' });
  expect(live.notes.keyPoints.every(({ text }) => text.startsWith('[live] '))).toBe(true);
  expect(live.notes.coveredSegmentCount).toBeGreaterThanOrEqual(1);
  expect(client.ofType('status').some((message) => message.liveNotes === 'ok')).toBe(true);
  expect(first.segment.index).toBe(0);

  client.send({ type: 'session.end' });
  const ended = await client.waitFor('session.ended');
  expect(ended.notes.variants).toEqual([
    { language: 'tr', origin: 'generated', status: 'pending', error: null },
    { language: 'en', origin: 'translated', status: 'pending', error: null },
  ]);

  // Order contract (§12.3): ended(all pending) → ready(tr) → status(tr ready, en pending) → ready(en) → status(both ready).
  const readyTr = await client.waitFor('notes.ready', ({ notes }) => notes.language === 'tr');
  expect(readyTr.notes).toMatchObject({ kind: 'final', origin: 'generated', translatedFrom: null, title: 'Mock notes' });
  const statusTr = await client.waitFor('notes.status', ({ notes }) => notes.variants[0]?.status === 'ready', readyTr);
  expect(statusTr.notes.variants.map(({ status }) => status)).toEqual(['ready', 'pending']);
  const readyEn = await client.waitFor('notes.ready', ({ notes }) => notes.language === 'en', statusTr, 10_000);
  expect(readyEn.notes).toMatchObject({ kind: 'final', origin: 'translated', translatedFrom: 'tr' });
  expect(readyEn.notes.title).toBe('[en] Mock notes');
  const statusBoth = await client.waitFor('notes.status', ({ notes }) =>
    notes.variants.every(({ status }) => status === 'ready'), readyEn);
  expect(client.messages.indexOf(readyEn)).toBeLessThan(client.messages.indexOf(statusBoth));

  // No live draft may arrive after the primary final notes.
  const afterPrimary = client.messages.slice(client.messages.indexOf(readyTr) + 1);
  expect(afterPrimary.some((message) => message.type === 'notes.live')).toBe(false);
  expect(client.ofType('error')).toEqual([]);

  // Files (files backend only; the db backend never creates a folder).
  if (!files) await expect(access(sessionDir)).rejects.toThrow();
  if (files) {
    for (const file of ['session.json', 'segments.jsonl', 'notes.json', 'notes.md', 'transcript.md', 'transcript.txt']) {
      await access(join(sessionDir, file));
    }
    const stored = JSON.parse(await readFile(join(sessionDir, 'notes.json'), 'utf8'));
    expect(stored).toMatchObject({ version: 1 });
    expect(stored.final.map((notes: { language: string }) => notes.language)).toEqual(['tr', 'en']);
    expect(JSON.parse(await readFile(join(sessionDir, 'session.json'), 'utf8')).notes.variants).toMatchObject([
      { status: 'ready' }, { status: 'ready' },
    ]);
  }

  // REST JSON.
  const notesPath = `/api/sessions/${sessionId}/notes`;
  const body = await getJson<NotesResponse>(app, notesPath);
  expect(body.finalNotes.map(({ language }) => language)).toEqual(['tr', 'en']);
  expect(body.notes).toEqual(statusBoth.notes);
  expect(body.liveNotes).toMatchObject({ kind: 'live' });

  // Markdown downloads: all, per language, default = all, download link from the session.
  const all = await getDownload(app, `${notesPath}?format=md&lang=all`, 'text/markdown');
  expect(all.body).toContain('# Mock notes');
  expect(all.body).toContain('# [en] Mock notes');
  expect(all.filename).toMatch(/^notes-\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{8}\.md$/);
  expect((await getDownload(app, `${notesPath}?format=md`, 'text/markdown')).body).toBe(all.body);
  expect((await getDownload(app, ended.downloads.notes, 'text/markdown')).body).toBe(all.body);
  if (files) expect(all.body).toBe(await readFile(join(sessionDir, 'notes.md'), 'utf8'));
  const tr = await getDownload(app, `${notesPath}?format=md&lang=tr`, 'text/markdown');
  const en = await getDownload(app, `${notesPath}?format=md&lang=en`, 'text/markdown');
  expect(tr.filename).toMatch(/-tr\.md$/);
  expect(en.filename).toMatch(/-en\.md$/);
  expect(tr.body).toContain('# Mock notes');
  expect(tr.body).not.toContain('[en] Mock notes');
  expect(en.body).toContain('# [en] Mock notes');
  expect(en.body).not.toContain('\n# Mock notes');

  // transcript.md / .txt contain both notes sections and the transcript.
  const transcript = await getDownload(app, ended.downloads.markdown, 'text/markdown');
  if (files) expect(transcript.body).toBe(await readFile(join(sessionDir, 'transcript.md'), 'utf8'));
  expect(transcript.body).toContain('Toplantı notları');
  expect(transcript.body).toContain('Meeting notes');
  expect(transcript.body).toContain('## Transcript');
  expect(transcript.body).toContain(first.segment.text);
  const text = await getDownload(app, ended.downloads.text, 'text/plain');
  expect(text.body).toContain('NOTES (');
  expect(text.body).toContain(first.segment.text);

  // The v1 summary routes are gone.
  expect((await request(app, `/api/sessions/${sessionId}/summary`)).status).toBe(404);
}, 40_000);

it('adds a notes language after the meeting via POST /notes/:lang and never pays twice', async () => {
  const { app } = await boot({ env: { LIVE_NOTES: 'false' } });
  const { client, started } = await startMeeting(app);
  expect(started.config).toMatchObject({ notesLanguages: ['tr'], liveNotes: false });
  client.sendAudio(SENTENCE_FRAMES);
  await client.waitFor('transcript.final');
  client.send({ type: 'session.end' });
  await client.waitFor('notes.ready');
  await client.waitFor('notes.status', ({ notes }) => notes.variants[0]?.status === 'ready');

  const path = `/api/sessions/${started.sessionId}/notes/en`;
  const added = await request(app, path, 'POST');
  expect(added.status).toBe(202);
  const readyEn = await client.waitFor('notes.ready', ({ notes }) => notes.language === 'en');
  expect(readyEn.notes).toMatchObject({ origin: 'translated', translatedFrom: 'tr' });
  await client.waitFor('notes.status', ({ notes }) => notes.variants.length === 2 && notes.variants.every(({ status }) => status === 'ready'));

  const again = await request(app, path, 'POST');
  expect(again.status).toBe(200);
  expect(client.ofType('notes.ready').filter(({ notes }) => notes.language === 'en')).toHaveLength(1);
  const body = await getJson<NotesResponse>(app, `/api/sessions/${started.sessionId}/notes`);
  expect(body.notes.variants.map(({ language }) => language)).toEqual(['tr', 'en']);
  expect(body.liveNotes).toBeNull();
}, 15_000);
