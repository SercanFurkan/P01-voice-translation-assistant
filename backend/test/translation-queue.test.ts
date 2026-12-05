import { describe, expect, it } from 'vitest';
import { TranslationQueue } from '../src/session/translation-queue';
import { deferred, tick } from './helpers/fakes';

describe('TranslationQueue', () => {
  it('rejects an invalid concurrency', () => {
    expect(() => new TranslationQueue(0)).toThrow(RangeError);
  });

  it('runs at most `concurrency` jobs at once, in FIFO start order', async () => {
    const q = new TranslationQueue(2);
    const started: number[] = [];
    const gates = [deferred<void>(), deferred<void>(), deferred<void>(), deferred<void>()];
    gates.forEach((g, i) =>
      q.enqueue(async () => {
        started.push(i);
        await g.promise;
      }),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    expect(q.runningCount).toBe(2);
    expect(q.pending).toBe(4);

    gates[1]!.resolve(); // out-of-order completion frees a slot immediately
    await tick();
    expect(started).toEqual([0, 1, 2]);

    gates[0]!.resolve();
    gates[2]!.resolve();
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    gates[3]!.resolve();
    await q.idle();
    expect(q.pending).toBe(0);
  });

  it('starts jobs asynchronously (never inside enqueue)', () => {
    const q = new TranslationQueue(1);
    let ran = false;
    q.enqueue(async () => {
      ran = true;
    });
    expect(ran).toBe(false);
  });

  it('swallows job errors and keeps going', async () => {
    const q = new TranslationQueue(1);
    const order: string[] = [];
    q.enqueue(async () => {
      order.push('a');
      throw new Error('boom');
    });
    q.enqueue(async () => {
      order.push('b');
    });
    await q.idle();
    expect(order).toEqual(['a', 'b']);
  });

  it('drain resolves true when idle in time and false on timeout', async () => {
    const q = new TranslationQueue(1);
    expect(await q.drain(10)).toBe(true);
    const gate = deferred<void>();
    q.enqueue(() => gate.promise);
    expect(await q.drain(30)).toBe(false);
    gate.resolve();
    expect(await q.drain(500)).toBe(true);
  });

  it('abortAll drops queued jobs, signals running ones and allows reuse', async () => {
    const q = new TranslationQueue(1);
    const signals: AbortSignal[] = [];
    const ran: string[] = [];
    const gate = deferred<void>();
    q.enqueue(async (s) => {
      signals.push(s);
      await gate.promise;
    });
    q.enqueue(async () => {
      ran.push('queued');
    });
    await tick();
    q.abortAll();
    expect(signals[0]!.aborted).toBe(true);
    gate.resolve();
    await q.idle();
    expect(ran).toEqual([]);

    q.enqueue(async (s) => {
      ran.push(s.aborted ? 'aborted' : 'fresh');
    });
    await q.idle();
    expect(ran).toEqual(['fresh']);
  });
});

describe('TranslationQueue priorities (ARCHITECTURE §22.1)', () => {
  it('a waiting primary job starts before every waiting extra job, whatever the enqueue order', async () => {
    const q = new TranslationQueue(2);
    const started: string[] = [];
    const gate = deferred<void>();
    const job = (name: string) => async () => {
      started.push(name);
      await gate.promise;
    };
    q.enqueue(job('p0')); // takes the first slot
    q.enqueue(job('e1'), 'extra');
    q.enqueue(job('e2'), 'extra');
    q.enqueue(job('p3'));
    await tick();
    // concurrency 2: p0 runs, an extra needs a free slot AFTER it starts (so only one slot is left for primaries)
    expect(started).toEqual(['p0', 'p3']);
    gate.resolve();
    await q.idle();
    expect(started).toEqual(['p0', 'p3', 'e1', 'e2']);
  });

  it('extras never take the last free slot: a primary job that arrives while extras run starts at once', async () => {
    const q = new TranslationQueue(3);
    const gate = deferred<void>();
    const started: string[] = [];
    for (let i = 0; i < 6; i++) q.enqueue(async () => { started.push(`e${i}`); await gate.promise; }, 'extra');
    await tick();
    expect(started).toEqual(['e0', 'e1']); // 3 slots, extras stop at 2
    expect(q.runningCount).toBe(2);
    q.enqueue(async () => { started.push('p'); }); // primary
    await tick();
    expect(started).toContain('p'); // did not wait for an extra to finish
    gate.resolve();
    await q.idle();
    expect(started).toHaveLength(7);
  });

  it('with concurrency 1 extras still run, but only on an idle queue and behind every primary', async () => {
    const q = new TranslationQueue(1);
    const started: string[] = [];
    const gate = deferred<void>();
    q.enqueue(async () => { started.push('e0'); await gate.promise; }, 'extra');
    q.enqueue(async () => { started.push('e1'); }, 'extra');
    q.enqueue(async () => { started.push('p'); });
    await tick();
    expect(started).toEqual(['e0']);
    gate.resolve();
    await q.idle();
    expect(started).toEqual(['e0', 'p', 'e1']);
  });

  it('abortAll drops waiting extras too, and idle() resolves', async () => {
    const q = new TranslationQueue(1);
    const ran: string[] = [];
    q.enqueue(async (signal) => { await new Promise((r) => signal.addEventListener('abort', r)); ran.push('p'); });
    q.enqueue(async () => { ran.push('e'); }, 'extra');
    await tick();
    q.abortAll();
    await q.idle();
    expect(ran).toEqual(['p']);
    expect(q.pending).toBe(0);
  });
});
