import { describe, expect, it } from 'vitest';
import { DemoApiClient } from '../src/meetings/demo-api';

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

  it('answers 404 for an unknown id', async () => {
    await expect(api.getSegments('nope')).rejects.toMatchObject({ status: 404 });
  });
});
