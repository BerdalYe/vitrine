import { clamp, lerp, smooth } from '../math/vec';
import { fbm, noise2 } from './noise';

/** Places that are really there. What maps and surveys know of them is packed small; here it becomes land again. */

/** Heights on a square of `side` samples, `apart` metres from each other, its middle at 0, 0. */
export interface Patch {
  side: number;
  apart: number;
  /** Metres that one step is worth. */
  unit: number;
  /** The first height, in steps. */
  first: number;
  /** A signed byte each, in base 64: how many steps from the sample to its left, or from the row before where there is none. */
  steps: string;
}
export interface Real {
  near: Patch;
  /** The country around, for the skyline. */
  far: Patch;
  /** Shorelines, clearings and islands as rings: x, z, x, z ... Water lies at height 0. */
  water: number[][];
  islands: number[][];
  open: number[][];
}

/** Metres to the shore where there is no water. */
const NONE = 4000;
/** How closely distances to a shoreline are worked out, metres. In between they are drawn straight. */
const EVERY = 10;
const ACROSS = 333;

export function unpack(p: Patch): Float32Array {
  const bytes = Uint8Array.from(atob(p.steps), (c) => c.charCodeAt(0));
  const steps = new Int8Array(bytes.buffer);
  const out = new Float32Array(p.side * p.side);
  let [row, now] = [p.first, 0];
  for (let j = 0; j < p.side; j++) {
    row += steps[j * p.side]!;
    now = row;
    for (let i = 0; i < p.side; i++) {
      if (i) now += steps[j * p.side + i]!;
      out[j * p.side + i] = now * p.unit;
    }
  }
  return out;
}

/** Heights between the samples, as a smooth sheet. */
function sheet(p: Patch): (x: number, z: number) => number {
  const h = unpack(p);
  const n = p.side;
  const read = (i: number, j: number) => h[clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1)]!;
  const curve = (a: number, b: number, c: number, d: number, f: number) => b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  return (x, z) => {
    const [u, v] = [clamp(x / p.apart + (n - 1) / 2, 0, n - 1), clamp(z / p.apart + (n - 1) / 2, 0, n - 1)];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const row = (k: number) => curve(read(i - 1, k), read(i, k), read(i + 1, k), read(i + 2, k), u - i);
    return curve(row(j - 1), row(j), row(j + 1), row(j + 2), v - j);
  };
}

/** Distance to the nearest of some rings, below 0 within one. */
function rings(list: number[][]): ((x: number, z: number) => number) | null {
  if (!list.length) return null;
  const field = new Float32Array(ACROSS * ACROSS);
  const boxes = list.map((r) => {
    const [xs, zs] = [r.filter((_, i) => !(i % 2)), r.filter((_, i) => i % 2)];
    return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)] as const;
  });
  for (let j = 0; j < ACROSS; j++)
    for (let i = 0; i < ACROSS; i++) {
      const [x, z] = [(i - (ACROSS - 1) / 2) * EVERY, (j - (ACROSS - 1) / 2) * EVERY];
      let best = NONE;
      list.forEach((r, k) => {
        const [l, right, t, b] = boxes[k]!;
        if (Math.hypot(Math.max(l - x, 0, x - right), Math.max(t - z, 0, z - b)) >= Math.max(best, 0) && best > 0) return;
        let [near, inside] = [Infinity, false];
        for (let a = r.length - 2, c = 0; c < r.length; a = c, c += 2) {
          const [ax, az, bx, bz] = [r[a]!, r[a + 1]!, r[c]!, r[c + 1]!];
          if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
          const [dx, dz] = [bx - ax, bz - az];
          const f = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1));
          near = Math.min(near, (x - ax - dx * f) ** 2 + (z - az - dz * f) ** 2);
        }
        near = Math.sqrt(near);
        best = Math.min(best, inside ? -near : near);
      });
      field[j * ACROSS + i] = best;
    }
  return (x, z) => {
    const [u, v] = [clamp(x / EVERY + (ACROSS - 1) / 2, 0, ACROSS - 1.001), clamp(z / EVERY + (ACROSS - 1) / 2, 0, ACROSS - 1.001)];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const at = j * ACROSS + i;
    return lerp(lerp(field[at]!, field[at + 1]!, u - i), lerp(field[at + ACROSS]!, field[at + ACROSS + 1]!, u - i), v - j);
  };
}

export class Place {
  /** Height of the ground, metres above the lake or whatever counts as 0 here. */
  readonly ground: (x: number, z: number) => number;
  readonly dry: boolean;
  private readonly wide: (x: number, z: number) => number;
  private readonly rough: number;
  private readonly water: ((x: number, z: number) => number) | null;
  private readonly isles: ((x: number, z: number) => number) | null;
  private readonly open: ((x: number, z: number) => number) | null;

  constructor(real: Real, private readonly seed: number) {
    this.ground = sheet(real.near);
    this.wide = sheet(real.far);
    this.water = rings(real.water);
    this.isles = rings(real.islands);
    this.open = rings(real.open);
    this.dry = !this.water;
    const h = unpack(real.far);
    // How much goes on between samples that lie so far apart: more in the mountains.
    this.rough = clamp((h.reduce((a, b) => Math.max(a, b)) - h.reduce((a, b) => Math.min(a, b))) / 1600) * 90;
  }
  /** Distance to the shore: below 0 on a lake. */
  shore(x: number, z: number): number {
    if (!this.water) return NONE;
    const fray = 2.6 * noise2(x / 34, z / 34, this.seed + 21);
    const out = this.water(x, z) + fray;
    return this.isles ? Math.max(out, -this.isles(x, z) + fray) : out;
  }
  /** Distance to the nearest clearing: below 0 where no trees stand. */
  wood(x: number, z: number): number {
    return this.open ? this.open(x, z) : NONE;
  }
  /** Heights of the country around. */
  skyline(x: number, z: number): number {
    const inner = smooth(2600, 1700, Math.max(Math.abs(x), Math.abs(z)));
    return this.wide(x, z) + (8 + this.rough * (1 - 0.6 * inner)) * fbm(x / 520, z / 520, this.seed + 230, 4);
  }
}
