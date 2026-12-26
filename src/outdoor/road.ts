import { clamp } from '../math/vec';

/** Half the width of the ploughed lane, metres. */
export const HALF_WIDTH = 3.1;
/** Depth of untouched snow, metres. */
export const DEEP_SNOW = 0.3;

/** Depth of the snow that the wind leaves on the ice of a lake, metres. */
export const LAKE_SNOW = 0.05;

export interface RoadPoint {
  x: number;
  z: number;
  /** Unit direction of travel. */
  tx: number;
  tz: number;
}

/** A road, stored as one sample per metre (as near as the length allows): a ring, or a piece with two ends. */
export class Road {
  readonly count: number;
  readonly length: number;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly tx: Float32Array;
  readonly tz: Float32Array;
  /** 1 / radius, positive when bending right. */
  readonly bend: Float32Array;
  /** Height of the road bed; filled in by the land. */
  readonly y: Float32Array;
  /** Height of the ploughed bank as a share of its usual height; 0 where the road is open to the side. */
  readonly bankLeft: Float32Array;
  readonly bankRight: Float32Array;

  constructor(points: [number, number][], readonly closed = true, readonly name = '') {
    const n = points.length;
    const spans = closed ? n : n - 1;
    // Before the first point of an open road and after its last one it goes straight on.
    const point = (i: number): [number, number] => {
      if (closed) return points[((i % n) + n) % n]!;
      if (i >= 0 && i < n) return points[i]!;
      const [end, next] = i < 0 ? [points[0]!, points[1]!] : [points[n - 1]!, points[n - 2]!];
      return [2 * end[0] - next[0], 2 * end[1] - next[1]];
    };
    const at = (t: number): [number, number] => {
      const i = Math.min(Math.floor(t), closed ? Infinity : spans - 1);
      const f = t - i;
      const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => point(i + k)) as [number, number][];
      const c = (a: number, b: number, d: number, e: number) =>
        b + 0.5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a)));
      return [c(p0![0], p1![0], p2![0], p3![0]), c(p0![1], p1![1], p2![1], p3![1])];
    };
    const fine = spans * 64;
    const along = new Float64Array(fine + 1);
    let last = at(0);
    for (let i = 1; i <= fine; i++) {
      const p = at((i / fine) * spans);
      along[i] = along[i - 1]! + Math.hypot(p[0] - last[0], p[1] - last[1]);
      last = p;
    }
    this.length = along[fine]!;
    this.count = Math.round(this.length) + (closed ? 0 : 1);
    const m = this.count;
    [this.x, this.z, this.tx, this.tz, this.bend, this.y] = Array.from({ length: 6 }, () => new Float32Array(m)) as
      [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
    this.bankLeft = new Float32Array(m).fill(1);
    this.bankRight = new Float32Array(m).fill(1);
    let j = 0;
    for (let i = 0; i < m; i++) {
      const want = Math.min(i * this.step, this.length);
      while (j < fine - 1 && along[j + 1]! < want) j++;
      const f = clamp((want - along[j]!) / (along[j + 1]! - along[j]!));
      [this.x[i], this.z[i]] = at(((j + f) / fine) * spans) as [number, number];
    }
    for (let i = 0; i < m; i++) {
      const [a, b] = [this.index(i - 1), this.index(i + 1)];
      const dx = this.x[b]! - this.x[a]!;
      const dz = this.z[b]! - this.z[a]!;
      const l = Math.hypot(dx, dz);
      this.tx[i] = dx / l;
      this.tz[i] = dz / l;
    }
    for (let i = 0; i < m; i++) {
      const [a, b] = [this.index(i - 2), this.index(i + 2)];
      const turn = this.tx[a]! * this.tz[b]! - this.tz[a]! * this.tx[b]!;
      this.bend[i] = turn / (4 * this.step);
    }
  }

  get step(): number {
    return this.length / (this.closed ? this.count : this.count - 1);
  }

  /** The sample with this number, round the ring or no further than the ends. */
  index(i: number): number {
    return this.closed ? ((i % this.count) + this.count) % this.count : clamp(i, 0, this.count - 1);
  }

  /** A place on the road: round the ring, or between the ends. */
  wrap(s: number): number {
    return this.closed ? ((s % this.length) + this.length) % this.length : clamp(s, 0, this.length);
  }

  /** Position and direction at a distance along the road. Beyond an end it goes straight on. */
  at(s: number): RoadPoint {
    const f = this.wrap(s) / this.step;
    const i = this.index(Math.floor(f));
    const j = this.index(i + 1);
    const t = f - Math.floor(f);
    const mix = (a: Float32Array) => a[i]! + (a[j]! - a[i]!) * t;
    const over = this.closed ? 0 : s - this.wrap(s);
    const [tx, tz] = [mix(this.tx), mix(this.tz)];
    return { x: mix(this.x) + tx * over, z: mix(this.z) + tz * over, tx, tz };
  }

  sample(a: Float32Array, s: number): number {
    const f = this.wrap(s) / this.step;
    const i = this.index(Math.floor(f));
    const t = f - Math.floor(f);
    return a[i]! + (a[this.index(i + 1)]! - a[i]!) * t;
  }

  /** Distance along the road and to the right of its middle. `near` is a sample index to start looking from. */
  locate(x: number, z: number, near = -1, span = 40): { s: number; d: number; index: number } {
    let best = Infinity;
    let k = 0;
    const { x: xs, z: zs, count: m } = this;
    let from = near < 0 ? 0 : near - span;
    let to = near < 0 ? m : near + span;
    if (!this.closed) {
      from = Math.max(from, 0);
      to = Math.min(to, m);
    }
    // Every wheel asks this many times a frame: the number of the sample is counted along, round the ring where it closes.
    let i = this.index(from);
    for (let left = to - from; left > 0; left--) {
      const dx = xs[i]! - x;
      const dz = zs[i]! - z;
      const q = dx * dx + dz * dz;
      if (q < best) {
        best = q;
        k = i;
      }
      if (++i === m) i = 0;
    }
    const { s, d } = this.project(x, z, k);
    return { s, d, index: k };
  }

  /** Exact place relative to the piece of road around sample `k`. Beyond an end: as if the road went straight on, so `s` leaves its range. */
  project(x: number, z: number, k: number): { s: number; d: number } {
    const m = this.count;
    const rx = x - this.x[k]!;
    const rz = z - this.z[k]!;
    const on = rx * this.tx[k]! + rz * this.tz[k]!;
    const next = on >= 0;
    // Right of travel is (-tz, tx) with y up and z towards the viewer.
    if (!this.closed && k === (next ? m - 1 : 0)) return { s: k * this.step + on, d: rz * this.tx[k]! - rx * this.tz[k]! };
    const a = next ? k : this.index(k - 1);
    const b = next ? this.index(k + 1) : k;
    const ex = this.x[b]! - this.x[a]!;
    const ez = this.z[b]! - this.z[a]!;
    const px = x - this.x[a]!;
    const pz = z - this.z[a]!;
    const f = clamp((px * ex + pz * ez) / (ex * ex + ez * ez));
    const qx = px - ex * f;
    const qz = pz - ez * f;
    const side = -(ez * qx) + ex * qz >= 0 ? 1 : -1;
    return { s: (a + f) * this.step, d: side * Math.hypot(qx, qz) };
  }
}

const bump = (x: number, c: number, w: number): number => Math.exp(-(((x - c) / w) ** 2));
const step01 = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Snow surface above the bare ground at `d` metres from the middle of the road. The ground shader has the
 * same formula (roadProfile in outdoor.wgsl): keep them alike, or the wheels will not touch what you see.
 */
export function roadProfile(d: number, bank: number): number {
  const u = Math.abs(d);
  const deep = DEEP_SNOW * step01(HALF_WIDTH - 0.1, HALF_WIDTH + 0.9, u);
  const ruts = -0.022 * (bump(u, 0.72, 0.26) + bump(u, 2.15, 0.3));
  const crown = 0.03 * (1 - u / HALF_WIDTH) * step01(HALF_WIDTH, 0, u);
  const ridge = bank * 0.5 * step01(HALF_WIDTH - 0.15, HALF_WIDTH + 0.75, u) * (1 - step01(HALF_WIDTH + 0.85, HALF_WIDTH + 3.4, u));
  return deep + ruts + crown + ridge;
}

/** The same where the road runs over a frozen lake (`lake` is 1): wind leaves little snow on the ice beside it. */
export function laneHeight(d: number, bank: number, lake: number): number {
  return roadProfile(d, bank) - lake * (DEEP_SNOW - LAKE_SNOW) * step01(HALF_WIDTH - 0.1, HALF_WIDTH + 0.9, Math.abs(d));
}
