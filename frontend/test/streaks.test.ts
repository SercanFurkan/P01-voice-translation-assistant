import { describe, expect, it } from 'vitest';
import { STREAK_COUNT, buildStreakData, streakStrength } from '../src/landing/scene/streaks';
import { SCREEN_H, SCREEN_W, W } from '../src/landing/scene/laptop-dims';

describe('streakStrength', () => {
  it('is zero while the lid is closed', () => {
    expect(streakStrength(0, 0)).toBe(0);
  });
  it('peaks when the lid is open and the camera has not moved', () => {
    expect(streakStrength(1, 0)).toBeCloseTo(1, 5);
    expect(streakStrength(0.5, 0)).toBeLessThan(streakStrength(1, 0));
  });
  it('fades out as the camera dollies in', () => {
    expect(streakStrength(1, 0.2)).toBeLessThan(streakStrength(1, 0));
    expect(streakStrength(1, 0.45)).toBe(0);
    expect(streakStrength(1, 1)).toBe(0);
  });
  it('stays within 0..1 for out of range input', () => {
    expect(streakStrength(5, -3)).toBeLessThanOrEqual(1);
    expect(streakStrength(-5, 0)).toBe(0);
  });
});

describe('buildStreakData', () => {
  const data = buildStreakData();
  it('builds one quad per streak', () => {
    expect(data.corner.length).toBe(STREAK_COUNT * 8);
    expect(data.index.length).toBe(STREAK_COUNT * 6);
  });
  it('is deterministic', () => {
    expect(Array.from(buildStreakData().seed)).toEqual(Array.from(data.seed));
  });
  it('flies in from both sides', () => {
    const sides = new Set<number>();
    for (let k = 0; k < STREAK_COUNT * 4; k += 4) sides.add(data.seed[k * 4]!);
    expect([...sides].sort()).toEqual([-1, 1]);
  });
  it('uses the amber and jade palette', () => {
    const reds = new Set<string>();
    for (let k = 0; k < STREAK_COUNT; k++) reds.add(Array.from(data.color.slice(k * 12, k * 12 + 3)).map((n) => n.toFixed(2)).join());
    expect(reds.size).toBeGreaterThanOrEqual(2);
  });
});

describe('laptop screen geometry', () => {
  it('keeps the same margin to the bezel on every side', () => {
    const marginX = (W - 0.1 - SCREEN_W) / 2;
    const bezelH = SCREEN_H + 0.1;
    const marginY = (bezelH - SCREEN_H) / 2;
    expect(marginX).toBeCloseTo(marginY, 5);
    expect(SCREEN_W / SCREEN_H).toBeCloseTo(1.6, 5);
  });
});
