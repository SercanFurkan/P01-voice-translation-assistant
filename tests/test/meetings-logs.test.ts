import { expect, it } from 'vitest';
import { createLogger } from '../../backend/src/log';
import { api, boot, runMeeting, signup, startMeeting } from './meeting-harness';

const TITLE = 'Zqxtitle Yvumarker Projesi';
const QUERY = 'wvuqueryxx plorp';
const TITLE_QUERY = 'yvumarker';

it('logs no transcript text, translation, notes text, search query or title at info over a whole meeting lifecycle', async () => {
  const lines: string[] = [];
  const logger = createLogger({ level: 'info', sink: (line) => lines.push(line) });
  const { app } = await boot({ logger, env: { AUTH_REQUIRED: 'true' } });
  const ana = await signup(app, 'Ana Logtest', 'ana.logtest@example.com');

  const { sessionId, texts } = await runMeeting(app, { cookie: ana.cookie, sentences: 3 });
  const id = `/api/sessions/${sessionId}`;
  expect((await api(app, id, { method: 'PATCH', body: { title: TITLE }, cookie: ana.cookie })).status).toBe(200);
  expect((await api(app, '/api/sessions', { cookie: ana.cookie })).status).toBe(200);
  expect((await api(app, `/api/sessions/search?q=${encodeURIComponent(QUERY)}`, { cookie: ana.cookie })).status).toBe(200);
  const hit = await api(app, `/api/sessions/search?q=${encodeURIComponent(TITLE_QUERY)}`, { cookie: ana.cookie });
  expect((await hit.json() as { items: unknown[] }).items).toHaveLength(1);
  expect((await api(app, `/api/sessions/search?q=${encodeURIComponent('x')}`, { cookie: ana.cookie })).status).toBe(400);
  expect((await api(app, `${id}/transcript?format=md`, { cookie: ana.cookie })).status).toBe(200);
  expect((await api(app, '/api/account/export', { cookie: ana.cookie })).status).toBe(200);
  expect((await api(app, id, { method: 'DELETE', cookie: ana.cookie })).status).toBe(204);
  expect((await api(app, '/api/account', { method: 'DELETE', body: { password: ana.password }, cookie: ana.cookie })).status).toBe(204);

  expect(lines.length).toBeGreaterThan(0); // the capture works
  const all = lines.join('\n');
  const forbidden = [
    ...texts, ...texts.map((text) => `[en] ${text}`), 'Mock overview', 'Follow up on', 'Mock decision',
    TITLE, 'Zqxtitle', TITLE_QUERY, 'wvuqueryxx', 'plorp', 'Herkese',
  ];
  for (const text of forbidden) expect(all, `log contains "${text}"`).not.toContain(text);
  // Lifecycle events are still logged, with ids and counts only.
  expect(all).toContain('meeting deleted');
  expect(all).toContain('account deleted');
  expect(all).toContain(sessionId);
  for (const line of lines) {
    const entry = JSON.parse(line) as Record<string, unknown>;
    for (const key of ['q', 'query', 'title', 'snippet', 'text']) expect(entry, `${key} in ${line.slice(0, 120)}`).not.toHaveProperty(key, expect.stringMatching(/\S/));
  }
}, 30_000);

it('keeps mock-mode pipelineMs under the 3 s target on the db backend while rows are written per segment', async () => {
  const { app } = await boot({ env: { STORAGE_BACKEND: 'db' } });
  const { client } = await startMeeting(app);
  // Real-time paced audio (like a microphone), so pipelineMs is the speech-to-translation delay.
  await client.streamAudio(90);
  await client.waitFor('translation.final', (message) => message.segmentId === client.ofType('transcript.final')[2]?.segment.id, undefined, 8000);
  const times = client.ofType('translation.final').map((message) => message.pipelineMs);
  expect(times.length).toBeGreaterThanOrEqual(3);
  for (const ms of times) {
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(3000);
  }
  console.info(`db backend pipelineMs (mock): ${times.join(', ')} ms (target 3000)`);
}, 30_000);
