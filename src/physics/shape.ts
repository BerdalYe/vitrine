import type { Quat } from '../math/mat';
import type { Vec3 } from '../math/vec';
import { buildTree } from '../scene/bvh';
import type { Geometry } from '../scene/geometry';
import { convexHull, makeHull, type Hull } from './hull';

/** What a thing is made of, as far as knocking into other things goes. */
export interface Substance {
  /** kg per cubic metre. */
  density: number;
  /** Grip: 0 is ice, 1 is rubber. */
  friction: number;
  /** Share of speed kept in a bounce against something of the same kind. */
  bounce: number;
  /** GPa. In a bounce between two materials the softer one, which gives the most, decides. */
  stiffness: number;
  /** Lever arm that slows rolling, as a share of the radius. */
  rolling: number;
}

export const SUBSTANCES = {
  wood: { density: 680, friction: 0.42, bounce: 0.42, stiffness: 10, rolling: 0.005 },
  steel: { density: 7850, friction: 0.28, bounce: 0.93, stiffness: 200, rolling: 0.0015 },
  brass: { density: 8500, friction: 0.3, bounce: 0.8, stiffness: 100, rolling: 0.002 },
  stone: { density: 2700, friction: 0.55, bounce: 0.5, stiffness: 50, rolling: 0.004 },
  glass: { density: 2500, friction: 0.3, bounce: 0.88, stiffness: 70, rolling: 0.0015 },
  ceramic: { density: 2300, friction: 0.45, bounce: 0.55, stiffness: 60, rolling: 0.003 },
  rubber: { density: 1100, friction: 0.95, bounce: 0.82, stiffness: 0.01, rolling: 0.012 },
  cork: { density: 240, friction: 0.6, bounce: 0.6, stiffness: 0.02, rolling: 0.015 },
  ice: { density: 917, friction: 0.03, bounce: 0.3, stiffness: 9, rolling: 0.001 },
} satisfies Record<string, Substance>;
export type SubstanceName = keyof typeof SUBSTANCES;

export interface MeshShape {
  kind: 'mesh';
  positions: Float32Array;
  indices: Uint32Array;
  /** Boxes over the triangles, for finding the few that matter. */
  tree: ReturnType<typeof buildTree>;
  /** Per triangle side: 1 where the surface turns outwards, so that something can really rest on that edge. */
  sharp: Uint8Array;
}
export type Shape =
  | { kind: 'ball'; radius: number }
  | { kind: 'capsule'; radius: number; half: number }
  /** `round`: a cylinder, which rolls without feeling its corners. */
  | { kind: 'hull'; hull: Hull; round?: { radius: number; half: number } }
  | MeshShape;

export const ball = (radius: number): Shape => ({ kind: 'ball', radius });
/** A rod with round ends along Y. `length` runs from centre to centre of the ends. */
export const capsule = (radius: number, length: number): Shape => ({ kind: 'capsule', radius, half: length / 2 });

export function block(size: Vec3): Shape {
  const [x, y, z] = [size[0] / 2, size[1] / 2, size[2] / 2];
  const corners: Vec3[] = [];
  for (let i = 0; i < 8; i++) corners.push([i & 1 ? x : -x, i & 2 ? y : -y, i & 4 ? z : -z]);
  return { kind: 'hull', hull: { ...makeHull(corners, [[1, 3, 7, 5], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4], [4, 5, 7, 6], [0, 2, 3, 1]]), box: [x, y, z] } };
}

/** Stands along Y. */
export function cylinder(radius: number, height: number, sides = 20): Shape {
  const h = height / 2;
  const corners: Vec3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    corners.push([Math.cos(a) * radius, -h, Math.sin(a) * radius], [Math.cos(a) * radius, h, Math.sin(a) * radius]);
  }
  const ring = corners.map((_, i) => i);
  const faces = [ring.filter((i) => i % 2 === 0), ring.filter((i) => i % 2 === 1).reverse()];
  for (let i = 0; i < sides; i++) {
    const [a, b] = [i * 2, ((i + 1) % sides) * 2];
    faces.push([a, a + 1, b + 1, b]);
  }
  return { kind: 'hull', hull: { ...makeHull(corners, faces), rough: false }, round: { radius, half: h } };
}

/** Any solid without dents, from its corners or from the geometry that is drawn. */
export function hull(from: Geometry | ArrayLike<number>, mostCorners = 48): Shape {
  return { kind: 'hull', hull: convexHull('positions' in from ? from.positions : from, mostCorners) };
}

/** The drawn surface itself, dents and holes included. Only for things that never move: a bowl, a ramp, a room. */
export function surface(g: Geometry): Shape {
  const count = g.indices.length / 3;
  const boxes = new Float32Array(count * 6);
  const P = (i: number, k: number) => g.positions[g.indices[i]! * 3 + k]!;
  for (let t = 0; t < count; t++)
    for (let k = 0; k < 3; k++) {
      boxes[t * 6 + k] = Math.min(P(t * 3, k), P(t * 3 + 1, k), P(t * 3 + 2, k));
      boxes[t * 6 + 3 + k] = Math.max(P(t * 3, k), P(t * 3 + 1, k), P(t * 3 + 2, k));
    }
  const normal = (t: number): Vec3 => {
    const e = [0, 1, 2].map((k) => P(t * 3 + 1, k) - P(t * 3, k));
    const f = [0, 1, 2].map((k) => P(t * 3 + 2, k) - P(t * 3, k));
    const n: Vec3 = [e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!];
    const l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  // Drawn corners are doubled where normals differ, so sides are matched by place.
  let size = 0;
  for (const x of g.positions) size = Math.max(size, Math.abs(x));
  const name = (i: number) => [0, 1, 2].map((k) => Math.round((P(i, k) / size) * 2e5)).join();
  const sides = new Map<string, number>();
  for (let i = 0; i < count * 3; i++) sides.set(`${name(i)}|${name(i - (i % 3) + ((i + 1) % 3))}`, i);
  const sharp = new Uint8Array(count * 3).fill(1);
  for (let i = 0; i < count * 3; i++) {
    const other = sides.get(`${name(i - (i % 3) + ((i + 1) % 3))}|${name(i)}`);
    if (other === undefined) continue;
    const [t, u] = [Math.floor(i / 3), Math.floor(other / 3)];
    const [n, m] = [normal(t), normal(u)];
    const tip = u * 3 + ((other % 3) + 2) % 3;
    const rise = [0, 1, 2].reduce((s, k) => s + n[k]! * (P(tip, k) - P(i, k)), 0);
    sharp[i] = n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0.985 && rise < 0 ? 1 : 0;
  }
  return { kind: 'mesh', positions: g.positions, indices: g.indices, tree: buildTree(boxes, 4), sharp };
}

/** Volume, centre and spread of a shape filled evenly. Spread: xx, yy, zz, xy, xz, yz of the integral of r². */
export interface Bulk {
  volume: number;
  center: Vec3;
  /** Second moments about the shape's own origin: integral of x², y², z², xy, xz, yz. */
  second: [number, number, number, number, number, number];
}

export function bulk(shape: Shape): Bulk {
  if (shape.kind === 'mesh') return { volume: 0, center: [0, 0, 0], second: [0, 0, 0, 0, 0, 0] };
  if (shape.kind === 'ball') {
    const volume = (4 / 3) * Math.PI * shape.radius ** 3;
    const s = (volume * shape.radius ** 2) / 5;
    return { volume, center: [0, 0, 0], second: [s, s, s, 0, 0, 0] };
  }
  if (shape.kind === 'capsule' || shape.round) {
    const [r, h] = shape.kind === 'capsule' ? [shape.radius, shape.half] : [shape.round!.radius, shape.round!.half];
    const rod = Math.PI * r * r * 2 * h;
    let volume = rod;
    let side = (rod * r * r) / 4;
    let along = (rod * h * h) / 3;
    if (shape.kind === 'capsule') {
      const ends = (4 / 3) * Math.PI * r ** 3;
      volume += ends;
      side += (ends * r * r) / 5;
      along += ends * ((r * r) / 5 + h * h + (3 / 4) * r * h);
    }
    return { volume, center: [0, 0, 0], second: [side, along, side, 0, 0, 0] };
  }
  // Sum of the pyramids from the origin to every face.
  const { verts, faces } = shape.hull;
  let volume = 0;
  const c = [0, 0, 0];
  const s = [0, 0, 0, 0, 0, 0];
  const pair = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]] as const;
  for (const f of faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const p = [f[0]!, f[k]!, f[k + 1]!].map((v) => [verts[v * 3]!, verts[v * 3 + 1]!, verts[v * 3 + 2]!]) as [number[], number[], number[]];
      const [a, b, d] = p as [Vec3, Vec3, Vec3];
      const v = (a[0] * (b[1] * d[2] - b[2] * d[1]) + a[1] * (b[2] * d[0] - b[0] * d[2]) + a[2] * (b[0] * d[1] - b[1] * d[0])) / 6;
      volume += v;
      const sum = [0, 1, 2].map((i) => a[i]! + b[i]! + d[i]!);
      for (let i = 0; i < 3; i++) c[i]! += (v * sum[i]!) / 4;
      pair.forEach(([i, j], n) => (s[n]! += (v / 20) * (sum[i]! * sum[j]! + p.reduce((t, q) => t + q[i]! * q[j]!, 0))));
    }
  return { volume, center: [c[0]! / volume, c[1]! / volume, c[2]! / volume], second: s as Bulk['second'] };
}

/** A shape's place on a body made of several. */
export interface Part {
  shape: Shape;
  position?: Vec3;
  rotation?: Quat;
}
