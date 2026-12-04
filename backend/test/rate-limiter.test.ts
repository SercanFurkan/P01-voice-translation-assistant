import { describe, expect, it } from 'vitest';
import { FixedWindowLimiter, RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT, RATE_LIMITER_MAX_KEYS_DEFAULT } from '../src/auth/rate-limiter';
import { ipLimitKey } from '../src/http/client-ip';

const W = 15 * 60_000; // login/signup and pairing window
const MAX = 10; // LOGIN_RATE_LIMIT_MAX default

function limiter(maxKeys?: number, maxFreshKeys?: number) {
  const clock = { t: 0 };
  const l = new FixedWindowLimiter(W, () => clock.t, maxKeys, maxFreshKeys);
  return { l, clock };
}

/** Queue length still held (including stale entries): must stay bounded. */
const queueLen = (l: FixedWindowLimiter) => {
  const q = l as unknown as { queue: unknown[]; head: number };
  return q.queue.length - q.head;
};

describe('FixedWindowLimiter basics', () => {
  it('admits up to max per window, then returns the wait until the window ends (still counting)', () => {
    const { l, clock } = limiter();
    for (let i = 0; i < 3; i++) expect(l.hit('k', 3)).toBe(0);
    clock.t = 1000;
    expect(l.hit('k', 3)).toBe(W - 1000);
    clock.t = W - 1;
    expect(l.hit('k', 3)).toBe(1);
    clock.t = W; // window over: a new one starts
    expect(l.hit('k', 3)).toBe(0);
  });

  it('a key seen once also gets a fresh window after windowMs', () => {
    const { l, clock } = limiter();
    expect(l.hit('k', 1)).toBe(0);
    clock.t = W;
    expect(l.hit('k', 1)).toBe(0); // new window starting at W
    expect(l.hit('k', 1)).toBe(W);
  });

  it('max 0 limits the first hit', () => {
    const { l } = limiter();
    expect(l.hit('k', 0)).toBe(W);
  });

  it('reset forgets a fresh and a protected key', () => {
    const { l } = limiter();
    l.hit('once', 1);
    for (let i = 0; i < 5; i++) l.hit('many', 2);
    l.reset('once');
    l.reset('many');
    expect(l.stats()).toMatchObject({ fresh: 0, protected: 0 });
    expect(l.hit('once', 1)).toBe(0);
    expect(l.hit('many', 2)).toBe(0);
  });

  it('rejects invalid bounds', () => {
    expect(() => new FixedWindowLimiter(0)).toThrow(RangeError);
    expect(() => new FixedWindowLimiter(W, Date.now, 0)).toThrow(RangeError);
    expect(() => new FixedWindowLimiter(W, Date.now, 10, 0)).toThrow(RangeError);
  });

  it('defaults: 100 000 protected keys, 50 000 fresh keys', () => {
    expect(RATE_LIMITER_MAX_KEYS_DEFAULT).toBe(100_000);
    expect(RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT).toBe(50_000);
  });
});

describe('requirement 1: no bypass by flooding other keys (attack V1)', () => {
  it('evict.ts: 12 tries on the victim then >capacity throw-away keys, 3 rounds: at most 10 accepted (default bounds)', () => {
    const { l, clock } = limiter();
    let ok = 0;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 12; i++) {
        if (l.hit('email:victim@x', MAX) === 0) ok++;
        clock.t++;
      }
      // more than both maps can hold together
      for (let j = 0; j < RATE_LIMITER_MAX_KEYS_DEFAULT + RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT + 1; j++) l.hit(`email:junk${round}-${j}@x`, MAX);
    }
    expect(ok).toBe(10);
    expect(l.hit('email:victim@x', MAX)).toBeGreaterThan(0);
  });

  it('evict2.ts #1: 20 001 throw-away keys per round with maxKeys 10 000: at most 10 accepted', () => {
    const { l, clock } = limiter(10_000);
    let ok = 0;
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 12; i++) {
        if (l.hit('victim', MAX) === 0) ok++;
        clock.t++;
      }
      for (let j = 0; j < 20_001; j++) {
        l.hit(`junk${r}-${j}`, MAX);
        if (j % 50 === 0) clock.t++;
      }
    }
    expect(ok).toBe(10);
  });

  it('a victim at 2 hits keeps its count through floods of single-use and of repeated keys', () => {
    const { l, clock } = limiter(100, 100);
    let ok = 0;
    for (let round = 0; round < 50; round++) {
      if (l.hit('victim', MAX) === 0) ok++;
      if (l.hit('victim', MAX) === 0) ok++;
      for (let j = 0; j < 300; j++) {
        l.hit(`junk-${round}-${j}`, MAX);
        l.hit(`junk-${round}-${j}`, MAX); // repeated keys too: they fill the protected map, never evict the victim
      }
      clock.t += 5000; // 50 rounds = 250 s, inside one window; sweeps are allowed between rounds
    }
    expect(ok).toBe(10);
    expect(l.stats().protected).toBeLessThanOrEqual(100);
  });

  it('a single-use key is forgotten only after maxFreshKeys newer keys: at most one extra attempt per such flood', () => {
    const F = 100;
    const { l } = limiter(1000, F);
    // Attacker alternates one guess with a flood of F throw-away keys so that the victim key is always evicted.
    let ok = 0;
    let junk = 0;
    for (let round = 0; round < 30; round++) {
      if (l.hit('victim', MAX) === 0) ok++;
      for (let j = 0; j < F; j++) l.hit(`junk-${junk++}`, MAX);
    }
    expect(ok).toBeLessThanOrEqual(MAX + Math.floor(junk / F)); // 30 guesses for 3 000 junk requests
    // One newer key fewer than F is not enough: the second hit promotes and the limit holds.
    const { l: l2 } = limiter(1000, F);
    let ok2 = 0;
    for (let round = 0; round < 30; round++) {
      if (l2.hit('victim', MAX) === 0) ok2++;
      for (let j = 0; j < F - 1; j++) l2.hit(`junk-${round}-${j}`, MAX);
    }
    expect(ok2).toBe(MAX);
  });
});

describe('requirement 2: no cheap lockout of new keys (attack L1)', () => {
  /** evict2.ts #2: `upFront` single-use keys, then 60 s of 20 junk keys/s and 5 legitimate new keys/s. */
  function floodThenLegit(maxKeys: number | undefined, upFront: number, attemptsPerUser = 1) {
    const { l, clock } = limiter(maxKeys);
    let n = 0;
    for (let j = 0; j < upFront; j++) l.hit(`junk-${j}`, MAX);
    let legit = 0;
    let legitOk = 0;
    for (let s = 0; s < 60; s++) {
      for (let k = 0; k < 20; k++) {
        clock.t += 25;
        l.hit(`junk2-${n++}`, MAX);
      }
      for (let k = 0; k < 5; k++) {
        clock.t += 100;
        legit++;
        let allOk = true;
        for (let a = 0; a < attemptsPerUser; a++) if (l.hit(`legit-${s}-${k}`, MAX) !== 0) allOk = false;
        if (allOk) legitOk++;
      }
    }
    return { legit, legitOk, l };
  }

  it('10k single-use keys + 20 junk/s (maxKeys 10 000): all 300 new keys admitted', () => {
    const { legit, legitOk } = floodThenLegit(10_000, 10_000);
    expect(legit).toBe(300);
    expect(legitOk).toBe(300);
  });

  it('same with default bounds and a flood larger than the fresh map', () => {
    const { legitOk } = floodThenLegit(undefined, 2 * RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT);
    expect(legitOk).toBe(300);
  });

  it('users who need 3 attempts (typos) are all admitted during the flood', () => {
    const { legitOk, l } = floodThenLegit(10_000, 10_000, 3);
    expect(legitOk).toBe(300);
    expect(l.stats().protected).toBe(300);
  });

  it('evict2.ts #3: after 10k single-use keys and no further flood, 100/100 new keys admitted', () => {
    const { l, clock } = limiter(10_000);
    for (let j = 0; j < 10_000; j++) l.hit(`junk-${j}`, MAX);
    let ok = 0;
    for (let k = 0; k < 100; k++) {
      clock.t += 100;
      if (l.hit(`legit-${k}`, MAX) === 0) ok++;
    }
    expect(ok).toBe(100);
  });

  it('IP map: a flood from 60 000 different IPv6 /64s does not lock out new IPs', () => {
    const { l, clock } = limiter();
    for (let i = 0; i < 60_000; i++) l.hit(ipLimitKey(`2001:db8:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}::1`), 50);
    let ok = 0;
    for (let k = 0; k < 300; k++) {
      clock.t += 200;
      l.hit(ipLimitKey(`2001:db8:${(0x10 + k).toString(16)}:${(k & 0xffff).toString(16)}::1`), 50); // junk keeps coming
      const ip = ipLimitKey(`203.0.${k >> 8}.${k & 255}`);
      if (l.hit(ip, 50) === 0 && l.hit(ip, 50) === 0) ok++;
    }
    expect(ok).toBe(300);
  });
});

describe('requirement 4: fail closed only when the protected map is full of live windows', () => {
  it('needs exactly 2 * maxKeys requests on distinct keys; then new keys get one attempt and are refused after', () => {
    const N = 50;
    const { l, clock } = limiter(N, N);
    let requests = 0;
    for (let i = 0; i < N; i++) {
      expect(l.hit(`a${i}`, MAX)).toBe(0);
      requests++;
      if (i < N - 1) {
        expect(l.hit(`a${i}`, MAX)).toBe(0);
        requests++;
      }
    }
    expect(l.hit('legit', MAX)).toBe(0);
    expect(l.hit('legit', MAX)).toBe(0); // 2 * N - 1 attacker requests: not saturated yet
    l.reset('legit');
    expect(l.hit(`a${N - 1}`, MAX)).toBe(0);
    requests++;
    expect(requests).toBe(2 * N);
    expect(l.stats().protected).toBe(N);

    clock.t = 10_000;
    expect(l.hit('new', MAX)).toBe(0); // first hit: always admitted
    expect(l.hit('new', MAX)).toBe(W); // second hit: refused, not counted
    expect(l.hit('a0', MAX)).toBe(0); // protected keys keep counting
    expect(l.stats().protected).toBe(N);

    clock.t = W; // the attacker's windows end: room again
    expect(l.hit('new', MAX)).toBe(0);
    expect(l.hit('new', MAX)).toBe(0);
  });

  it('a protected window is never dropped while live, even when the map is full', () => {
    const { l, clock } = limiter(3, 3);
    for (let i = 0; i < 12; i++) l.hit('victim', MAX);
    for (const k of ['a', 'b']) {
      l.hit(k, MAX);
      l.hit(k, MAX);
    }
    for (let s = 0; s < 100; s++) {
      clock.t += 1000;
      l.hit(`x${s}`, MAX);
      l.hit(`x${s}`, MAX);
    }
    expect(l.hit('victim', MAX)).toBeGreaterThan(0);
  });
});

describe('requirement 3: bounded memory, O(1) amortised per hit', () => {
  it('maps and the fresh queue stay bounded under floods of single-use, repeated and reset keys', () => {
    const { l, clock } = limiter(200, 100);
    for (let i = 0; i < 20_000; i++) {
      l.hit(`s${i}`, MAX);
      if (i % 3 === 0) l.hit(`s${i}`, MAX); // promotions leave stale queue entries
      if (i % 7 === 0) l.reset(`s${i}`);
      if (i % 10 === 0) clock.t += 1;
      const st = l.stats();
      expect(st.fresh).toBeLessThanOrEqual(100);
      expect(st.protected).toBeLessThanOrEqual(200);
      expect(queueLen(l)).toBeLessThanOrEqual(2 * 100 + 1024 + 1);
    }
  });

  it('expired windows are released', () => {
    const { l, clock } = limiter(100, 100);
    for (let i = 0; i < 100; i++) {
      l.hit(`f${i}`, MAX);
      l.hit(`p${i}`, MAX);
      l.hit(`p${i}`, MAX);
    }
    clock.t = W;
    l.hit('later', MAX);
    expect(l.stats()).toMatchObject({ fresh: 1, protected: 0 });
    expect(queueLen(l)).toBe(1);
  });

  it('saturated: no sweep before the earliest window can end, then at most one sweep per second', () => {
    const { l, clock } = limiter(100, 100);
    for (let i = 0; i < 100; i++) {
      l.hit(`a${i}`, MAX);
      l.hit(`a${i}`, MAX);
      clock.t += 1000; // windows end 1 s apart
    }
    const base = l.stats().sweeps;
    for (let i = 0; i < 10_000; i++) l.hit('blocked', MAX); // first hit admitted, then all refused
    expect(l.stats().sweeps).toBe(base); // nothing can have expired yet
    clock.t = W + 500; // the first window has ended
    for (let i = 0; i < 10_000; i++) {
      l.hit(`b${i}`, MAX);
      l.hit(`b${i}`, MAX);
      clock.t += 0.05; // 10 000 attempts within 0.5 s
    }
    expect(l.stats().sweeps - base).toBe(1);
  });

  it('1 000 000 hits on a saturated default-size limiter take well under a few seconds', () => {
    const { l, clock } = limiter();
    for (let i = 0; i < RATE_LIMITER_MAX_KEYS_DEFAULT; i++) {
      l.hit(`p${i}`, MAX);
      l.hit(`p${i}`, MAX);
    }
    const start = performance.now();
    for (let i = 0; i < 500_000; i++) {
      l.hit(`n${i}`, MAX);
      expect(l.hit(`n${i}`, MAX)).toBe(W);
      clock.t += 0.2;
    }
    // A full-map scan per request would be ~10^11 steps; the O(1) path measures ~0.4 s locally.
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(l.stats()).toMatchObject({ fresh: RATE_LIMITER_MAX_FRESH_KEYS_DEFAULT, protected: RATE_LIMITER_MAX_KEYS_DEFAULT });
  }, 30_000);
});
