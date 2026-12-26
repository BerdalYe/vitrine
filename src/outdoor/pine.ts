import { rng } from '../math/rng';
import { v3, type Vec3 } from '../math/vec';
import { BIRCH_FLOATS } from './birch';
import type { Run } from './forest';
import { CELL, CELLS, SIZE, TREE_FLOATS, type Land } from './land';
import { noise2 } from './noise';
import { POST_FLOATS } from './street';
import { casts, treeBall, type Axes, type SunBox } from './view';

/** Tall pines beside the road: a bare trunk with thick bark, dead stubs of branches, and a crown high up. */

export const PINE_KINDS = 3;
/** The simple ones are drawn up to here, metres. */
export const PINES_END = 260;
/** From this share of the distance on, close pines fade into far ones; as in tree.wgsl. */
const MEET = 0.86;
/** Bark repeats after one metre; its picture coordinates are stored as shares of these. */
const WRAP = [4, 32] as const;
/** Written into the picture's right-hand direction: what a corner belongs to. */
const NEEDLES = 0;
const BARK = 127;
const DEAD = 64;

export interface PineMesh {
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  ranges: [number, number][];
}

/**
 * Same corners as `buildBranches` makes: place, picture coordinates, the picture's right and up. Each kind comes twice:
 * first with every twig, then (after all kinds) the same tree with an eighth of the triangles, to be seen from afar.
 */
export function growPines(droop: number[]): PineMesh {
  const words: number[] = [];
  const indices: number[] = [];
  const ranges: [number, number][] = [];
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  const bits = (x: number) => ((f[0] = x), u[0]!);
  const unorm = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 65535);
  const dir = (v: Vec3, w = 0) => v3.norm(v).reduce((s, c, i) => s | ((Math.round(c * 127) & 255) << (i * 8)), w << 24) >>> 0;
  let count = 0;
  let far = false;
  const push = (p: Vec3, uv: [number, number], right: Vec3, up: Vec3, part: number) => {
    words.push(bits(p[0]), bits(p[1]), bits(p[2]), (unorm(uv[0]) | (unorm(uv[1]) << 16)) >>> 0, dir(right, part), dir(up, far ? 127 : 0));
    return count++;
  };

  /** A round, tapering piece of wood through some points. */
  const wood = (points: Vec3[], radii: number[], sides: number, part: number, wraps: number) => {
    if (far && sides < 6) return;
    if (far) sides = 5;
    const first = count;
    let run = 0;
    points.forEach((p, j) => {
      const along = v3.norm(v3.sub(points[Math.min(j + 1, points.length - 1)]!, points[Math.max(j - 1, 0)]!));
      const a = v3.norm(v3.cross(along, Math.abs(along[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]));
      const b = v3.cross(along, a);
      if (j) run += v3.dist(p, points[j - 1]!);
      for (let i = 0; i <= sides; i++) {
        const t = (i / sides) * Math.PI * 2;
        const out = v3.add(v3.scale(a, Math.cos(t)), v3.scale(b, Math.sin(t)));
        push(v3.mad(p, out, radii[j]!), [((i / sides) * wraps) / WRAP[0], run / WRAP[1]], v3.cross(along, out), along, part);
      }
    });
    for (let j = 0; j < points.length - 1; j++)
      for (let i = 0; i < sides; i++) {
        const k = first + j * (sides + 1) + i;
        indices.push(k, k + 1, k + sides + 2, k, k + sides + 2, k + sides + 1);
      }
  };

  /** A tuft of needles: the spruces' pictures of a branch, from above and from the side. */
  const tuft = (at: Vec3, way: Vec3, size: number, tile: number) => {
    const fwd = v3.norm(way);
    const right = v3.norm(v3.cross(fwd, [0, 1, 0]));
    const up = v3.cross(right, fwd);
    const put = (x: number, y: number, z: number): Vec3 => v3.mad(v3.mad(v3.mad(at, right, x * size), fwd, y * size), up, z * size);
    const sag = (s: number) => -droop[tile]! * 0.55 * Math.max(s, 0) ** 1.7;
    const [col, row] = [tile % 4, Math.floor(tile / 4)];
    const wide = 1.24;
    const base = count;
    const rows = [0.02, 0.52, 1.08];
    for (const y of rows)
      for (const x of [-0.43, 0.43])
        push(put(x, y, sag(y) + 0.045), [(col + x / wide + 0.5) / 4, (row + 0.5 - (y - 0.56) / wide) / 4], right, v3.norm(v3.mad(fwd, up, (sag(y + 0.05) - sag(y)) / 0.05)), NEEDLES);
    for (let i = 0; i < 2; i++) {
      const a = base + i * 2;
      indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    const s = count;
    for (const [y, z] of [[-0.02, -0.41], [1.12, -0.41], [1.12, 0.21], [-0.02, 0.21]] as const)
      push(put(0, y, z), [(col + (y - 0.56) / wide + 0.5) / 4, (4 + row + 0.5 - (z + 0.1) / (wide / 2)) / 8], fwd, up, NEEDLES);
    indices.push(s, s + 1, s + 2, s, s + 2, s + 3);
  };

  for (let k = 0; k < PINE_KINDS * 2; k++) {
    const kind = k % PINE_KINDS;
    far = k >= PINE_KINDS;
    const rnd = rng(700 + kind * 13);
    const start = indices.length;
    const H = [19.5, 17, 21][kind]!;
    const thick = [0.21, 0.17, 0.245][kind]!;
    const crown = H * [0.56, 0.5, 0.62][kind]!;
    const [lean, sway] = [rnd() * 6.28, 0.25 + rnd() * 0.35];
    /** Middle of the trunk at a height, and how thick it is there. */
    const mid = (h: number): Vec3 => {
      const t = h / H;
      const b = sway * (Math.sin(t * 4.2 + kind) * 0.5 + t * t * 1.4);
      return [Math.cos(lean) * b + Math.sin(t * 9) * 0.06 * t, h, Math.sin(lean) * b];
    };
    const radius = (h: number) => thick * (1 - 0.92 * (Math.max(h, 0) / H) ** 1.25) + 0.07 * Math.exp(-Math.max(h, 0) * 3.2);
    const heights = (far ? [-0.5, 0.45, 5, 10, 14] : [-0.5, 0, 0.18, 0.45, 1, 2, 3.2, 4.6, 6.2, 8, 10, 12, 14, 16, 18, 20]).filter((h) => h < H - 0.6).concat(H - 0.2);
    wood(heights.map(mid), heights.map(radius), 14, BARK, Math.max(1, Math.round(2 * Math.PI * thick)));

    // Dead branches never fall off for good: grey, brittle, most of them broken short.
    const stubs = 20 + Math.floor(rnd() * 8);
    for (let i = 0; i < stubs; i++) {
      const h = 1.9 + (crown - 1.6) * ((i + rnd()) / stubs) ** 0.85;
      const a = rnd() * 6.28;
      const long = 0.18 + 1.75 * rnd() ** 1.9 * (0.5 + 0.5 * (h / crown));
      const out: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      const p0 = v3.mad(mid(h), out, radius(h) * 0.7);
      const drop = 0.10 + rnd() * 0.45;
      const at = (t: number): Vec3 => [p0[0] + out[0] * long * t, h - long * drop * t + long * 0.28 * t * t * t, p0[2] + out[2] * long * t];
      const r = 0.011 + 0.011 * rnd() + long * 0.004;
      wood([at(0), at(0.4), at(0.75), at(1)], [r * 1.3, r, r * 0.7, r * 0.3], 4, DEAD, 1);
      for (let k = Math.floor(rnd() * 2 + long * 1.6); k > 0; k--) {
        const t = 0.35 + rnd() * 0.6;
        const b = a + (rnd() < 0.5 ? 1 : -1) * (0.5 + rnd() * 0.7);
        const l = long * (0.2 + rnd() * 0.35) * (1.25 - t);
        const q = at(t);
        const e: Vec3 = [q[0] + Math.cos(b) * l, q[1] - l * (rnd() * 0.5 - 0.1), q[2] + Math.sin(b) * l];
        wood([q, e], [r * 0.5, r * 0.18], 3, DEAD, 1);
      }
    }

    // The crown: a few strong limbs that bend upwards, needles only on their outer halves.
    const limbs = 24 + Math.floor(rnd() * 5);
    for (let i = 0; i < limbs; i++) {
      const t = (i + rnd() * 0.8) / limbs;
      const h = crown + (H - 0.5 - crown) * t;
      const a = i * 2.4 + rnd() * 0.9;
      const long = (0.7 + 2.5 * Math.sin(Math.PI * Math.min(1, 0.22 + t * 0.78)) ** 0.8) * (0.75 + rnd() * 0.5);
      const rise = -0.12 + 0.75 * t + rnd() * 0.2;
      const out: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      const p0 = mid(h);
      const at = (s: number): Vec3 => [p0[0] + out[0] * long * s, p0[1] + long * (rise * s * 0.6 + 0.22 * s * s - 0.10 * Math.sin(s * 3)), p0[2] + out[2] * long * s];
      const r = Math.min(0.016 + long * 0.011, radius(h) * 0.75);
      wood([at(0), at(0.35), at(0.7), at(1)], [r, r * 0.8, r * 0.5, r * 0.2], 5, BARK, 1);
      const tufts = 2 + Math.round(long * 1.15);
      for (let k = 0; k < tufts; k++) {
        const s = 0.34 + 0.66 * ((k + rnd() * 0.6) / tufts);
        const b = a + (rnd() - 0.5) * 2.1 * (1.2 - s);
        const tile = Math.floor(rnd() * 8);
        const way: Vec3 = [Math.cos(b), 0.05 + 0.45 * rnd() * (0.4 + t), Math.sin(b)];
        const size = (0.72 + 0.55 * rnd()) * (0.8 + 0.12 * long);
        if (!far) tuft(at(s), way, size, tile);
        else if (k % 2 === 0) tuft(at(s), way, size * 1.42, tile);
      }
    }
    for (let k = 0; k < 4; k++) tuft(mid(H - 0.7 - k * 0.1), [Math.cos(k * 1.6), 0.9, Math.sin(k * 1.6)], 0.85, k + 2);
    ranges.push([start, indices.length - start]);
  }
  return { vertices: new Uint32Array(words), indices: new Uint32Array(indices), ranges };
}

/** Asks whether anything of a list (x, height, z, ...) stands within some metres of a place. */
function sorted(list: Float32Array, floats: number): (x: number, z: number, reach: number) => boolean {
  const squares = new Map<number, number[]>();
  const key = (i: number, j: number) => (i + 4096) * 8192 + j + 4096;
  for (let t = 0; t < list.length; t += floats) {
    const k = key(Math.floor(list[t]! / 8), Math.floor(list[t + 2]! / 8));
    (squares.get(k) ?? squares.set(k, []).get(k)!).push(t);
  }
  return (x, z, reach) => {
    for (let i = Math.floor((x - reach) / 8); i <= Math.floor((x + reach) / 8); i++)
      for (let j = Math.floor((z - reach) / 8); j <= Math.floor((z + reach) / 8); j++)
        for (const t of squares.get(key(i, j)) ?? []) if (Math.hypot(list[t]! - x, list[t + 2]! - z) < reach) return true;
    return false;
  };
}

/** Groups of pines along the roads, where neither spruce nor birch nor lamp post is in the way. Numbers as for the spruces. */
export function plantPines(land: Land): Float32Array<ArrayBuffer> {
  const rnd = rng(land.seed + 70);
  const out: number[] = [];
  const cell = (a: number) => Math.min(CELLS - 1, Math.max(0, Math.floor((a + SIZE / 2) / CELL)));
  const taken = (x: number, z: number): boolean => {
    for (let i = Math.max(0, out.length - 60 * TREE_FLOATS); i < out.length; i += TREE_FLOATS) if (Math.hypot(out[i]! - x, out[i + 2]! - z) < 2.3) return true;
    for (let j = cell(z - 2); j <= cell(z + 2); j++)
      for (let i = cell(x - 2); i <= cell(x + 2); i++)
        for (let t = land.treeCells[j * CELLS + i]! * TREE_FLOATS; t < land.treeCells[j * CELLS + i + 1]! * TREE_FLOATS; t += TREE_FLOATS)
          if (Math.hypot(land.trees[t]! - x, land.trees[t + 2]! - z) < 1.7) return true;
    return birches(x, z, 1.2) || posts(x, z, 1.6);
  };
  const birches = sorted(land.birches, BIRCH_FLOATS);
  const posts = sorted(land.posts, POST_FLOATS);
  for (const road of land.roads.list)
    for (let s = 0; s < road.length; s += 0.85) {
      const side = Math.round(s / 0.85) % 2 ? -1 : 1;
      const [r1, r2, r3, r4, r5] = [rnd(), rnd(), rnd(), rnd(), rnd()];
      const d = side * (7 + r1 ** 1.5 * 21);
      const p = road.at(s + r2 * 2);
      const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
      const stand = noise2(x / 60, z / 60, land.seed + 170) + 0.3 * noise2(x / 14, z / 14, land.seed + 171);
      if (r3 > 0.12 + stand * 2.6 || land.shore(x, z) < 7 || land.roadDistance(x, z) < 6.7 || !land.free(x, z, 3.5) || taken(x, z)) continue;
      out.push(x, land.ground(x, z) + land.snow(x, z) - 0.12, z, 0.82 + r4 * 0.36, r5 * Math.PI * 2, Math.floor(rnd() * PINE_KINDS), rnd(), rnd());
    }
  return new Float32Array(out);
}

/** Picks the pines a picture needs. */
export class Pines {
  readonly near = new Uint32Array(1024);
  /** For each kind the close ones, then for each kind the far ones; where they meet, both. */
  readonly runs: Run[] = Array.from({ length: PINE_KINDS * 2 }, () => ({ first: 0, count: 0 }));

  constructor(private readonly plants: Float32Array) {}

  gather(eye: Vec3, a: Axes | null, tanX: number, close: number, reach = close, boxes?: readonly SunBox[]): number {
    const lists: number[][] = this.runs.map(() => []);
    const { plants } = this;
    const [ex, , ez] = eye;
    for (let o = 0; reach > 0 && o < plants.length; o += TREE_FLOATS) {
      const x = plants[o]! - ex, z = plants[o + 2]! - ez;
      // Most of them are far away.
      if (x > reach || x < -reach || z > reach || z < -reach) continue;
      const away = Math.hypot(x, z);
      if (away > reach) continue;
      if (a) {
        const f = x * a.forward[0] + z * a.forward[2];
        if (f < -9 || Math.abs(x * a.right[0] + z * a.right[2]) > Math.max(f, 0) * tanX + 9) continue;
      }
      if (boxes) {
        const tall = 19 * plants[o + 3]!;
        if (!boxes.some((b) => casts(b, plants[o]!, plants[o + 1]! + tall / 2, plants[o + 2]!, treeBall(tall)))) continue;
      }
      if (away < close) lists[plants[o + 5]!]!.push(o / TREE_FLOATS);
      if (away > close * MEET && reach > close) lists[plants[o + 5]! + PINE_KINDS]!.push(o / TREE_FLOATS);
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
