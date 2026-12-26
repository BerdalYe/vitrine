import { v3, type Vec3 } from '../math/vec';

/** A convex solid: flat faces, listed so that their corners run counter-clockwise seen from outside. */
export interface Hull {
  /** xyz per corner. */
  verts: Float64Array;
  faces: number[][];
  /** xyz per face, pointing out, and the distance of its plane from the origin. */
  normals: Float64Array;
  offsets: Float64Array;
  /** Four numbers per edge: from corner, to corner, face on its left, face on its right. */
  edges: Int32Array;
  /** Edges by the way they point: places in `edges`, in groups that run side by side. A round column has many. */
  ways: Int32Array[];
  /** Has sides that lie nearly level with their neighbour, so that it can rest on more than one at a time. */
  rough: boolean;
  /** Its origin does not lie inside it, as for the pieces of an arch. */
  hollow: boolean;
  /** Half its size, when it is a plain block. */
  box?: [number, number, number];
}

export function makeHull(corners: Vec3[], faces: number[][]): Hull {
  const normals = new Float64Array(faces.length * 3);
  const offsets = new Float64Array(faces.length);
  const owner = new Map<number, number>();
  const n = corners.length;
  faces.forEach((f, i) => {
    // Newell's method: stays exact for long faces with corners almost in line.
    let nrm: Vec3 = [0, 0, 0];
    let mid: Vec3 = [0, 0, 0];
    f.forEach((v, k) => {
      const w = f[(k + 1) % f.length]!;
      nrm = v3.add(nrm, v3.cross(corners[v]!, corners[w]!));
      mid = v3.add(mid, corners[v]!);
      owner.set(v * n + w, i);
    });
    nrm = v3.norm(nrm);
    normals.set(nrm, i * 3);
    offsets[i] = v3.dot(nrm, v3.scale(mid, 1 / f.length));
  });
  const edges: number[] = [];
  let rough = false;
  for (const [key, left] of owner) {
    const [v, w] = [Math.floor(key / n), key % n];
    if (v > w) continue;
    const right = owner.get(w * n + v);
    if (right === undefined) throw new Error('makeHull: the solid has a hole');
    edges.push(v, w, left, right);
    const [p, q] = [left * 3, right * 3];
    if (normals[p]! * normals[q]! + normals[p + 1]! * normals[q + 1]! + normals[p + 2]! * normals[q + 2]! > 0.94) rough = true;
  }
  const verts = new Float64Array(corners.flat());
  return { verts, faces, normals, offsets, edges: Int32Array.from(edges), ways: sideBySide(verts, edges), rough, hollow: offsets.some((d) => d <= 0) };
}

/** Groups edges that point the same way, or the opposite one. */
export function sideBySide(verts: ArrayLike<number>, edges: ArrayLike<number>): Int32Array[] {
  const groups: { way: Vec3; list: number[] }[] = [];
  for (let e = 0; e < edges.length; e += 4) {
    const [p, q] = [edges[e]! * 3, edges[e + 1]! * 3];
    const way = v3.norm([verts[q]! - verts[p]!, verts[q + 1]! - verts[p + 1]!, verts[q + 2]! - verts[p + 2]!]);
    const same = groups.find((g) => v3.len(v3.cross(g.way, way)) < 1e-7);
    if (same) same.list.push(e);
    else groups.push({ way, list: [e] });
  }
  return groups.map((g) => Int32Array.from(g.list));
}

/**
 * Smallest convex solid around some points. Takes the point that sticks out furthest each time, so stopping at
 * `most` corners still gives the best fit for that number.
 */
export function convexHull(points: ArrayLike<number>, most = 48): Hull {
  const all: Vec3[] = [];
  const seen = new Set<string>();
  let size = 0;
  for (let i = 0; i < points.length; i++) size = Math.max(size, Math.abs(points[i]!));
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p: Vec3 = [points[i]!, points[i + 1]!, points[i + 2]!];
    const key = p.map((x) => Math.round((x / size) * 1e6)).join();
    if (!seen.has(key)) seen.add(key), all.push(p);
  }
  const eps = size * 1e-5;
  const far = (f: (p: Vec3) => number) => all.reduce((best, p, i) => (f(p) > f(all[best]!) ? i : best), 0);
  const a = far((p) => -p[0]);
  const b = far((p) => v3.dist(p, all[a]!));
  const ab = v3.norm(v3.sub(all[b]!, all[a]!));
  const c = far((p) => v3.len(v3.cross(v3.sub(p, all[a]!), ab)));
  const n0 = v3.norm(v3.cross(ab, v3.sub(all[c]!, all[a]!)));
  const d = far((p) => Math.abs(v3.dot(v3.sub(p, all[a]!), n0)));
  if (all.length < 4 || Math.abs(v3.dot(v3.sub(all[d]!, all[a]!), n0)) < eps * 10) throw new Error('convexHull: the points are flat');

  type Tri = { v: [number, number, number]; n: Vec3; d: number };
  const tri = (i: number, j: number, k: number): Tri => {
    const n = v3.norm(v3.cross(v3.sub(all[j]!, all[i]!), v3.sub(all[k]!, all[i]!)));
    return { v: [i, j, k], n, d: v3.dot(n, all[i]!) };
  };
  const flip = v3.dot(v3.sub(all[d]!, all[a]!), n0) > 0;
  let tris = flip
    ? [tri(a, c, b), tri(a, b, d), tri(b, c, d), tri(c, a, d)]
    : [tri(a, b, c), tri(a, d, b), tri(b, d, c), tri(c, d, a)];
  for (let used = 4; used < most; used++) {
    let best = -1;
    let out = eps;
    all.forEach((p, i) => {
      for (const t of tris) {
        const h = v3.dot(t.n, p) - t.d;
        if (h > out) [out, best] = [h, i];
      }
    });
    if (best < 0) break;
    const p = all[best]!;
    // Faces the point can see go; new ones run from it to the rim of the gap.
    const lit = tris.filter((t) => v3.dot(t.n, p) - t.d > eps * 0.01);
    const rim = new Set<string>();
    for (const { v } of lit) for (let k = 0; k < 3; k++) rim.add(`${v[k]},${v[(k + 1) % 3]}`);
    tris = tris.filter((t) => !lit.includes(t));
    for (const e of rim) {
      const [i, j] = e.split(',').map(Number) as [number, number];
      if (!rim.has(`${j},${i}`)) tris.push(tri(i, j, best));
    }
  }

  // Triangles in one plane become one face, which gives resting contact its full width.
  const group = tris.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i]!)));
  const side = new Map<string, number>();
  tris.forEach((t, i) => t.v.forEach((v, k) => side.set(`${v},${t.v[(k + 1) % 3]}`, i)));
  const flat = eps * 20;
  for (const [key, i] of side) {
    const [v, w] = key.split(',');
    const j = side.get(`${w},${v}`)!;
    const [s, t] = [tris[i]!, tris[j]!];
    if (v3.dot(s.n, t.n) > 0.9998 && t.v.every((q) => Math.abs(v3.dot(s.n, all[q]!) - s.d) < flat)) group[root(i)] = root(j);
  }
  const next = new Map<number, Map<number, number>>();
  tris.forEach((t, i) => t.v.forEach((v, k) => {
    const w = t.v[(k + 1) % 3]!;
    if (root(side.get(`${w},${v}`)!) === root(i)) return;
    if (!next.has(root(i))) next.set(root(i), new Map());
    next.get(root(i))!.set(v, w);
  }));
  const kept = new Map<number, number>();
  const corners: Vec3[] = [];
  const faces = [...next.values()].map((m) => {
    const loop: number[] = [];
    const first = m.keys().next().value!;
    let v = first;
    do {
      if (!kept.has(v)) kept.set(v, corners.push(all[v]!) - 1);
      loop.push(kept.get(v)!);
      v = m.get(v)!;
    } while (v !== first && loop.length <= m.size);
    return loop;
  });
  return makeHull(corners, faces);
}
