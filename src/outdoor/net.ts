import type { Vec3 } from '../math/vec';
import { v3 } from '../math/vec';
import type { Axes } from './view';
import { Road } from './road';
import type { Meeting, Roads } from './roads';

/** Roads are drawn in pieces of this many samples. */
export const BLOCK = 8;
/** Squares along one side of the net over a meeting. */
export const CELLS_WIDE = 96;
/** Numbers for each point of a net, as `NetPoint` in ground.wgsl. */
export const NET_WORDS = 8;
/** Detail of a net: every so many points. */
export const NET_STEPS = [1, 2, 4, 8] as const;
/** How far beside the middle of a road the snow is shaped by it, banks and all, metres. */
const BESIDE = 9;

export interface Net {
  meeting: Meeting;
  /** Metres from one point to the next. */
  cell: number;
  /** Everything the shader asks for, without how much detail and how deep. */
  params: number[];
  /** Middle and size, to tell whether it is in sight. */
  at: Vec3;
  size: number;
}

/** Points on the ground around every meeting, each with its place on both roads. */
export function weave(roads: Roads, ground: (x: number, z: number) => number): { nets: Net[]; points: Uint32Array<ArrayBuffer> } {
  const side = CELLS_WIDE + 1;
  const points = new Uint32Array(roads.meetings.length * side * side * NET_WORDS);
  const floats = new Float32Array(points.buffer);
  const nets = roads.meetings.map((m, n): Net => {
    const { a, b } = m;
    const ka = m.sa / a.step;
    const yard = !(b instanceof Road);
    const wide = (cut: [number, number], k: number, r: Road) => Math.max(k - Math.max(cut[0], -30), Math.min(cut[1], r.count + 30) - k) * r.step;
    const p = a.at(m.sa);
    // It takes the place of whole pieces of road, and a yard's middle is not on the road: as far as those reach to any side.
    let taken = 0;
    for (let k = Math.max(m.cutA[0], 0); k <= Math.min(m.cutA[1], a.count - 1); k++) {
      const [dx, dz] = [a.x[k]! - m.x, a.z[k]! - m.z];
      const [nx, nz] = [-a.tz[k]! * BESIDE, a.tx[k]! * BESIDE];
      for (const o of [-1, 1]) taken = Math.max(taken, Math.abs((dx + o * nx) * p.tx + (dz + o * nz) * p.tz), Math.abs((dz + o * nz) * p.tx - (dx + o * nx) * p.tz));
    }
    const half = 1 + (yard ? Math.max(b.r + 17, taken) : Math.max(wide(m.cutA, ka, a), wide(m.cutB, m.sb / b.step, b)));
    const cell = (2 * half) / CELLS_WIDE;
    const first = n * side * side;
    // Along the edge of a yard one counts from where the road comes in: the seam lies where the road is drawn and not the edge.
    let gate = 0;
    if (!(b instanceof Road)) {
      const beside = Math.hypot(p.x - b.x, p.z - b.z) > 1;
      const back = m.sa * 2 > a.length ? -1 : 1;
      gate = beside ? Math.atan2(p.z - b.z, p.x - b.x) : Math.atan2(back * p.tz, back * p.tx);
    }
    for (let j = 0; j < side; j++)
      for (let i = 0; i < side; i++) {
        const [u, v] = [(i - CELLS_WIDE / 2) * cell, (j - CELLS_WIDE / 2) * cell];
        const [x, z] = [m.x + p.tx * u - p.tz * v, m.z + p.tz * u + p.tx * v];
        const at = (first + j * side + i) * NET_WORDS;
        const [one, two] = [roads.beside(m, a, x, z), b instanceof Road ? roads.beside(m, b, x, z) : null];
        floats[at] = one.s / a.step;
        floats[at + 1] = one.d;
        points[at + 4] = snorm2(one.tx, one.tz);
        if (two) {
          floats[at + 2] = two.s / (b as Road).step;
          floats[at + 3] = two.d;
          points[at + 5] = snorm2(two.tx, two.tz);
        } else {
          const y = b as { x: number; z: number; r: number };
          const q = Math.hypot(x - y.x, z - y.z);
          const round = Math.atan2(z - y.z, x - y.x) - gate;
          floats[at + 2] = (round - Math.floor(round / (2 * Math.PI)) * 2 * Math.PI) * y.r;
          floats[at + 3] = q - y.r + 3.1;
          // Turned so that "to the right" points outwards.
          points[at + 5] = q > 1e-3 ? snorm2((z - y.z) / q, -(x - y.x) / q) : snorm2(0, 1);
        }
        floats[at + 6] = roads.lane(x, z)?.bank ?? 0;
      }
    const ends = [a.count - 1, b instanceof Road ? b.count - 1 : 0];
    return {
      meeting: m, cell, at: [m.x, ground(m.x, m.z), m.z], size: half * 1.42,
      params: [m.x, m.z, p.tx, p.tz, cell, side, 1, 0, ...m.cutA, ...m.cutB, ...ends, yard ? 1 : 0, first],
    };
  });
  return { nets, points };
}

const snorm2 = (x: number, y: number): number => ((Math.round(x * 32767) & 0xffff) | ((Math.round(y * 32767) & 0xffff) << 16)) >>> 0;

/** Triangles of a net in every detail, one after the other: where each begins, and how many corners it has. */
export function meshes(): { index: Uint16Array<ArrayBuffer>; ranges: [number, number][] } {
  const side = CELLS_WIDE + 1;
  const out: number[] = [];
  const ranges = NET_STEPS.map((e): [number, number] => {
    const first = out.length;
    for (let j = 0; j < CELLS_WIDE; j += e)
      for (let i = 0; i < CELLS_WIDE; i += e) {
        const p = j * side + i;
        const [q, r, s] = [p + e, p + e * side, p + e * side + e];
        if (((i + j) / e) & 1) out.push(p, r, q, q, r, s);
        else out.push(p, r, s, p, s, q);
      }
    return [first, out.length - first];
  });
  return { index: new Uint16Array(out), ranges };
}

/** Consecutive pieces of one road that are drawn alike. */
export interface Stretch { road: number; look: number; from: number; to: number }
/** How a road is drawn up to a distance: metres between rows (in samples), points across, how far it lies below finer ones. */
export interface Fineness { until: number; step: number; across: number; sink: number }

/** A ball of this size round its middle holds a whole piece of road, metres. */
const BALL = 18;

/** Knows where the pieces of all roads are, and which of them are in sight. */
export class Pieces {
  private readonly at: Float32Array[];
  private readonly open: Uint8Array[];

  constructor(roads: Roads) {
    this.at = roads.list.map((r) => {
      const n = Math.ceil((r.count - 1) / BLOCK);
      const out = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const k = r.index(i * BLOCK + BLOCK / 2);
        out.set([r.x[k]!, r.y[k]!, r.z[k]!], i * 3);
      }
      return out;
    });
    this.open = roads.list.map((r, i) => {
      const out = new Uint8Array(this.at[i]!.length / 3).fill(1);
      for (const m of roads.meetings)
        for (const [road, cut] of [[m.a, m.cutA], [m.b, m.cutB]] as const)
          if (road === r) for (let b = Math.max(0, cut[0] / BLOCK); b < Math.min(out.length, cut[1] / BLOCK); b++) out[b] = 0;
      return out;
    });
  }

  /** True where a net lies in place of this piece of road. */
  covered(road: number, sample: number): boolean {
    const o = this.open[road]!;
    return !o[Math.min(Math.floor(sample / BLOCK), o.length - 1)];
  }

  /** Stretches of road in sight. The first fineness goes by the distance from `middle`, all others from the eye. */
  gather(middle: [number, number], eye: Vec3, axes: Axes | null, tan: [number, number], looks: readonly Fineness[]): Stretch[] {
    const out: Stretch[] = [];
    let most = 0;
    for (const l of looks) most = Math.max(most, l.until);
    const close = looks[0]!.until;
    const [wide, high] = [BALL * Math.hypot(1, tan[0]), BALL * Math.hypot(1, tan[1])];
    this.at.forEach((at, road) => {
      const open = this.open[road]!;
      let last: Stretch | null = null;
      for (let b = 0; b < open.length; b++) {
        let look = -1;
        if (open[b]) {
          const x = at[b * 3]!, z = at[b * 3 + 2]!;
          const dx = x - eye[0], dz = z - eye[2];
          const [mx, mz] = [x - middle[0], z - middle[1]];
          if (Math.abs(mx) < close && Math.abs(mz) < close && Math.hypot(mx, mz) < close) look = 0;
          else if (Math.abs(dx) < most && Math.abs(dz) < most) {
            const far = Math.hypot(dx, dz);
            for (let i = 1; i < looks.length && look < 0; i++) if (far < looks[i]!.until) look = i;
          }
          if (look > 0 && axes) {
            const dy = at[b * 3 + 1]! - eye[1];
            const { forward: f, right: r, up: u } = axes;
            const ahead = dx * f[0] + dy * f[1] + dz * f[2];
            if (ahead < -BALL || !(Math.abs(dx * r[0] + dy * r[1] + dz * r[2]) < ahead * tan[0] + wide) || !(Math.abs(dx * u[0] + dy * u[1] + dz * u[2]) < ahead * tan[1] + high)) look = -1;
          }
        }
        if (look < 0) {
          last = null;
          continue;
        }
        if (last && last.look === look) last.to = b + 1;
        else {
          const now: Stretch = { road, look, from: b, to: b + 1 };
          // The coarser of two reaches a little way under the finer one, so that no gap opens between them.
          if (last) (last.look > look ? last : now)[last.look > look ? 'to' : 'from'] += last.look > look ? 1 : -1;
          out.push((last = now));
        }
      }
    });
    return out;
  }
}

/** Whether a ball around `v` (from the eye) can be seen. */
export function inSight(v: Vec3, axes: Axes, tan: [number, number], r: number): boolean {
  const ahead = v3.dot(v, axes.forward);
  if (ahead < -r) return false;
  return Math.abs(v3.dot(v, axes.right)) < ahead * tan[0] + r * Math.hypot(1, tan[0]) && Math.abs(v3.dot(v, axes.up)) < ahead * tan[1] + r * Math.hypot(1, tan[1]);
}
