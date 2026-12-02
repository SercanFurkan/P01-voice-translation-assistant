import type { SceneState } from '../types';
import {
  BEZEL_H,
  BEZEL_W,
  D,
  DECK_TOP,
  HINGE_Y,
  HINGE_Z,
  LID_CENTER_Y,
  LID_CLOSED,
  LID_H,
  LID_OPEN,
  LID_T,
  SCREEN_H,
  SCREEN_W,
  SCREEN_Y,
  SCREEN_Z,
  W,
} from './laptop-dims';

/**
 * Camera framing of the laptop scene, as pure maths (no three.js, no DOM).
 *
 * The scene renders exactly these poses, the DOM hand-off card is placed on exactly this projected
 * screen, and the unit tests check exactly these numbers, so the three cannot drift apart.
 *
 * Rule: once the laptop has risen, the lid stays inside the viewport and below `top` (the nav) for the
 * rest of the story. While the lead line is shown (no dolly) the whole laptop also fits between
 * `clearTop` and `clearBottom`. Both limits are fitted by width AND height: the larger distance wins.
 */
export const FOV = 32;
export const LAPTOP_END_Y = -0.35;
const TAN = Math.tan((FOV * Math.PI) / 360);
const START_TARGET = { y: 0.75, z: 0 };
const START_CAMERA_Y = 2.5;
const MIN_START_DISTANCE = 8.2;
/** Share of the viewport width the laptop may take. */
const MAX_WIDTH_SHARE = 0.96;

export interface StageBox {
  /** Canvas size in CSS px. */
  width: number;
  height: number;
  /** Portrait story: no dolly, the caption card sits under the laptop. */
  compact: boolean;
  /** Bottom of the fixed nav, including its margin. */
  top: number;
  /** Free band for the whole laptop before the dolly: below the lead line, above the compact card. */
  clearTop: number;
  clearBottom: number;
}

/** A point in the scene's symmetry plane (x = 0). */
export interface PlanePoint {
  y: number;
  z: number;
}

export interface StageFrame {
  box: StageBox;
  distance: number;
  start: PlanePoint;
  startTarget: PlanePoint;
  end: PlanePoint;
  endTarget: PlanePoint;
  /** Laptop height before it rises: only the lid edge peeks in. */
  laptopStartY: number;
  /** Vertical lens shift (px, down is positive) before and after the dolly. */
  startShift: number;
  endShift: number;
}

export interface StagePose {
  camera: PlanePoint;
  target: PlanePoint;
  laptopY: number;
  lidAngle: number;
  shift: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type Corner = { x: number; y: number };

export interface ProjectedLaptop {
  /** Corners in order around each panel. */
  screen: Corner[];
  bezel: Corner[];
  lid: Corner[];
  base: Corner[];
}

type Pose = Pick<SceneState, 'rise' | 'open' | 'dolly'>;

export const smooth = (t: number) => t * t * (3 - 2 * t);
export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: PlanePoint, b: PlanePoint, t: number): PlanePoint => ({ y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });

/** Same projection as a three.js PerspectiveCamera at x = 0 looking at x = 0, plus the lens shift. */
function projector(camera: PlanePoint, target: PlanePoint, shift: number, width: number, height: number) {
  const len = Math.hypot(target.y - camera.y, target.z - camera.z);
  const fy = (target.y - camera.y) / len;
  const fz = (target.z - camera.z) / len;
  const focal = height / (2 * TAN);
  return (x: number, p: PlanePoint): Corner => {
    const dy = p.y - camera.y;
    const dz = p.z - camera.z;
    const k = focal / (dy * fy + dz * fz);
    return { x: width / 2 + x * k, y: height / 2 - (dz * fy - dy * fz) * k + shift };
  };
}

/** A point of the lid (local y up the lid, local z out of the screen) in scene space. */
function lidPoint(y: number, z: number, angle: number, laptopY: number): PlanePoint {
  return {
    y: laptopY + HINGE_Y + y * Math.cos(angle) - z * Math.sin(angle),
    z: HINGE_Z + y * Math.sin(angle) + z * Math.cos(angle),
  };
}

export function projectLaptop(box: Pick<StageBox, 'width' | 'height'>, pose: StagePose): ProjectedLaptop {
  const project = projector(pose.camera, pose.target, pose.shift, box.width, box.height);
  const panel = (w: number, h: number, centerY: number, z: number): Corner[] => {
    const at = (x: number, y: number) => project(x, lidPoint(y, z, pose.lidAngle, pose.laptopY));
    const lo = centerY - h / 2;
    const hi = centerY + h / 2;
    return [at(-w / 2, hi), at(w / 2, hi), at(w / 2, lo), at(-w / 2, lo)];
  };
  const base: Corner[] = [];
  for (const x of [-W / 2, W / 2]) {
    for (const y of [0, DECK_TOP]) {
      for (const z of [-D / 2, D / 2]) base.push(project(x, { y: pose.laptopY + y, z }));
    }
  }
  return {
    screen: panel(SCREEN_W, SCREEN_H, SCREEN_Y, SCREEN_Z),
    bezel: panel(BEZEL_W, BEZEL_H, SCREEN_Y, SCREEN_Z - 0.001),
    lid: panel(W, LID_H, LID_CENTER_Y, LID_T / 2),
    base,
  };
}

export function bounds(...shapes: Corner[][]): Rect {
  const points = shapes.flat();
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

/** Smallest shift that moves [top, bottom] into [lo, hi]. The top edge wins when it cannot fit. */
function shiftInto(top: number, bottom: number, lo: number, hi: number): number {
  const down = Math.min(0, hi - bottom);
  return Math.max(down, lo - top);
}

export function frameStage(box: StageBox): StageFrame {
  const { width, height, compact } = box;
  const aspect = width / height;
  const startTarget = START_TARGET;

  // Start: the laptop, through its whole opening move, fits the free band by width and height.
  const opening = (distance: number): Rect => {
    const pose = { camera: { y: START_CAMERA_Y, z: distance }, target: startTarget, laptopY: LAPTOP_END_Y, shift: 0 };
    // The lid reaches highest when upright (angle 0), not when fully open.
    const upright = projectLaptop(box, { ...pose, lidAngle: 0 });
    const open = projectLaptop(box, { ...pose, lidAngle: LID_OPEN });
    return bounds(upright.lid, open.lid, open.base);
  };
  let distance = Math.max(MIN_START_DISTANCE, (compact ? 3.9 : 5.4) / (2 * TAN * aspect));
  let extent = opening(distance);
  const bandHeight = Math.max(1, box.clearBottom - box.clearTop);
  for (let i = 0; i < 400; i++) {
    if (extent.bottom - extent.top <= bandHeight && extent.right - extent.left <= width * MAX_WIDTH_SHARE) break;
    distance *= 1.01;
    extent = opening(distance);
  }
  const start = { y: START_CAMERA_Y, z: distance };
  const startShift = shiftInto(extent.top, extent.bottom, box.clearTop, box.clearBottom);

  // End of the dolly: on the screen normal, so the screen projects to an exact rectangle. The distance
  // is the largest of: screen width, screen height, and the lid between the nav and the keyboard peek.
  const endTarget = lidPoint(SCREEN_Y, SCREEN_Z, LID_OPEN, LAPTOP_END_Y);
  const endBottom = height - Math.max(16, height * 0.085);
  const endHeight = Math.max(1, endBottom - box.top);
  const endDistance = Math.max(
    SCREEN_W / 0.8 / (2 * TAN * aspect),
    SCREEN_H / 0.74 / (2 * TAN),
    // The lid is slightly further away than the screen it is measured against.
    (LID_H * height) / (2 * TAN * endHeight),
  );
  const end = {
    y: endTarget.y - Math.sin(LID_OPEN) * endDistance,
    z: endTarget.z + Math.cos(LID_OPEN) * endDistance,
  };
  const endLid = bounds(
    projectLaptop(box, { camera: end, target: endTarget, laptopY: LAPTOP_END_Y, lidAngle: LID_OPEN, shift: 0 }).lid,
  );
  const endShift = shiftInto(endLid.top, endLid.bottom, box.top, endBottom);

  // Start height: the lid edge peeks above the bottom of the viewport.
  const project = projector(start, startTarget, 0, width, height);
  const ndcY = (y: number) => 1 - (2 * project(0, { y, z: -0.4 }).y) / height;
  const y0 = ndcY(0.2);
  const y1 = ndcY(1.2);
  const laptopStartY = ((compact ? -0.965 : -0.96) - y0) / (y1 - y0);

  return { box, distance, start, startTarget, end, endTarget, laptopStartY, startShift, endShift };
}

export function poseAt(frame: StageFrame, state: Pose): StagePose {
  const rise = smooth(clamp01(state.rise));
  const open = smooth(clamp01(state.open));
  const dolly = frame.box.compact ? 0 : smooth(clamp01(state.dolly));
  return {
    camera: mix(frame.start, frame.end, dolly),
    target: mix(frame.startTarget, frame.endTarget, dolly),
    laptopY: lerp(frame.laptopStartY, LAPTOP_END_Y, rise),
    lidAngle: lerp(LID_CLOSED, LID_OPEN, open),
    shift: lerp(frame.startShift * rise, frame.endShift, dolly),
  };
}

/** Where the 3D screen ends up on the page: the DOM hand-off card lives inside this rectangle. */
export function finalScreenRect(frame: StageFrame): Rect {
  return bounds(projectLaptop(frame.box, poseAt(frame, { rise: 1, open: 1, dolly: 1 })).screen);
}
