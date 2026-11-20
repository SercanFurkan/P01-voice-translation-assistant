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
