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
  const hold = () => {
    const gate = deferred<void>();
    const started: string[] = [];
    const job = (name: string) => async () => {
      started.push(name);
      await gate.promise;
    };
    return { gate, started, job };
  };

  it('extras have their own budget: with concurrency 3, two running extras hold their slots and 3 primaries all start at once', async () => {
    const q = new TranslationQueue(3);
    const { gate, started, job } = hold();
    for (let i = 0; i < 6; i++) q.enqueue(job(`e${i}`), 'extra');
    await tick();
    expect(started).toEqual(['e0', 'e1']); // max(1, 3 - 1) extras
    for (let i = 0; i < 3; i++) q.enqueue(job(`p${i}`));
    await tick();
    expect(started).toEqual(['e0', 'e1', 'p0', 'p1', 'p2']); // nobody waited for an extra
    expect(q.runningCount).toBe(5); // 2 x concurrency - 1
    gate.resolve();
    await q.idle();
    expect(started).toHaveLength(9);
  });

  it('a slow extra never delays a primary: a burst of primaries runs `concurrency` at a time', async () => {
    const q = new TranslationQueue(3);
    const slow = deferred<void>();
    const started: string[] = [];
    q.enqueue(async () => { started.push('slow-extra'); await slow.promise; }, 'extra');
    const primaries = Array.from({ length: 6 }, () => deferred<void>());
    primaries.forEach((d, i) => q.enqueue(async () => { started.push(`p${i}`); await d.promise; }));
    await tick();
    expect(started).toEqual(['slow-extra', 'p0', 'p1', 'p2']);
    primaries[0]!.resolve();
    await tick();
    expect(started).toContain('p3'); // the next primary takes the freed primary slot, the extra still holds its own
    primaries.forEach((d) => d.resolve());
    slow.resolve();
    await q.idle();
  });

  it('a waiting primary job starts before every waiting extra job, whatever the enqueue order', async () => {
    const q = new TranslationQueue(2);
    const { gate, started, job } = hold();
    q.enqueue(job('p0'));
    q.enqueue(job('p1'));
    q.enqueue(job('p2')); // waits: both primary slots are taken
    q.enqueue(job('e1'), 'extra');
    q.enqueue(job('e2'), 'extra');
    await tick();
    // extras start only when no primary is waiting
    expect(started).toEqual(['p0', 'p1']);
    gate.resolve();
    await q.idle();
    expect(started.slice(0, 3)).toEqual(['p0', 'p1', 'p2']);
    expect(started).toHaveLength(5);
  });

  it('with concurrency 1 extras still run (one at a time, own slot), and every primary goes first', async () => {
    const q = new TranslationQueue(1);
    const { gate, started, job } = hold();
    q.enqueue(job('e0'), 'extra');
    q.enqueue(job('e1'), 'extra');
    q.enqueue(job('p0'));
    q.enqueue(job('p1'));
    await tick();
    expect(started).toEqual(['e0', 'p0']); // an extra on its own budget, the primary on its own
    gate.resolve();
    await q.idle();
    expect(started.indexOf('p1')).toBeLessThan(started.indexOf('e1'));
  });

  it('drain and idle can wait for the primaries only: a running extra does not hold them up', async () => {
    const q = new TranslationQueue(2);
    const extraGate = deferred<void>();
    const primaryGate = deferred<void>();
    q.enqueue(async () => { await extraGate.promise; }, 'extra');
    q.enqueue(async () => { await primaryGate.promise; });
    await tick();
    expect(await q.drain(20, 'primary')).toBe(false); // the primary is still running
    primaryGate.resolve();
    expect(await q.drain(200, 'primary')).toBe(true); // the extra still runs, the primaries are done
    expect(q.pending).toBe(1);
    expect(await q.drain(20)).toBe(false);
    extraGate.resolve();
    expect(await q.drain(200)).toBe(true);
  });

  it('abortAll drops waiting extras too, and idle() resolves', async () => {
    const q = new TranslationQueue(1);
    const ran: string[] = [];
    const waitForAbort = (name: string) => async (signal: AbortSignal) => {
      await new Promise((r) => signal.addEventListener('abort', r));
      ran.push(name);
    };
    q.enqueue(waitForAbort('p'));
    q.enqueue(waitForAbort('e0'), 'extra'); // runs on the extra budget
    q.enqueue(async () => { ran.push('e1'); }, 'extra'); // waits behind e0
    await tick();
    q.abortAll();
    await q.idle();
    expect(ran.sort()).toEqual(['e0', 'p']);
    expect(q.pending).toBe(0);
  });
});
