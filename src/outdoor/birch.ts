import { rng } from '../math/rng';
import { v3, type Vec3 } from '../math/vec';
import type { Land } from './land';
import { noise2 } from './noise';
import type { Run } from './forest';
import { casts, treeBall, type Axes, type SunBox } from './view';

/** Bare birches and willow scrub: every twig is a piece of its own, thinner towards the tips. */

/** Eight numbers a piece: from, its thickness there, to, its thickness there. Metres, for a plant of size 1. */
export const PIECE_FLOATS = 8;
/** x, y, z, size, turn, kind, tint, random. */
export const BIRCH_FLOATS = 8;
/** Kinds 0 to 2 are trees, 3 and 4 scrub. */
export const BIRCH_KINDS = 5;
export const BIRCH_HEIGHTS = [9.4, 8.2, 10.6, 2.5, 1.7];

export interface BirchMesh {
  pieces: Float32Array<ArrayBuffer>;
  /** First piece and number of pieces of each kind. */
  ranges: [number, number][];
}

export function growBirches(seed = 21): BirchMesh {
  const out: number[] = [];
  const ranges: [number, number][] = [];
  for (let kind = 0; kind < BIRCH_KINDS; kind++) {
    const first = out.length / PIECE_FLOATS;
    const rnd = rng(seed + kind);
    const near = () => rnd() + rnd() - 1;
    const parts: number[][] = [];
    const add = (a: Vec3, ra: number, b: Vec3, rb: number) => parts.push([...a, ra, ...b, rb]);
    /** One shoot, bending on its way, with side shoots of its own. */
    const shoot = (from: Vec3, way: Vec3, long: number, r0: number, order: number, last: number) => {
      const steps = order === 0 ? 11 : order === 1 ? 5 : order === 2 ? 4 : 2;
      let p = from;
      let d = v3.norm(way);
      const at: { p: Vec3; d: Vec3; r: number; t: number }[] = [];
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps;
        const t1 = (i + 1) / steps;
        const thick = (t: number) => Math.max(r0 * (1 - 0.93 * t ** (order === 0 ? 0.85 : 1)), order === 0 ? 0.004 : 0.0023);
        // Trunks seek the light, boughs rise and then hang over, twigs hang.
        const pull = order === 0 ? 0.10 : order === 1 ? 0.22 - 0.5 * t0 : order === 2 ? -0.24 : -0.38;
        const w = order === 0 ? 0.075 : 0.2;
        d = v3.norm([d[0] + near() * w, d[1] + near() * w * 0.6 + pull, d[2] + near() * w]);
        const q = v3.mad(p, d, long / steps);
        add(p, thick(t0), q, thick(t1));
        at.push({ p: q, d, r: thick(t1), t: t1 });
        p = q;
      }
      if (order >= last) return;
      const many = order === 0 ? 27 : order === 1 ? 10 : 7;
      const start = order === 0 ? 0.24 : 0.16;
      let round = rnd() * 6.28;
      for (let i = 0; i < many; i++) {
        const t = start + (1 - start) * ((i + rnd() * 0.8) / many) * 0.985;
        const k = Math.min(steps - 1, Math.floor(t * steps));
        const a = k === 0 ? from : at[k - 1]!.p;
        const n = at[k]!;
        const f = t * steps - k;
        const base: Vec3 = [a[0] + (n.p[0] - a[0]) * f, a[1] + (n.p[1] - a[1]) * f, a[2] + (n.p[2] - a[2]) * f];
        round += 2.4 + near() * 0.5;
        const u = v3.norm(v3.cross(n.d, Math.abs(n.d[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0]));
        const w = v3.cross(n.d, u);
        const side = v3.add(v3.scale(u, Math.cos(round)), v3.scale(w, Math.sin(round)));
        const open = order === 0 ? 0.85 : 0.95;
        const way = v3.add(v3.scale(n.d, order === 0 ? 0.62 : 0.8), v3.scale(side, open));
        const grow = order === 0 ? long * 0.34 * (1.08 - t) ** 0.7 * (0.75 + rnd() * 0.5) : long * (order === 1 ? 0.58 - 0.22 * t : 0.85 - 0.35 * t) * (0.7 + rnd() * 0.6);
        shoot(base, way, grow, Math.min(n.r * 0.62, r0 * (order === 0 ? 0.30 : 0.42)), order + 1, last);
      }
    };
    const high = BIRCH_HEIGHTS[kind]!;
    if (kind < 3) {
      shoot([0, -0.4, 0], [near() * 0.12, 1, near() * 0.12], high * 1.04, 0.0092 * high, 0, 3);
    } else {
      // Scrub: many stems out of one root.
      for (let i = 0; i < (kind === 3 ? 7 : 9); i++) {
        const a = i * 2.4 + rnd();
        const lean = 0.25 + rnd() * 0.55;
        shoot([Math.cos(a) * 0.09, -0.25, Math.sin(a) * 0.09], [Math.cos(a) * lean, 1, Math.sin(a) * lean], high * (0.6 + rnd() * 0.5), 0.0085, 1, 2 + (i % 2));
      }
    }
    // The thick ones first: drawn from far away, a tree makes do with the first part of its list.
    parts.sort((a, b) => b[3]! - a[3]!);
    for (const p of parts) out.push(...p);
    ranges.push([first, parts.length]);
  }
  return { pieces: new Float32Array(out), ranges };
}

/** Where they stand: in loose groups at the edge of the forest and along the shore. */
export function plantBirches(land: Land): Float32Array<ArrayBuffer> {
  const rnd = rng(land.seed + 40);
  const out: number[] = [];
  for (const road of land.roads.list)
    for (let s = 0; s < road.length; s += 1.15) {
      const side = Math.round(s / 1.15) % 2 ? -1 : 1;
      const [r1, r2, r3, r4, r5, r6, r7] = [rnd(), rnd(), rnd(), rnd(), rnd(), rnd(), rnd()];
      const scrub = r1 < 0.5;
      const d = side * (scrub ? 6.2 + r2 ** 1.8 * 12 : 8.7 + r2 ** 1.7 * 20);
      const p = road.at(s + r3 * 3);
      const x = p.x - p.tz * d;
      const z = p.z + p.tx * d;
      const shore = land.shore(x, z);
      const group = noise2(x / 34, z / 34, land.seed + 130) + 0.35 * noise2(x / 9, z / 9, land.seed + 131);
      const wet = Math.max(0, 1 - Math.abs(shore - 7) / 9);
      if (shore < 2.5 || r4 > 0.16 + group * 1.9 + wet * 0.5) continue;
      // Another turn of the road may pass here.
      if (land.roadDistance(x, z) < (scrub ? 6 : 8.4) || !land.free(x, z, scrub ? 1.2 : 3)) continue;
      const kind = scrub ? 3 + Math.floor(r5 * 2) : Math.floor(r5 * 3);
      out.push(x, land.ground(x, z) + land.snow(x, z) - 0.05, z, 0.72 + r6 * 0.5, r7 * Math.PI * 2, kind, rnd(), rnd());
    }
  return new Float32Array(out);
}

/** Picks the ones a picture needs. */
export class Birches {
  readonly near = new Uint32Array(1024);
  /** Two for each kind: the close ones, which get every twig, and the rest. */
  readonly runs: Run[] = Array.from({ length: BIRCH_KINDS * 2 }, () => ({ first: 0, count: 0 }));

  constructor(private readonly plants: Float32Array) {}

  gather(eye: Vec3, a: Axes | null, tanX: number, reach: number, close = 30, boxes?: readonly SunBox[]): number {
    const lists: number[][] = this.runs.map(() => []);
    const { plants } = this;
    const [ex, ey, ez] = eye;
    for (let o = 0; reach > 0 && o < plants.length; o += BIRCH_FLOATS) {
      const x = plants[o]! - ex, z = plants[o + 2]! - ez;
      // Most of them are far away.
      if (x > reach || x < -reach || z > reach || z < -reach) continue;
      const away = Math.hypot(x, z);
      if (away > reach * (plants[o + 5]! < 3 ? 1 : 0.55)) continue;
      if (a) {
        const y = plants[o + 1]! + 4 - ey;
        const f = x * a.forward[0] + y * a.forward[1] + z * a.forward[2];
        if (f < -7 || Math.abs(x * a.right[0] + y * a.right[1] + z * a.right[2]) > Math.max(f, 0) * tanX + 7) continue;
      }
      if (boxes) {
        const tall = BIRCH_HEIGHTS[plants[o + 5]!]! * plants[o + 3]!;
        if (!boxes.some((b) => casts(b, plants[o]!, plants[o + 1]! + tall / 2, plants[o + 2]!, treeBall(tall)))) continue;
      }
      lists[plants[o + 5]! * 2 + (away < close ? 0 : 1)]!.push(o / BIRCH_FLOATS);
    }
    let n = 0;
    lists.forEach((l, k) => {
      const count = Math.min(l.length, this.near.length - n);
      this.runs[k] = { first: n, count };
      this.near.set(l.slice(0, count), n);
      n += count;
    });
    return n;
  }
}
