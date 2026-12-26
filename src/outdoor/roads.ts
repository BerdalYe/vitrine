import { clamp } from '../math/vec';
import { HALF_WIDTH, Road } from './road';

type Point = [number, number];

/** A road on the drawing board. An end that names another road meets it at right angles, at the place nearest to `at`. */
export interface RoadPlan {
  name: string;
  points: Point[];
  /** A ring instead of a piece with two ends. */
  closed?: boolean;
  from?: { road: string; at: Point };
  to?: { road: string; at: Point };
  /** Height of its banks as a share of the usual height: lower where people live. */
  banks?: number;
  /** Poles along both edges, so that the plough finds it. Otherwise only where nobody lives. */
  poles?: boolean;
  /** No sign where it ends on another: everyone knows. */
  quiet?: boolean;
  /** The steepest it climbs, metres per metre. */
  steep?: number;
  /** Over how many metres to each side its ups and downs are evened out, once after the other: the less, the more it follows the ground. */
  soft?: number[];
  /** How strong its small crests are; 1 is usual. */
  crests?: number;
  /** Long waves on top of that, metres: high enough to hide the road behind them. */
  rolls?: number;
  /** Where cars leave the ground: the lip, and how high it stands above the road before and after it. */
  jumps?: { at: Point; high: number }[];
}
/** A cleared place, round. Its ground is level, and that `level` metres farther than it is cleared. */
export interface Yard { x: number; z: number; r: number; level?: number }

/** Where a road meets another one, or a yard. Around it the snow is shaped by both. */
export interface Meeting {
  x: number;
  z: number;
  /** Up to here from its middle the ground is drawn as a piece of its own, metres. */
  reach: number;
  a: Road;
  sa: number;
  b: Road | Yard;
  /** Along `b`; 0 for a yard. */
  sb: number;
  /** From which sample to which each road is drawn as part of the meeting. Whole pieces of road; beyond an end as far as one likes. */
  cutA: [number, number];
  cutB: [number, number];
}

/** A place as a wheel or the plough sees it. */
export interface Lane {
  road: Road;
  /** Along the nearest road, and to the right of its middle. */
  s: number;
  d: number;
  /** Distance from the middle of what is ploughed. The same as |d|, except where roads meet: there corners are rounded. */
  u: number;
  bank: number;
}

/** How far roads round off the corner between them, metres. The junction shader has the same number. */
export const ROUND = 11;
/** Squares that know which pieces of road run through them. */
const TILE = 16;
/** Nobody asks for roads further away than this. */
const REACH = 45;

/** The same way with a point every few metres, and no bend tighter than the hairpins of a mountain road. */
function rounded(points: Point[], closed: boolean): Point[] {
  const rough = new Road(points, closed);
  const n = Math.round(rough.length / 6);
  let p = Array.from({ length: closed ? n : n + 1 }, (_, i): Point => {
    const q = rough.at((i / n) * rough.length);
    return [q.x, q.z];
  });
  const tight = 1 / 17;
  // Ends keep the direction in which they leave another road.
  const fixed = closed ? 0 : 2;
  for (let pass = 0; pass < 600; pass++) {
    let worst = 0;
    p = p.map((q, i): Point => {
      if (i < fixed || i >= p.length - fixed) return q;
      const [a, b] = [p[(i + p.length - 1) % p.length]!, p[(i + 1) % p.length]!];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
      const [mx, mz] = [(a[0] + b[0]) / 2 - q[0], (a[1] + b[1]) / 2 - q[1]];
      const k = (2 * Math.hypot(mx, mz)) / (l * l);
      worst = Math.max(worst, k);
      const ease = k > tight ? 0.5 : pass < 3 ? 0.2 : 0.004;
      return [q[0] + mx * ease, q[1] + mz * ease];
    });
    if (worst < tight) break;
  }
  return p;
}

/** The nearer of two distances, eased where both are alike. `apart` is 0 where both grow the same way: nothing to round there. */
export function eased(a: number, b: number, apart: number): number {
  const k = ROUND * clamp(apart);
  if (k < 1e-3) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(Math.min(a, b) - (h * h * k) / 4, 0);
}

/** Distance from the middle of a road that may end here, and the way it grows. */
function off(road: Road, s: number, d: number, out: Point, k: number): number {
  const over = road.closed ? 0 : s < 0 ? s : s > road.length ? s - road.length : 0;
  const u = over ? Math.hypot(d, over) : Math.abs(d);
  const tx = road.tx[k]!;
  const tz = road.tz[k]!;
  const side = u > 1e-6 ? d / u : 1;
  const on = u > 1e-6 ? over / u : 0;
  out[0] = -tz * side + tx * on;
  out[1] = tx * side + tz * on;
  return u;
}

/** All roads of a land, how they meet, and what lies where between them. */
export class Roads {
  readonly list: Road[] = [];
  readonly meetings: Meeting[] = [];
  private readonly tiles = new Map<number, Int32Array>();
  private readonly metAt = new Map<number, Meeting[]>();
  private readonly plans = new Map<Road, RoadPlan>();

  constructor(plans: RoadPlan[], readonly yards: Yard[] = []) {
    for (const p of plans) {
      const points = [...p.points];
      const end = (e: { road: string; at: Point }, next: Point): Point[] => {
        const road = this.named(e.road);
        const { s } = road.locate(...e.at);
        const q = road.at(s);
        const side = (next[0] - q.x) * -q.tz + (next[1] - q.z) * q.tx > 0 ? 1 : -1;
        return [0, 13, 26].map((o): Point => [q.x - q.tz * side * o, q.z + q.tx * side * o]);
      };
      if (p.from) points.unshift(...end(p.from, points[0]!));
      if (p.to) points.push(...end(p.to, points.at(-1)!).reverse());
      const road = new Road(rounded(points, !!p.closed), !!p.closed, p.name);
      this.list.push(road);
      this.plans.set(road, p);
    }
    this.sort();
    this.meet();
  }

  named(name: string): Road {
    const r = this.list.find((o) => o.name === name);
    if (!r) throw new Error(`No road is called ${name}`);
    return r;
  }
  bankShare(road: Road): number {
    return this.plans.get(road)?.banks ?? 1;
  }
  planOf(road: Road): RoadPlan {
    return this.plans.get(road)!;
  }

  private static tile(x: number, z: number): number {
    return (Math.floor(x / TILE) + 4096) * 8192 + Math.floor(z / TILE) + 4096;
  }

  /** For every square near a road: the sample of each passing piece that is closest to its middle, as pairs of numbers. */
  private sort(): void {
    const found = new Map<number, [number, number, number][]>();
    const R = Math.ceil(REACH / TILE);
    this.list.forEach((road, r) => {
      for (let k = 0; k < road.count; k += 3) {
        const [ci, cj] = [Math.floor(road.x[k]! / TILE), Math.floor(road.z[k]! / TILE)];
        for (let i = ci - R; i <= ci + R; i++)
          for (let j = cj - R; j <= cj + R; j++) {
            const [x, z] = [(i + 0.5) * TILE, (j + 0.5) * TILE];
            const q = Math.hypot(road.x[k]! - x, road.z[k]! - z);
            if (q > REACH) continue;
            const t = Roads.tile(x, z);
            const list = found.get(t) ?? found.set(t, []).get(t)!;
            // Another turn of the same road is a piece of its own.
            const same = list.find((o) => o[0] === r && Math.min(Math.abs(o[1] - k), road.closed ? road.count - Math.abs(o[1] - k) : Infinity) < 60);
            if (!same) list.push([r, k, q]);
            else if (q < same[2]) [same[1], same[2]] = [k, q];
          }
      }
    });
    for (const [t, list] of found) this.tiles.set(t, Int32Array.from(list.sort((a, b) => a[2] - b[2]).flatMap(([r, k]) => [r, k])));
  }

  /** The nearest road within some 40 metres. */
  nearest(x: number, z: number): { road: Road; s: number; d: number; index: number } | null {
    const list = this.tiles.get(Roads.tile(x, z));
    if (!list) return null;
    let best: { road: Road; s: number; d: number; index: number } | null = null;
    let least = Infinity;
    for (let i = 0; i < list.length; i += 2) {
      const road = this.list[list[i]!]!;
      const here = road.locate(x, z, list[i + 1]!, 16);
      const u = off(road, here.s, here.d, G, here.index);
      if (u < least) {
        least = u;
        best = { road, ...here };
      }
    }
    return best;
  }

  /** Every road that passes within `reach` metres (at most 40): its nearest place. */
  around(x: number, z: number, reach: number): { road: Road; s: number; d: number }[] {
    const list = this.tiles.get(Roads.tile(x, z)) ?? [];
    const out: { road: Road; s: number; d: number }[] = [];
    for (let i = 0; i < list.length; i += 2) {
      const road = this.list[list[i]!]!;
      const here = road.locate(x, z, list[i + 1]!, 16);
      if (Math.abs(here.d) < reach && !out.some((o) => o.road === road)) out.push({ road, ...here });
    }
    return out;
  }

  /** What the plough has made of this place, or null far from any road. */
  lane(x: number, z: number): Lane | null {
    const near = this.nearest(x, z);
    const met = this.metAt.get(Roads.tile(x, z));
    if (!near) return null;
    const { road, s, d, index } = near;
    let u = off(road, s, d, G, index);
    const bank = road.sample(d < 0 ? road.bankLeft : road.bankRight, s);
    if (met) for (const m of met) {
      if (Math.hypot(x - m.x, z - m.z) > m.reach) continue;
      u = Math.min(u, this.shaped(m, x, z));
    }
    return { road, s, d, u, bank };
  }

  /** The place beside one of the roads of a meeting, with the direction of the road there. */
  beside(m: Meeting, road: Road, x: number, z: number): { s: number; d: number; tx: number; tz: number; index: number } {
    const here = road.locate(x, z, road.index(Math.round((road === m.a ? m.sa : m.sb) / road.step)), 45);
    const { tx, tz } = road.at(here.s);
    return { ...here, tx, tz };
  }

  /** Distance from the middle of what is ploughed around a meeting. */
  shaped(m: Meeting, x: number, z: number): number {
    const a = m.a.locate(x, z, m.a.index(Math.round(m.sa / m.a.step)), 45);
    const ua = off(m.a, a.s, a.d, G, a.index);
    let ub: number;
    if (m.b instanceof Road) {
      const b = m.b.locate(x, z, m.b.index(Math.round(m.sb / m.b.step)), 45);
      ub = off(m.b, b.s, b.d, H, b.index);
    } else {
      const q = Math.hypot(x - m.b.x, z - m.b.z);
      ub = Math.max(q - m.b.r + HALF_WIDTH, 0);
      [H[0], H[1]] = q > 1e-6 ? [(x - m.b.x) / q, (z - m.b.z) / q] : [1, 0];
    }
    return eased(ua, ub, 1 - (G[0] * H[0] + G[1] * H[1]));
  }

  /** Finds every place where two roads cross or join, and every yard beside a road. */
  private meet(): void {
    const { list } = this;
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i]!, list[j]!];
        let last = -1e9;
        for (let k = 0; k < b.count; k++) {
          const tile = this.tiles.get(Roads.tile(b.x[k]!, b.z[k]!));
          if (!tile) continue;
          let near = -1;
          for (let t = 0; t < tile.length; t += 2) if (tile[t] === i) near = tile[t + 1]!;
          if (near < 0) continue;
          const here = a.locate(b.x[k]!, b.z[k]!, near, 30);
          if (Math.abs(here.d) > 0.75 * b.step || k - last < 40) continue;
          last = k;
          const p = a.at(here.s);
          this.meetings.push({ x: p.x, z: p.z, reach: 30, a, sa: here.s, b, sb: k * b.step, cutA: cut(a, here.s, 18), cutB: cut(b, k * b.step, 18) });
        }
      }
    for (const y of this.yards) {
      const near = this.nearest(y.x, y.z);
      if (near) this.meetings.push({ x: y.x, z: y.z, reach: y.r + 20, a: near.road, sa: near.s, b: y, sb: 0, cutA: cut(near.road, near.s, y.r + 14), cutB: [0, 0] });
    }
    for (const m of this.meetings) {
      const R = Math.ceil(m.reach / TILE) + 1;
      for (let i = -R; i <= R; i++)
        for (let j = -R; j <= R; j++) {
          const t = Roads.tile(m.x + i * TILE, m.z + j * TILE);
          (this.metAt.get(t) ?? this.metAt.set(t, []).get(t)!).push(m);
        }
    }
  }
}
/** The samples around `s` that a meeting covers, as whole pieces of eight. */
function cut(road: Road, s: number, reach: number): [number, number] {
  const [k, r] = [s / road.step, reach / road.step];
  const [from, to] = [Math.floor((k - r) / 8) * 8, Math.ceil((k + r) / 8) * 8];
  return road.closed ? [from, to] : [from <= 0 ? -1e6 : from, to >= road.count - 1 ? 1e6 : to];
}
const G: Point = [0, 0];
const H: Point = [0, 0];
