import { clamp, v3, type Vec3 } from '../math/vec';
import type { Bodywork } from './damage';

/** Cells across, upwards and along the car, their size, and the lowest corner of the first one, metres. As in hull.wgsl. */
export const HULL = { cells: [44, 32, 88], cell: 0.06, low: [-1.32, -0.06, -2.64], far: 0.7 } as const;
const [NX, NY, NZ] = HULL.cells;
/** What sticks out further to the side than the flanks is a mirror: air goes round it anyhow. */
const FLANK = 0.8;
/** The floor of the car, metres above the ground. */
const FLOOR = 0.2;
/** The aerial on the roof stops nothing. */
const aerial = ([x, y, z]: Vec3) => y > 1.345 && Math.abs(x) < 0.12 && z > 0.25 && z < 0.8;

/** Where the car is and how it moves, for whatever flies past it. */
export interface Moving {
  toCar: (p: Vec3) => Vec3;
  /** Turns a direction from the car's own to the world's. */
  turn: (v: Vec3) => Vec3;
  velocity: Vec3;
}

/**
 * The car as one solid thing for air, snow and smoke: how far it is from any place near it to its surface, and which way is
 * out. Everything that flies asks it, so that all of it goes round the same car.
 */
export class Hull {
  /** Metres to the surface, less than nothing inside. */
  readonly gap = new Float32Array(NX * NY * NZ);
  /** The same for the graphics chip: which way is out, and how far it is as a share of the farthest. */
  readonly data: Int8Array<ArrayBuffer> = new Int8Array(NX * NY * NZ * 4);

  constructor(body: Pick<Bodywork, 'triangles'>) {
    this.measure(this.columns(body));
  }

  /** From where to where the car is solid in each column of cells; nothing where the second lies below the first. */
  private columns(body: Pick<Bodywork, 'triangles'>): { lo: Float32Array; hi: Float32Array } {
    const { cell, low } = HULL;
    const hi = new Float32Array(NX * NZ).fill(-9);
    body.triangles((a, b, c, p) => {
      const at = [a, b, c].map((i) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!] as Vec3);
      const [A, B, C] = at as [Vec3, Vec3, Vec3];
      // The triangles are small: a few places on each find every cell it covers.
      const n = Math.ceil(Math.max(v3.dist(A, B), v3.dist(B, C), v3.dist(C, A)) / (cell * 0.7));
      for (let i = 0; i <= n; i++)
        for (let j = 0; j <= n - i; j++) {
          const [s, t] = [i / n, j / n];
          const q = v3.add(A, v3.add(v3.scale(v3.sub(B, A), s), v3.scale(v3.sub(C, A), t)));
          if (Math.abs(q[0]) > FLANK || aerial(q)) continue;
          const k = Math.floor((q[2] - low[2]) / cell) * NX + Math.floor((q[0] - low[0]) / cell);
          hi[k] = Math.max(hi[k]!, q[1]);
        }
    });
    return { lo: new Float32Array(NX * NZ).fill(FLOOR), hi };
  }

  private measure({ lo, hi }: { lo: Float32Array; hi: Float32Array }): void {
    const { cell, low, far } = HULL;
    // How far each place is from the solid part of its own column, and from the open part of it: then the same across and along.
    const reach = Math.ceil(far / cell) + 1;
    const sweep = (from: Float32Array, step: number, count: number, spot: (i: number) => number): Float32Array => {
      const to = new Float32Array(from.length);
      for (let i = 0; i < from.length; i++) {
        const n = spot(i);
        let least = from[i]!;
        for (let d = 1; d <= reach && (d - 0.5) ** 2 * cell * cell < least; d++) {
          const side = ((d - 0.5) * cell) ** 2;
          if (n - d >= 0) least = Math.min(least, from[i - d * step]! + side);
          if (n + d < count) least = Math.min(least, from[i + d * step]! + side);
        }
        to[i] = least;
      }
      return to;
    };
    const both = [false, true].map((inside) => {
      const own = new Float32Array(NX * NY * NZ);
      for (let i = 0; i < own.length; i++) {
        const y = low[1] + (Math.floor(i / NX) % NY + 0.5) * cell;
        const k = Math.floor(i / (NX * NY)) * NX + (i % NX);
        const [a, b] = [lo[k]!, hi[k]!];
        const deep = Math.min(y - a, b - y);
        const d = b <= a ? (inside ? 0 : 9) : inside ? Math.max(deep, 0) : Math.max(-deep, 0);
        own[i] = d * d;
      }
      const across = sweep(own, 1, NX, (i) => i % NX);
      return sweep(across, NX * NY, NZ, (i) => Math.floor(i / (NX * NY)));
    }) as [Float32Array, Float32Array];
    const { gap, data } = this;
    for (let i = 0; i < gap.length; i++) gap[i] = clamp(Math.sqrt(both[0][i]!) - Math.sqrt(both[1][i]!), -far, far);
    const at = (x: number, y: number, z: number) => gap[(clamp(z, 0, NZ - 1) * NY + clamp(y, 0, NY - 1)) * NX + clamp(x, 0, NX - 1)]!;
    for (let z = 0, i = 0; z < NZ; z++)
      for (let y = 0; y < NY; y++)
        for (let x = 0; x < NX; x++, i++) {
          const n = v3.norm([at(x + 1, y, z) - at(x - 1, y, z), at(x, y + 1, z) - at(x, y - 1, z), at(x, y, z + 1) - at(x, y, z - 1)]);
          data.set([...n, gap[i]! / far].map((v) => Math.round(clamp(v, -1, 1) * 127)), i * 4);
        }
  }

  /** Metres from a place to the car, which is given in the car's own metres: right, up, back. Far away it is only "far". */
  away(q: Vec3): number {
    const { cell, low, far } = HULL;
    const [x, y, z] = [0, 1, 2].map((i) => (q[i]! - low[i]!) / cell - 0.5) as Vec3;
    if (x < 0 || y < 0 || z < 0 || x >= NX - 1 || y >= NY - 1 || z >= NZ - 1) return far;
    const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    const [a, b, c] = [x - i, y - j, z - k];
    let sum = 0;
    for (let n = 0; n < 8; n++) {
      const [p, q2, r] = [n & 1, (n >> 1) & 1, n >> 2];
      sum += this.gap[((k + r) * NY + j + q2) * NX + i + p]! * (p ? a : 1 - a) * (q2 ? b : 1 - b) * (r ? c : 1 - c);
    }
    return sum;
  }

  /** Which way is out. */
  out(q: Vec3): Vec3 {
    const e = HULL.cell;
    return v3.norm([0, 1, 2].map((i) => {
      const [a, b]: [Vec3, Vec3] = [[...q], [...q]];
      a[i]! += e;
      b[i]! -= e;
      return this.away(a) - this.away(b);
    }) as Vec3);
  }

  /**
   * Keeps something that flies out of the car: it is put back on the surface, and what it had of speed towards the car is
   * gone, or thrown back by `bounce`. Air that comes near turns aside already, and what is light goes with it.
   * Returns whether it touches.
   */
  meet(p: Vec3, v: Vec3, wide: number, car: Moving, light: number, dt: number, bounce = 0): boolean {
    const q = car.toCar(p);
    const d = this.away(q) - wide;
    const near = 0.4;
    if (d >= near) return false;
    const n = car.turn(this.out(q));
    const into = Math.min(v3.dot(v3.sub(v, car.velocity), n), 0);
    const share = d < 0 ? 1 + bounce : light * (1 - d / near) * (1 - Math.exp(-dt * 16));
    for (let i = 0; i < 3; i++) {
      v[i]! -= n[i]! * into * share;
      if (d < 0) p[i]! -= n[i]! * d;
    }
    return d < 0;
  }
}
