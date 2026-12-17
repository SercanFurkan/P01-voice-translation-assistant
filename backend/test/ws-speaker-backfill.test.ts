import { afterEach, expect, it, vi } from 'vitest';
import type { ProtocolVersion } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { TestClient, startMessage } from './helpers/ws-client';

let app: RunningApp | undefined;
const clients: TestClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

/** One meeting over a real socket: a pending first line (900 ms), then the final that allocates its speaker. */
async function meeting(stt: FakeStt, version: ProtocolVersion) {
  const c = await TestClient.connect(app!.url);
  clients.push(c);
  c.send(startMessage({}, version));
  await c.waitFor('session.started');
  await vi.waitFor(() => expect(stt.streams.length).toBeGreaterThan(0));
  const stream = stt.current;
  stream.final('Merhaba, ben yeni biriyim.', 'tr', 0, 900, '1');
  stream.final('Bugun planimizi konusalim.', 'tr', 1000, 2200, '1');
  stream.final('Son cumle.', 'tr', 2300, 2600, '1');
  await c.waitFor('transcript.final', (m) => m.segment.id === 'seg-000003');
  return c;
}

it('the re-sent (backfilled) final reaches v3 sockets only; v2 sees each final once, as before', async () => {
  const stt = new FakeStt();
  app = await startTestApp({ DIARIZATION: 'true' }, createFakeServices({ stt }));

  const v2 = await meeting(stt, 2);
  expect(v2.ofType('transcript.final').map((m) => m.segment.id)).toEqual(['seg-000001', 'seg-000002', 'seg-000003']);
  expect(v2.rawFrames.some((f) => f.includes('speakerId'))).toBe(false);

  const v3 = await meeting(stt, 3);
  expect(v3.ofType('transcript.final').map((m) => [m.segment.id, m.segment.speakerId ?? null])).toEqual([
    ['seg-000001', null],
    ['seg-000001', 'spk-1'],
    ['seg-000002', 'spk-1'],
    ['seg-000003', 'spk-1'],
  ]);
  const types = v3.messages.map((m) => m.type).filter((t) => t === 'speakers.update' || t === 'transcript.final');
  expect(types).toEqual(['transcript.final', 'speakers.update', 'transcript.final', 'transcript.final', 'transcript.final']);
});
