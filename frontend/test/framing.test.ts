import { Group, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  bounds,
  finalScreenRect,
  FOV,
  frameStage,
  poseAt,
  projectLaptop,
  type Corner,
  type Rect,
  type StageBox,
} from '../src/landing/scene/framing';
import { HINGE_Y, HINGE_Z, SCREEN_H, SCREEN_W, SCREEN_Y, SCREEN_Z } from '../src/landing/scene/laptop-dims';

/** Browser inner sizes that get the pinned story (shorter ones use the stacked page). */
const SIZES: Array<[number, number]> = [
  [1536, 730], [1707, 900], [1280, 650], [1728, 960], [1920, 1030],
  [1366, 620], [1440, 900], [1600, 760], [2560, 1300], [3440, 1300],
  [768, 1024], [1024, 768], [820, 1180],
  [320, 568], [360, 740], [390, 844], [430, 932],
  // The shortest viewports that still pin.
  [800, 480], [1600, 480],
];

/** Same shape as measureStage() returns, with about the bands the CSS reserves. */
function stageBox(width: number, height: number): StageBox {
  const compact = width < height;
  const top = compact && width < 768 ? 68 : 76;
  const lead = compact ? Math.min(110, height * 0.13) : Math.min(62, height * 0.083);
  return {
    width,
    height,
    compact,
    top,
    clearTop: top + lead + 10,
    clearBottom: compact ? height - Math.min(190, height * 0.25) - 10 : height - 12,
  };
}

const ramp = (p: number, start: number, length: number) => Math.min(1, Math.max(0, (p - start) / length));

/** Scroll progress to scene state, as in use-landing-story. */
const stateAt = (p: number, compact: boolean) => ({
  rise: ramp(p, 0.05, compact ? 0.3 : 0.34),
  open: ramp(p, compact ? 0.32 : 0.36, compact ? 0.3 : 0.26),
  dolly: compact ? 0 : ramp(p, 0.58, 0.3),
});

const STEPS = Array.from({ length: 101 }, (_, i) => i / 100);

/** True when every corner of `inner` is inside the convex quad `outer`. */
function insideQuad(inner: Corner[], outer: Corner[]): boolean {
  return inner.every((p) => {
    const sides = outer.map((a, i) => {
      const b = outer[(i + 1) % outer.length]!;
      return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    });
    return sides.every((d) => d >= 0) || sides.every((d) => d <= 0);
  });
}

const contains = (outer: Rect, inner: Rect, e = 0.5) =>
  inner.left >= outer.left - e && inner.right <= outer.right + e && inner.top >= outer.top - e && inner.bottom <= outer.bottom + e;

describe.each(SIZES)('laptop framing at %ix%i', (width, height) => {
  const box = stageBox(width, height);
  const frame = frameStage(box);
  const at = (p: number) => projectLaptop(box, poseAt(frame, stateAt(p, box.compact)));

  it('keeps the screen inside the bezel and the bezel inside the lid whenever the screen faces the camera', () => {
    let seen = 0;
    for (const p of STEPS) {
      const pose = poseAt(frame, stateAt(p, box.compact));
      const { screen, bezel, lid } = projectLaptop(box, pose);
      // Screen normal against the direction to the camera: skips the closed and grazing lid.
      const y = pose.laptopY + HINGE_Y + SCREEN_Y * Math.cos(pose.lidAngle);
      const z = HINGE_Z + SCREEN_Y * Math.sin(pose.lidAngle);
      const toY = pose.camera.y - y;
      const toZ = pose.camera.z - z;
      const facing = (Math.cos(pose.lidAngle) * toZ - Math.sin(pose.lidAngle) * toY) / Math.hypot(toY, toZ);
      if (facing < 0.25) continue;
      seen++;
      expect(insideQuad(screen, bezel), `screen in bezel at ${p}`).toBe(true);
      expect(insideQuad(bezel, lid), `bezel in lid at ${p}`).toBe(true);
    }
    expect(seen).toBeGreaterThan(30);
  });

  it('keeps the lid in the viewport and below the nav from the end of the rise to the end', () => {
    const view = { left: 0, top: box.top, right: width, bottom: height };
    for (const p of STEPS.filter((s) => s >= 0.4)) {
      const lid = bounds(at(p).lid);
      expect(contains(view, lid), `lid ${JSON.stringify(lid)} at ${p}`).toBe(true);
    }
  });

  it('keeps the whole laptop in the free band until the dolly starts', () => {
    const band = { left: 0, top: box.clearTop, right: width, bottom: box.clearBottom };
    for (const p of STEPS.filter((s) => s >= 0.4 && (box.compact || s <= 0.58))) {
      const { lid, base } = at(p);
      const all = bounds(lid, base);
      expect(contains(band, all), `laptop ${JSON.stringify(all)} in ${JSON.stringify(band)} at ${p}`).toBe(true);
    }
  });

  it('peeks only the closed lid edge above the bottom before the scroll', () => {
    const lid = bounds(at(0).lid);
    expect(lid.top).toBeGreaterThan(height * 0.9);
    expect(lid.top).toBeLessThan(height);
  });

  if (box.compact) return;

  it('ends on an exact 16:10 screen rectangle, centred and inside the viewport', () => {
    const screen = finalScreenRect(frame);
    const [topLeft, topRight, , bottomLeft] = at(1).screen;
    expect(topLeft!.y).toBeCloseTo(topRight!.y, 3);
    expect(topLeft!.x).toBeCloseTo(bottomLeft!.x, 3);
    expect((screen.right - screen.left) / (screen.bottom - screen.top)).toBeCloseTo(SCREEN_W / SCREEN_H, 3);
    expect((screen.left + screen.right) / 2).toBeCloseTo(width / 2, 3);
    expect(contains({ left: 0, top: box.top, right: width, bottom: height }, screen)).toBe(true);
    expect(screen.bottom - screen.top).toBeGreaterThan(height * 0.5);
  });
});

describe('framing maths', () => {
  it('matches the three.js camera and group transforms that draw the scene', () => {
    const box = stageBox(1600, 480);
    const frame = frameStage(box);
    expect(frame.endShift).not.toBe(0);
    for (const p of [0, 0.3, 0.5, 0.62, 0.75, 1]) {
      const pose = poseAt(frame, stateAt(p, false));
      const camera = new PerspectiveCamera(FOV, box.width / box.height, 0.1, 80);
      camera.position.set(0, pose.camera.y, pose.camera.z);
      camera.lookAt(0, pose.target.y, pose.target.z);
      camera.setViewOffset(box.width, box.height, 0, -pose.shift, box.width, box.height);
      camera.updateMatrixWorld(true);
      const group = new Group();
      const lid = new Group();
      group.position.y = pose.laptopY;
      lid.position.set(0, HINGE_Y, HINGE_Z);
      lid.rotation.x = pose.lidAngle;
      group.add(lid);
      group.updateMatrixWorld(true);
      const corner = new Vector3(SCREEN_W / 2, SCREEN_Y + SCREEN_H / 2, SCREEN_Z).applyMatrix4(lid.matrixWorld).project(camera);
      const mine = projectLaptop(box, pose).screen[1]!;
      expect(mine.x).toBeCloseTo(((corner.x + 1) / 2) * box.width, 2);
      expect(mine.y).toBeCloseTo(((1 - corner.y) / 2) * box.height, 2);
    }
  });

  it('is limited by height on wide screens and by width on narrow ones', () => {
    const screenWidth = (w: number, h: number) => {
      const r = finalScreenRect(frameStage({ ...stageBox(w, h), compact: false }));
      return r.right - r.left;
    };
    expect(screenWidth(2000, 700)).toBeCloseTo(screenWidth(3000, 700), 3);
    expect(screenWidth(1000, 1000)).toBeCloseTo(screenWidth(1000, 1200), 3);
  });

  it('shows why the old card spilled: sized from the viewport width, it is wider than the lid', () => {
    // Old CSS: `width: min(72vw, 62rem)`, with no relation to the projected laptop.
    for (const [w, h] of [[1536, 730], [1280, 650], [1366, 620]] as const) {
      const box = stageBox(w, h);
      const lid = bounds(projectLaptop(box, poseAt(frameStage(box), { rise: 1, open: 1, dolly: 1 })).lid);
      expect(Math.min(0.72 * w, 992)).toBeGreaterThan(lid.right - lid.left);
    }
  });
});
