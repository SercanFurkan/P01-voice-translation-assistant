import { BufferAttribute, BufferGeometry, Mesh, ShaderMaterial, Vector2 } from 'three';

/** Number of light streaks (half per side). */
export const STREAK_COUNT = 56;

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/**
 * Overall streak intensity from scroll progress: grows while the lid opens, peaks when it is open
 * and fades as the camera moves in. Always 0 while the lid is closed or once the camera has arrived.
 */
export function streakStrength(open: number, dolly: number): number {
  const rise = smooth(clamp01((open - 0.04) / 0.96));
  const fade = 1 - smooth(clamp01(dolly / 0.45));
  return rise * fade;
}

/** Deterministic pseudo random generator (mulberry32), so the burst looks the same every time. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Warm amber, deeper amber and a few jade streaks: visible on the cream background. */
const PALETTE: Array<[number, number, number]> = [
  [0xe8 / 255, 0xa8 / 255, 0x68 / 255],
  [0xa4 / 255, 0x5d / 255, 0x1c / 255],
  [0x6f / 255, 0xca / 255, 0xb7 / 255],
];

export interface StreakData {
  /** Per vertex (4 per streak): x = 0 tail / 1 head, y = -1..1 across the line. */
  corner: Float32Array;
  /** Per vertex: x = side (-1 left, 1 right), y = start height in NDC, z = phase 0..1, w = speed/size factor 0.5..1.5. */
  seed: Float32Array;
  /** Per vertex colour. */
  color: Float32Array;
  index: Uint16Array;
}

export function buildStreakData(count = STREAK_COUNT, seed = 7): StreakData {
  const rand = rng(seed);
  const corner = new Float32Array(count * 8);
  const seeds = new Float32Array(count * 16);
  const color = new Float32Array(count * 12);
  const index = new Uint16Array(count * 6);
  const quad: Array<[number, number]> = [
    [0, -1],
    [1, -1],
    [1, 1],
    [0, 1],
  ];
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const y = (rand() * 2 - 1) * 0.92;
    const phase = rand();
    const factor = 0.5 + rand();
    const pick = rand();
    // Mostly amber, some deep amber, a few jade.
    const rgb = pick < 0.16 ? PALETTE[2]! : pick < 0.5 ? PALETTE[1]! : PALETTE[0]!;
    for (let v = 0; v < 4; v++) {
      const k = i * 4 + v;
      corner[k * 2] = quad[v]![0];
      corner[k * 2 + 1] = quad[v]![1];
      seeds.set([side, y, phase, factor], k * 4);
      color.set(rgb, k * 3);
    }
    index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
  }
  return { corner, seed: seeds, color, index };
}

const VERT = /* glsl */ `
attribute vec2 aCorner;
attribute vec4 aSeed;
attribute vec3 aColor;
uniform float uProg;
uniform float uTime;
uniform float uStrength;
uniform float uAspect;
uniform vec2 uTarget;
uniform vec2 uViewPx;
varying float vAlong;
varying float vAcross;
varying float vAlpha;
varying vec3 vColor;

void main() {
  // Work in a square-pixel space (x scaled by the aspect ratio) so streaks keep their angle.
  vec2 sq = vec2(uAspect, 1.0);
  vec2 start = vec2(aSeed.x * 1.3, aSeed.y) * sq;
  vec2 target = uTarget * sq;
  vec2 stop = mix(target, start, 0.26);
  float p = fract(aSeed.z + uProg * 1.7 + uTime * 0.16 * aSeed.w);
  float e = p * p;
  vec2 dir = normalize(stop - start);
  vec2 head = mix(start, stop, e);
  float len = (0.14 + 0.6 * p) * aSeed.w;
  vec2 tail = head - dir * len;
  vec2 pos = mix(tail, head, aCorner.x);
  vec2 nrm = vec2(-dir.y, dir.x);
  float px = 2.0 / uViewPx.y;
  float halfW = (1.6 + 2.0 * aSeed.w) * px;
  pos += nrm * aCorner.y * halfW;
  gl_Position = vec4(pos / sq, 0.0, 1.0);
  vAlong = aCorner.x;
  vAcross = aCorner.y;
  vAlpha = uStrength * smoothstep(0.0, 0.14, p) * (1.0 - smoothstep(0.82, 1.0, p));
  vColor = aColor;
}
`;

const FRAG = /* glsl */ `
precision highp float;
varying float vAlong;
varying float vAcross;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float core = 1.0 - vAcross * vAcross;
  float tailFade = pow(vAlong, 1.15);
  float a = vAlpha * core * tailFade * 1.0;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor, a);
}
`;

export interface Streaks {
  mesh: Mesh;
  /** Pushes scroll values; target is the screen centre in NDC. */
  update(state: { open: number; dolly: number }, target: Vector2): number;
  setViewport(aspect: number, drawingW: number, drawingH: number): void;
  setTime(seconds: number): void;
  dispose(): void;
}

/** Thin motion-blurred light lines flying in from both edges toward the laptop screen. */
export function createStreaks(): Streaks {
  const data = buildStreakData();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(STREAK_COUNT * 12), 3));
  geometry.setAttribute('aCorner', new BufferAttribute(data.corner, 2));
  geometry.setAttribute('aSeed', new BufferAttribute(data.seed, 4));
  geometry.setAttribute('aColor', new BufferAttribute(data.color, 3));
  geometry.setIndex(new BufferAttribute(data.index, 1));
  const uniforms = {
    uProg: { value: 0 },
    uTime: { value: 0 },
    uStrength: { value: 0 },
    uAspect: { value: 1 },
    uTarget: { value: new Vector2(0, 0) },
    uViewPx: { value: new Vector2(1, 1) },
  };
  const material = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 100;
  mesh.visible = false;
  return {
    mesh,
    update(state, target) {
      const s = streakStrength(state.open, state.dolly);
      uniforms.uStrength.value = s;
      uniforms.uProg.value = clamp01(state.open) * 0.6;
      uniforms.uTarget.value.copy(target);
      mesh.visible = s > 0.002;
      return s;
    },
    setViewport(aspect, w, h) {
      uniforms.uAspect.value = aspect;
      uniforms.uViewPx.value.set(w, h);
    },
    setTime(seconds) {
      uniforms.uTime.value = seconds;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
