import {
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Object3D,
  Path,
  PlaneGeometry,
  Quaternion,
  Shape,
  Vector3,
  type BufferGeometry,
  type Material,
  type Texture,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/** Dimensions in scene units. */
export const W = 3.4;
export const D = 2.3;
const LID_H = 2.22;
const LID_T = 0.07;
const HINGE_Y = 0.225;
const HINGE_Z = -D / 2 + 0.08;
/** Screen panel sits inside the bezel with the same 0.05 margin on every side. */
export const SCREEN_W = W - 0.2;
export const SCREEN_H = (SCREEN_W * 10) / 16;
const BEZEL_H = SCREEN_H + 0.1;
const SCREEN_Y = 0.045 + LID_H / 2 + 0.012;
const SCREEN_Z = LID_T / 2 + 0.01;

export const LID_CLOSED = Math.PI / 2 - 0.004;
export const LID_OPEN = -0.32;

export interface Laptop {
  group: Group;
  lid: Group;
  screen: Mesh;
  dispose(): void;
  /** Screen centre and outward normal when the lid is fully open and the group sits at the origin. */
  openScreenPose(): { center: Vector3; normal: Vector3 };
}

/** Rounded rectangle path centred on (cx, cy). */
function roundedRect(path: Shape | Path, cx: number, cy: number, w: number, h: number, r: number) {
  const x = cx - w / 2;
  const y = cy - h / 2;
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y);
  path.quadraticCurveTo(x + w, y, x + w, y + r);
  path.lineTo(x + w, y + h - r);
  path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  path.lineTo(x + r, y + h);
  path.quadraticCurveTo(x, y + h, x, y + h - r);
  path.lineTo(x, y + r);
  path.quadraticCurveTo(x, y, x + r, y);
}

/**
 * A generic (unbranded) laptop built from primitives: anodised aluminium body with a recessed
 * keyboard well and trackpad, instanced rounded keycaps, a hinge with a real gap and a thin lid
 * with a glass bezel and a separate screen panel. `screenMaterial` and `glareMaterial` come from the caller.
 */
export function buildLaptop(screenMaterial: Material, glareMaterial: Material, envMap: Texture): Laptop {
  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const track = <T extends BufferGeometry>(g: T): T => (geometries.push(g), g);
  const trackMat = <T extends Material>(m: T): T => (materials.push(m), m);

  const aluminium = trackMat(
    new MeshPhysicalMaterial({
      color: 0xb9b6b2,
      metalness: 0.85,
      roughness: 0.38,
      clearcoat: 0.18,
      clearcoatRoughness: 0.35,
      envMap,
      envMapIntensity: 1.0,
    }),
  );
  const wellMat = trackMat(new MeshPhysicalMaterial({ color: 0x0b0807, metalness: 0.2, roughness: 0.8, envMap, envMapIntensity: 0.3 }));
  const keyMat = trackMat(
    new MeshPhysicalMaterial({ color: 0x1a1412, metalness: 0.1, roughness: 0.55, clearcoat: 0.08, envMap, envMapIntensity: 0.5 }),
  );
  const glassMat = trackMat(
    new MeshPhysicalMaterial({ color: 0x020202, metalness: 0, roughness: 0.1, clearcoat: 0.2, clearcoatRoughness: 0.2, envMap, envMapIntensity: 0.02 }),
  );
  const padMat = trackMat(
    new MeshPhysicalMaterial({ color: 0xb4b0ab, metalness: 0.6, roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.2, envMap, envMapIntensity: 0.6 }),
  );
  const hingeMat = trackMat(new MeshPhysicalMaterial({ color: 0x8e8a86, metalness: 0.95, roughness: 0.4, envMap, envMapIntensity: 0.6 }));

  const group = new Group();

  // Lower body: slim rounded slab. The well floor is its top face.
  const bodyH = 0.12;
  // Inset so the deck shell below is the only visible outer wall (no seam / second slab).
  const body = new Mesh(track(new RoundedBoxGeometry(W - 0.08, bodyH, D - 0.08, 2, 0.02)), aluminium);
  body.position.y = bodyH / 2;
  group.add(body);

  // Top deck: extruded plate with a keyboard well and a trackpad cut-out (a real recess).
  // The shape lives in XY and is rotated flat, so shape +y becomes world -z.
  const bevel = 0.014;
  const deckTop = 0.16;
  const deckT = deckTop - 2 * bevel;
  const outer = new Shape();
  roundedRect(outer, 0, 0, W - 0.028, D - 0.028, 0.06);
  const wellW = 3.04;
  const wellD = 1.16;
  const wellZ = -0.5;
  const padW = 1.3;
  const padD = 0.6;
  const padZ = 0.66;
  const well = new Path();
  roundedRect(well, 0, -wellZ, wellW, wellD, 0.05);
  const padCut = new Path();
  roundedRect(padCut, 0, -padZ, padW, padD, 0.05);
  outer.holes.push(well, padCut);
  const deck = new Mesh(
    track(
      new ExtrudeGeometry(outer, {
        depth: deckT,
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 4,
        curveSegments: 10,
      }),
    ),
    aluminium,
  );
  deck.rotation.x = -Math.PI / 2;
  // One extrusion spans floor to top: a single aluminium wall with a chamfer at both edges.
  deck.position.y = bevel;
  group.add(deck);

  const wellFloor = new Mesh(track(new RoundedBoxGeometry(wellW - 0.02, 0.01, wellD - 0.02, 2, 0.004)), wellMat);
  wellFloor.position.set(0, bodyH + 0.002, wellZ);
  group.add(wellFloor);

  const pad = new Mesh(track(new RoundedBoxGeometry(padW - 0.03, 0.02, padD - 0.03, 4, 0.008)), padMat);
  pad.position.set(0, deckTop - 0.016, padZ);
  group.add(pad);

  // Keys: one instanced rounded cap, 5 rows x 14 columns, wide space bar on the front row.
  const pitch = 0.2;
  const widths: number[][] = [];
  for (let r = 0; r < 4; r++) widths.push(Array<number>(14).fill(1));
  widths.push([1, 1, 1, 6, 1, 1, 1, 1, 1]);
  const keyH = 0.055;
  const cap = track(new RoundedBoxGeometry(1, keyH, 1, 3, 0.2));
  const count = widths.reduce((n, row) => n + row.length, 0);
  const keys = new InstancedMesh(cap, keyMat, count);
  const m = new Matrix4();
  const identity = new Quaternion();
  const scale = new Vector3();
  const pos = new Vector3();
  let index = 0;
  widths.forEach((row, r) => {
    let x = (-14 * pitch) / 2;
    const z = wellZ - wellD / 2 + 0.12 + pitch * r;
    for (const w of row) {
      pos.set(x + (w * pitch) / 2, bodyH + keyH / 2 + 0.008, z);
      scale.set(w * pitch - 0.045, 1, pitch - 0.045);
      m.compose(pos, identity, scale);
      keys.setMatrixAt(index++, m);
      x += w * pitch;
    }
  });
  keys.instanceMatrix.needsUpdate = true;
  group.add(keys);

  // Hinge cylinder, with a visible gap between the lid and the body.
  const hinge = new Mesh(track(new CylinderGeometry(0.055, 0.055, W * 0.78, 28)), hingeMat);
  hinge.rotation.z = Math.PI / 2;
  hinge.position.set(0, HINGE_Y, HINGE_Z);
  group.add(hinge);

  // Lid pivots at the hinge axis. Local +y runs up the lid, +z is the inner (screen) face.
  const lid = new Group();
  lid.position.set(0, HINGE_Y, HINGE_Z);
  group.add(lid);
  const shell = new Mesh(track(new RoundedBoxGeometry(W, LID_H, LID_T, 8, 0.034)), aluminium);
  shell.position.y = 0.045 + LID_H / 2;
  lid.add(shell);
  const bezel = new Mesh(track(new RoundedBoxGeometry(W - 0.1, BEZEL_H, 0.014, 4, 0.02)), glassMat);
  bezel.position.set(0, shell.position.y + 0.012, LID_T / 2 + 0.002);
  lid.add(bezel);

  const screen = new Mesh(track(new PlaneGeometry(SCREEN_W, SCREEN_H)), screenMaterial);
  screen.position.set(0, SCREEN_Y, SCREEN_Z);
  lid.add(screen);
  const glare = new Mesh(track(new PlaneGeometry(SCREEN_W, SCREEN_H)), glareMaterial);
  glare.position.set(0, SCREEN_Y, SCREEN_Z + 0.002);
  lid.add(glare);

  lid.rotation.x = LID_CLOSED;

  return {
    group,
    lid,
    screen,
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((mt) => mt.dispose());
    },
    openScreenPose() {
      const prev = lid.rotation.x;
      lid.rotation.x = LID_OPEN;
      const root = new Object3D();
      root.add(group);
      root.updateMatrixWorld(true);
      const center = new Vector3();
      screen.getWorldPosition(center);
      const normal = new Vector3(0, 0, 1).applyQuaternion(screen.getWorldQuaternion(new Quaternion()));
      root.remove(group);
      lid.rotation.x = prev;
      group.updateMatrixWorld(true);
      return { center, normal };
    },
  };
}
