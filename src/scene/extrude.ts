import { MeshBuilder, type Geometry } from './geometry';
import type { Vec3 } from '../math/vec';

export type Point = [number, number];
export interface ExtrudeOptions {
  /** Height above y = 0. */
  depth: number;
  holes?: Point[][];
  /** Width of the 45 degree cut along every edge. Cut edges catch light; without them parts look like cardboard. */
  bevel?: number;
  /** Steps that turn the cut into a round, as sanded wood has. 1 leaves it a flat cut. */
  arc?: number;
  /** Neighbouring sides that turn by less than this many radians are shaded as one curve. */
  smooth?: number;
}

const area = (p: Point[]): number => p.reduce((s, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]!; return s + x * v - u * y; }, 0) / 2;
const turn = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** Triangles, as indices into the outline followed by the holes, for a counter-clockwise outline and clockwise holes. */
export function triangulate(outline: Point[], holes: Point[][] = []): number[] {
  const all: Point[] = [outline, ...holes].flat();
  let ring = outline.map((_, i) => i);
  let start = outline.length;
  const starts = holes.map((h) => { const s = start; start += h.length; return { h, s }; });
  // Join each hole to the outline by a cut from its rightmost corner to a corner that can see it.
  const right = (h: Point[]) => h.reduce((m, p, i) => (p[0] > h[m]![0] ? i : m), 0);
  starts.sort((a, b) => b.h[right(b.h)]![0] - a.h[right(a.h)]![0]);
  const crosses = (a: Point, b: Point, c: Point, d: Point) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
  for (const { h, s } of starts) {
    const from = right(h);
    const a = h[from]!;
    const sees = (k: number) => {
      const b = all[ring[k]!]!;
      for (let i = 0; i < ring.length; i++) if (crosses(a, b, all[ring[i]!]!, all[ring[(i + 1) % ring.length]!]!)) return false;
      const p = all[ring[(k + ring.length - 1) % ring.length]!]!;
      const n = all[ring[(k + 1) % ring.length]!]!;
      return turn(p, b, n) >= 0 ? turn(p, b, a) >= 0 && turn(b, n, a) >= 0 : turn(p, b, a) >= 0 || turn(b, n, a) >= 0;
    };
    const near = ring.map((_, k) => k).filter((k) => all[ring[k]!]![0] >= a[0]).sort((p, q) => Math.hypot(all[ring[p]!]![0] - a[0], all[ring[p]!]![1] - a[1]) - Math.hypot(all[ring[q]!]![0] - a[0], all[ring[q]!]![1] - a[1]));
    const k = near.find(sees);
    if (k === undefined) throw new Error('extrude: a hole lies outside its outline');
    const loop = h.map((_, i) => s + ((from + i) % h.length));
    ring = [...ring.slice(0, k + 1), ...loop, s + from, ...ring.slice(k)];
  }
  const out: number[] = [];
  let at = 0;
  let idle = 0;
  while (ring.length > 3 && idle <= ring.length) {
    const n = ring.length;
    const [i, j, k] = [ring[(at + n - 1) % n]!, ring[at % n]!, ring[(at + 1) % n]!];
    const [a, b, c] = [all[i]!, all[j]!, all[k]!];
    const same = (p: Point, q: Point) => p[0] === q[0] && p[1] === q[1];
    const ear = turn(a, b, c) > 0 && !ring.some((r) => {
      const p = all[r]!;
      return !same(p, a) && !same(p, b) && !same(p, c) && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0;
    });
    if (ear || idle === n) {
      if (ear) out.push(i, j, k);
      ring.splice(at % n, 1);
      idle = 0;
      at = (at % n) + 1;     // move on, so that long thin fans do not build up at one corner
    } else {
      idle++;
      at++;
    }
    at %= ring.length;
  }
  if (ring.length === 3) out.push(ring[0]!, ring[1]!, ring[2]!);
  return out;
}

/** A flat shape in x and z given thickness along y: gears, plates, hands, letters. */
export function extrude(outline: Point[], o: ExtrudeOptions): Geometry {
  const m = new MeshBuilder();
  const bevel = Math.min(o.bevel ?? 0, o.depth / 2);
  const arc = o.arc ?? 1;
  const smooth = Math.cos(o.smooth ?? 0.6);
  const loops = [outline, ...(o.holes ?? [])].map((l, i) => (area(l) > 0 === (i === 0) ? l : [...l].reverse()));
  const inset: Point[][] = [];
  for (const l of loops) {
    const n = l.length;
    const side = l.map((p, i): Point => { const q = l[(i + 1) % n]!; const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[1] - p[1]) / d, (p[0] - q[0]) / d]; });
    const corner = l.map((_, i) => {
      const [a, b] = [side[(i + n - 1) % n]!, side[i]!];
      const s: Point = [a[0] + b[0], a[1] + b[1]];
      const d = Math.hypot(...s) || 1;
      const mean: Point = [s[0] / d, s[1] / d];
      let shade = mean;
      if (arc > 1) {
        // A long flat side keeps its own direction right up to where the round begins.
        const long = (j: number) => { const [p, q] = [l[j % n]!, l[(j + 1) % n]!]; return Math.hypot(q[0] - p[0], q[1] - p[1]) ** 3; };
        const [u, v] = [long(i + n - 1), long(i)];
        const t: Point = [a[0] * u + b[0] * v, a[1] * u + b[1] * v];
        const e = Math.hypot(...t) || 1;
        shade = [t[0] / e, t[1] / e];
      }
      return { mean, shade, miter: Math.min(2, 2 / d), soft: a[0] * b[0] + a[1] * b[1] > smooth };
    });
    const pulled = (by: number) => l.map((p, i): Point => [p[0] - corner[i]!.mean[0] * corner[i]!.miter * by, p[1] - corner[i]!.mean[1] * corner[i]!.miter * by]);
    inset.push(pulled(bevel));
    const small = inset[inset.length - 1]!;
    const k = Math.SQRT1_2;
    const bands: { from: Point[]; to: Point[]; y: Point; n: Point; m?: Point }[] = [{ from: l, to: l, y: [bevel, o.depth - bevel], n: [1, 0] }];
    if (bevel > 0 && arc > 1) {
      for (let i = 0; i < arc; i++) {
        const [f, g] = [(i / arc) * (Math.PI / 2), ((i + 1) / arc) * (Math.PI / 2)];
        const [near, far] = [pulled(bevel * (1 - Math.cos(f))), pulled(bevel * (1 - Math.cos(g)))];
        const [lo, hi] = [bevel * (1 - Math.sin(f)), bevel * (1 - Math.sin(g))];
        const [p, q]: Point[] = [[Math.cos(f), Math.sin(f)], [Math.cos(g), Math.sin(g)]];
        bands.push({ from: far, to: near, y: [hi, lo], n: [q![0], -q![1]], m: [p![0], -p![1]] }, { from: near, to: far, y: [o.depth - lo, o.depth - hi], n: p!, m: q! });
      }
    } else if (bevel > 0) bands.push({ from: small, to: l, y: [0, bevel], n: [k, -k] }, { from: l, to: small, y: [o.depth - bevel, o.depth], n: [k, k] });
    for (const b of bands) {
      if (b.y[1] - b.y[0] < 1e-9) continue;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const v = (p: Point, y: number, c: number, k: Point) => {
          const d = corner[c]!.soft ? corner[c]!.shade : side[i]!;
          return m.vertex([p[0], y, p[1]], [d[0] * k[0], k[1], d[1] * k[0]] as Vec3, p[0], p[1]);
        };
        const top = b.m ?? b.n;
        m.quad(v(b.from[i]!, b.y[0], i, b.n), v(b.to[i]!, b.y[1], i, top), v(b.to[j]!, b.y[1], j, top), v(b.from[j]!, b.y[0], j, b.n));
      }
    }
  }
  const tris = triangulate(inset[0]!, inset.slice(1));
  for (const [y, up] of [[0, -1], [o.depth, 1]] as const) {
    const first = m.p.length / 3;
    for (const p of inset.flat()) m.vertex([p[0], y, p[1]], [0, up, 0], p[0], p[1]);
    for (let i = 0; i < tris.length; i += 3) {
      const [a, b, c] = [first + tris[i]!, first + tris[i + 1]!, first + tris[i + 2]!];
      if (up > 0) m.tri(a, c, b);
      else m.tri(a, b, c);
    }
  }
  return m.build();
}

export const circle = (r: number, n = 48, x = 0, z = 0): Point[] => Array.from({ length: n }, (_, i) => [x + r * Math.cos((i / n) * Math.PI * 2), z + r * Math.sin((i / n) * Math.PI * 2)]);

/** The same outline, counter-clockwise, with its corners rounded off. */
export function rounded(outline: Point[], radius: number, steps = 3): Point[] {
  const n = outline.length;
  return outline.flatMap((p, i) => {
    const [a, b] = [outline[(i + n - 1) % n]!, outline[(i + 1) % n]!];
    const [u, v] = [a, b].map((q): Point => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); return [(q[0] - p[0]) / d, (q[1] - p[1]) / d]; }) as [Point, Point];
    const open = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    if (open > 2.7) return [p];     // already nearly straight: part of a curve
    const reach = radius / Math.tan(open / 2);
    const mid: Point = [u[0] + v[0], u[1] + v[1]];
    const l = Math.hypot(...mid);
    const c: Point = [p[0] + (mid[0] / l) * (radius / Math.sin(open / 2)), p[1] + (mid[1] / l) * (radius / Math.sin(open / 2))];
    const start = Math.atan2(p[1] + u[1] * reach - c[1], p[0] + u[0] * reach - c[0]);
    let sweep = Math.atan2(p[1] + v[1] * reach - c[1], p[0] + v[0] * reach - c[0]) - start;
    if (sweep > Math.PI) sweep -= 2 * Math.PI;
    if (sweep < -Math.PI) sweep += 2 * Math.PI;
    return Array.from({ length: steps + 1 }, (_, k): Point => [c[0] + radius * Math.cos(start + (sweep * k) / steps), c[1] + radius * Math.sin(start + (sweep * k) / steps)]);
  });
}
