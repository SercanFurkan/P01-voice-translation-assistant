import { describe, expect, it, vi } from 'vitest';
import { CapturingSink, openHarness, tick } from './helpers/fakes';

describe('detach / attach (resume)', () => {
  it('detach: state detached, STT flushed and closed, partial finals still recorded', async () => {
    const h = await openHarness();
    h.stt.current.partial('Yarım', 'tr');
    h.stt.current.onEndEmit = () => h.stt.current.final('Yarım kalan cümle.', 'tr', 0, 800);
    h.session.detach(h.sink as never);
    await tick(5);
    expect(h.session.state).toBe('detached');
    expect(h.stt.streams[0]!.ended).toBe(true);
    expect(h.session.segments.map((s) => s.text)).toEqual(['Yarım kalan cümle.']);
    h.session.dispose();
  });

  it('attach after detach: snapshot first, then status; STT reconnects; new connection is live', async () => {
    const h = await openHarness();
    h.stt.current.final('Önce.', 'tr', 0, 500);
    await tick();
    h.translator.calls[0]!.succeed('First.');
    await tick();
    h.session.detach(h.sink as never);
    await tick(5);

    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    expect(sink2.types.slice(0, 2)).toEqual(['session.snapshot', 'status']);
    const snap = sink2.ofType('session.snapshot')[0]!;
    expect(snap).toMatchObject({ sessionId: h.session.id, state: 'active', notes: { variants: [{ language: 'tr', status: 'not_started' }] }, liveNotes: null, finalNotes: [], partial: null });
    expect(snap.segments).toHaveLength(1);
    expect(snap.segments[0]).toMatchObject({ id: 'seg-000001', text: 'Önce.', translation: { status: 'done', text: 'First.' } });
    expect(snap.downloads.markdown).toContain(h.session.id);
    expect(h.session.state).toBe('active');

    await tick(5);
    expect(h.stt.streams).toHaveLength(2);
    expect(sink2.ofType('status').at(-1)).toMatchObject({ stt: 'connected', state: 'active' });

    // continues numbering and messages go to the new connection only
    h.stt.current.final('Sonra.', 'tr', 0, 400);
    expect(sink2.ofType('transcript.final')[0]!.segment).toMatchObject({ id: 'seg-000002', index: 1, startMs: 0 });
    h.session.dispose();
  });

  it('a detached session keeps translating; the result is in the snapshot after resume', async () => {
    const h = await openHarness();
    h.stt.current.final('Bekleyen.', 'tr', 0, 500);
    await tick();
    h.session.detach(h.sink as never);
    h.translator.calls[0]!.succeed('Pending one.');
    await tick(5);
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    expect(sink2.ofType('session.snapshot')[0]!.segments[0]!.translation).toMatchObject({ status: 'done', text: 'Pending one.' });
    h.session.dispose();
  });

  it('snapshot carries the open partial when taking over a live session', async () => {
    const h = await openHarness();
    h.stt.current.partial('Konuşuyor', 'tr', 100);
    const sink2 = new CapturingSink();
    h.session.attach(sink2); // old socket never noticed as dead
    expect(sink2.ofType('session.snapshot')[0]!.partial).toMatchObject({ segmentId: 'seg-000001', text: 'Konuşuyor', startMs: 100 });
    expect(h.sink.closed).toEqual({ code: 1000, reason: 'replaced by a new connection' });
    expect(h.stt.streams).toHaveLength(1); // live stream untouched
    h.session.dispose();
  });

  it('a stale connection closing after a takeover does not detach the session', async () => {
    const h = await openHarness();
    const sink2 = new CapturingSink();
    h.session.attach(sink2);
    h.session.detach(h.sink as never); // old connection's close event arrives late
    expect(h.session.state).toBe('active');
    h.stt.current.final('Hâlâ canlı.', 'tr');
    expect(sink2.ofType('transcript.final')).toHaveLength(1);
    h.session.dispose();
  });

  it('audio written right after attach is replayed into the new stream', async () => {
    const h = await openHarness();
    h.session.detach(h.sink as never);
    await tick(5);
    h.session.attach(new CapturingSink());
    h.session.writeAudio(new Uint8Array(3200)); // before the new stream is open
    await tick(5);
    expect(h.stt.streams).toHaveLength(2);
    expect(h.stt.current.written.reduce((n, c) => n + c.length, 0)).toBe(3200);
    h.session.dispose();
  });
});

describe('grace period and limits', () => {
  it('auto-ends with reason resume_timeout when nobody resumes in time (transcript + notes still produced)', async () => {
    const h = await openHarness({ env: { SESSION_RESUME_GRACE_MS: '40' } });
    h.stt.current.final('Giden kullanıcı.', 'tr', 0, 500);
    await tick();
    h.translator.calls[0]!.succeed();
    h.session.detach(h.sink as never);
    await tick(120);
    await h.session.settled();
    expect(h.session.state).toBe('ended');
    expect(h.session.notes.info().variants[0]!.status).toBe('ready');
    expect(h.session.endedAt).not.toBeNull();
    const rec = JSON.parse(await (await import('node:fs/promises')).readFile(`${h.deps.config.dataDir}/sessions/${h.session.id}/session.json`, 'utf8'));
    expect(rec).toMatchObject({ state: 'ended', endReason: 'resume_timeout', notes: { variants: [{ status: 'ready' }] } });
  });

  it('attach cancels the grace timer', async () => {
    const h = await openHarness({ env: { SESSION_RESUME_GRACE_MS: '60' } });
    h.session.detach(h.sink as never);
    await tick(20);
    h.session.attach(new CapturingSink());
    await tick(120);
    expect(h.session.state).toBe('active');
    h.session.dispose();
  });

  it('auto-ends with reason max_duration', async () => {
    const h = await openHarness({ timeouts: { maxDurationMs: 40 } });
    h.stt.current.final('Uzun toplantı.', 'tr', 0, 500);
    await tick();
    h.translator.calls[0]!.succeed();
    await vi.waitFor(() => expect(h.session.state).toBe('ended'), { timeout: 5000 });
    await vi.waitFor(() => expect(h.sink.ofType('session.ended')).toHaveLength(1), { timeout: 5000 });
    expect(h.sink.ofType('session.ended')[0]).toMatchObject({ reason: 'max_duration' });
  });

  it('an explicit end cancels the max-duration and grace timers', async () => {
    const h = await openHarness({ timeouts: { maxDurationMs: 60 }, env: { SESSION_RESUME_GRACE_MS: '60' } });
    await h.session.end('user');
    await tick(120);
    expect(h.sink.ofType('session.ended')).toHaveLength(1);
  });
});

describe('STT supervision inside a session', () => {
  it('drop -> status reconnecting -> connected, partial cleared, finals keep a consistent timeline', async () => {
    const h = await openHarness({ supervisor: { backoffMs: [10], steadyMs: 10 } });
    h.session.writeAudio(new Uint8Array(32 * 1000));
    h.stt.current.final('Bir.', 'tr', 0, 400);
    h.stt.current.partial('İki yar', 'tr', 400);
    h.sink.clear();

    h.stt.current.drop(true);
    expect(h.sink.ofType('status').at(-1)).toMatchObject({ stt: 'reconnecting' });
    expect(h.sink.ofType('transcript.partial').at(-1)).toMatchObject({ segmentId: 'seg-000002', text: '', revision: 2 });
    await tick(40);
    expect(h.sink.ofType('status').at(-1)).toMatchObject({ stt: 'connected' });
    expect(h.stt.streams).toHaveLength(2);

    h.stt.current.final('İki.', 'tr', 0, 500);
    const segs = h.session.segments;
    expect(segs.map((s) => [s.id, s.startMs, s.endMs])).toEqual([
      ['seg-000001', 0, 400],
      ['seg-000002', 400, 900],
    ]);
    h.session.dispose();
  });

  it('STT auth failure mid-session: status down, non-fatal warning, session stays usable for ending', async () => {
    const h = await openHarness();
    h.stt.current.close({ reason: 'error', error: { code: 'STT_AUTH_FAILED', message: 'bad key', retryable: false } });
    expect(h.session.sttStatus).toBe('down');
    expect(h.sink.ofType('error').at(-1)).toMatchObject({ fatal: false, error: { code: 'STT_AUTH_FAILED' } });
    await h.session.end('user');
    expect(h.session.state).toBe('ended');
    await h.session.settled();
  });
});
