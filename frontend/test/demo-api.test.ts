import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../src/net/api';
import { DemoApiClient } from '../src/meetings/demo-api';
import { demoMeetingSet } from '../src/meetings/mock-meetings';

describe('DemoApiClient', () => {
  const api = new DemoApiClient();

  it('serves ordered rows that contain the search hit ids', async () => {
    const { segments } = await api.getSegments('demo-1');
    expect(segments.map((s) => s.index)).toEqual(segments.map((_, i) => i));
    expect(segments.find((s) => s.id === 'seg-000004')?.startMs).toBe(95_000);
    expect(segments.every((s) => s.translation?.status === 'done')).toBe(true);
  });

  it('serves session info and notes for a demo meeting', async () => {
    const info = await api.getSession('demo-2');
    expect(info.state).toBe('ended');
    expect((await api.getNotes('demo-2')).finalNotes).toHaveLength(1);
  });

  it('sends a non-demo id to the real client', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => new Response(JSON.stringify({ segments: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const real = new DemoApiClient({ fetchImpl });
    await expect(real.getSegments('real-1')).resolves.toEqual({ segments: [] });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/sessions/real-1/segments');
    await real.getSegments('demo-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('opens every meeting of the "many" demo list', async () => {
    const many = new DemoApiClient({}, demoMeetingSet('?demo-meetings=many'));
    expect((await many.getSession('demo-many-30')).state).toBe('ended');
  });
});
