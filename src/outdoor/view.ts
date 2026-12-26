import type { Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';

export interface Axes {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/** World to screen for any three axes, with depth 1 at `near` falling to 0 far away. */
export function perspective(eye: Vec3, a: Axes, tanX: number, tanY: number, near: number, jitter: [number, number] = [0, 0]): Mat4 {
  const row = (v: Vec3, s: number, j: number): [number, number, number, number] => {
    const c: Vec3 = [v[0] * s + a.forward[0] * j, v[1] * s + a.forward[1] * j, v[2] * s + a.forward[2] * j];
    return [...c, -v3.dot(c, eye)];
  };
  const x = row(a.right, 1 / tanX, jitter[0]);
  const y = row(a.up, 1 / tanY, jitter[1]);
  const w = row(a.forward, 1, 0);
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) m.set([x[c]!, y[c]!, c === 3 ? near : 0, w[c]!], c * 4);
  return m;
}

/** What a lamp sees, for its shadows: depth 0 at `near` rising to 1 far away. */
export function lampView(eye: Vec3, a: Axes, tanX: number, tanY: number, near: number): Mat4 {
  const m = perspective(eye, a, tanX, tanY, near);
  for (let c = 0; c < 4; c++) m[c * 4 + 2] = m[c * 4 + 3]! - (c === 3 ? near : 0);
  return m;
}

export interface SunBox {
  matrix: Mat4;
  /** Metres across, deep and high. */
  wide: number;
  deep: number;
  high: number;
  axes: Axes;
  /** Middle in the sun's own directions: right, up, towards the sun. */
  middle: Vec3;
}

/** Whether the shadow of something inside a ball may fall into a box of sun rays. */
export function casts(box: SunBox, x: number, y: number, z: number, r: number): boolean {
  const { right, up, forward } = box.axes;
  const [mr, mu, mf] = box.middle;
  return Math.abs(x * right[0] + y * right[1] + z * right[2] - mr) < box.wide / 2 + r
    && Math.abs(x * up[0] + y * up[1] + z * up[2] - mu) < box.high / 2 + r
    && Math.abs(-(x * forward[0] + y * forward[1] + z * forward[2]) - mf) < box.deep + r;
}
/** How large a ball around a tree is, boughs, roots and what the wind does to it, by its height. */
export const treeBall = (tall: number): number => tall * 0.65 + 1.5;

/** A box of parallel sun rays around a place, moved in whole texels so that shadow edges stay still. */
export function sunBox(sun: Vec3, at: Vec3, wide: number, high: number, lift: number, back: number, deep: number, size: number): SunBox {
  const right = v3.norm(v3.cross([0, 1, 0], sun));
  const up = v3.cross(sun, right);
  const snap = (x: number, t: number) => Math.round(x / t) * t;
  const cx = snap(v3.dot(at, right), wide / size);
  const cy = snap(v3.dot(at, up) + lift, high / size);
  const cz = v3.dot(at, sun);
  const m = new Float32Array(16);
  for (let c = 0; c < 3; c++) m.set([(right[c]! * 2) / wide, (up[c]! * 2) / high, -sun[c]! / deep, 0], c * 4);
  m.set([(-cx * 2) / wide, (-cy * 2) / high, (cz + back) / deep, 1], 12);
  return { matrix: m, wide, deep, high, axes: { right, up, forward: v3.scale(sun, -1) }, middle: [cx, cy, cz] };
}

/** Faces of a cube map, in the order and handedness the graphics chip expects. */
export const CUBE_FACES: Axes[] = [
  { forward: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] },
  { forward: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] },
  { forward: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1] },
  { forward: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1] },
  { forward: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
  { forward: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] },
];
