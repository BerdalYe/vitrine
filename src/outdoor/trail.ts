/** Something heavy went through the snow from `a` to `b`. Lengths in metres. */
export interface Mark {
  a: readonly [number, number];
  b: readonly [number, number];
  /** How far the snow is pressed down. */
  depth: number;
  /** How high it is pushed up beside. */
  heap: number;
  /** Half the width. */
  half: number;
  /** 1 packs it hard and smooth, 0 only shoves it about. */
  pack: number;
  /** Where along its own way it is, for the tread. */
  along?: number;
  /** A smooth belly in place of a tyre with its tread. */
  body?: boolean;
  /** -1 throws everything to the left, 1 to the right, 0 to both sides alike. */
  lean?: number;
}

export const MARK_FLOATS = 12;
/** Deepest and highest that the picture of the tracks can hold. */
export const DEEPEST = 0.5;
export const HIGHEST = 0.25;

const CELL = 16;
const GRID = 256;
const FINE = 0.25;
const cell = (x: number, z: number) => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL);

/** Lays a mark out as the shader wants it. `lost` metres of it have filled up since. */
export function lay(m: Mark, out: Float32Array, at: number, lost = 0): void {
  const o = at * MARK_FLOATS;
  out[o] = m.a[0];
  out[o + 1] = m.a[1];
  out[o + 2] = m.b[0];
  out[o + 3] = m.b[1];
  out[o + 4] = Math.min(Math.max(m.depth - lost, 0), DEEPEST);
  out[o + 5] = Math.min(Math.max(m.heap - lost * 0.5, 0), HIGHEST);
  out[o + 6] = m.along ?? 0;
  out[o + 7] = m.half;
  out[o + 8] = Math.max(m.pack - lost * 8, 0);
  out[o + 9] = m.body ? 1 : 0;
  out[o + 10] = m.lean ?? 0;
  out[o + 11] = 0;
}

/**
 * Remembers every track in the whole country, so that they are still there when one comes back, less what has snowed
 * into them. The picture of the snow around the car is drawn from this again wherever it moves on to.
 */
export class Trail {
  /** Metres of snow that have fallen into the tracks since the start. */
  fallen = 0;
  private readonly marks: (Mark & { fell: number })[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly last = new Map<number, number>();
  private next = 0;
  // What is pressed where, close around: for the wheels.
  private readonly where = new Int32Array(GRID * GRID).fill(-1);
  private readonly deep = new Float32Array(GRID * GRID);
  private readonly when = new Float32Array(GRID * GRID);

  constructor(readonly max = 40_000) {}

  get count(): number {
    return this.marks.length;
  }

  /** `source` tells the wheels apart: short pieces that go on in the same direction become one. */
  add(source: number, m: Mark): void {
    const k = this.last.get(source);
    const o = k === undefined ? undefined : this.marks[k];
    if (o && this.joins(o, m)) {
      const [had, more] = [Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]), Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1])];
      const t = more / Math.max(had + more, 1e-6);
      for (const key of ['depth', 'heap', 'half', 'pack'] as const) o[key] += (m[key] - o[key]) * t;
      o.b = [m.b[0], m.b[1]];
      return;
    }
    const i = this.next;
    this.next = (i + 1) % this.max;
    const old = this.marks[i];
    if (old) {
      const list = this.cells.get(cell(...old.a))!;
      list.splice(list.indexOf(i), 1);
    }
    this.marks[i] = { ...m, a: [...m.a], b: [...m.b], fell: this.fallen };
    const c = cell(...m.a);
    const list = this.cells.get(c);
    if (list) list.push(i);
    else this.cells.set(c, [i]);
    this.last.set(source, i);
  }

  private joins(o: Mark & { fell: number }, m: Mark): boolean {
    if (Math.hypot(o.b[0] - m.a[0], o.b[1] - m.a[1]) > 0.01 || this.fallen - o.fell > 0.01) return false;
    const [ux, uz, vx, vz] = [o.b[0] - o.a[0], o.b[1] - o.a[1], m.b[0] - m.a[0], m.b[1] - m.a[1]];
    const [u, v] = [Math.hypot(ux, uz), Math.hypot(vx, vz)];
    if (u > 0.7 || Math.abs((o.lean ?? 0) - (m.lean ?? 0)) > 0.3 || Math.abs(o.depth - m.depth) > 0.03) return false;
    return u < 0.02 || v < 0.02 || (ux * vx + uz * vz) / (u * v) > 0.994;
  }

  /** Lays out what lies in any of the rectangles (x0, z0, x1, z1), the oldest first. Returns how many. */
  within(rects: readonly (readonly number[])[], out: Float32Array): number {
    const found: number[] = [];
    const seen = new Set<number>();
    for (const [x0, z0, x1, z1] of rects as [number, number, number, number][]) {
      if (x1 <= x0 || z1 <= z0) continue;
      // Marks are short and are kept under the place where they begin.
      for (let i = Math.floor((x0 - 2) / CELL); i <= Math.floor((x1 + 2) / CELL); i++)
        for (let j = Math.floor((z0 - 2) / CELL); j <= Math.floor((z1 + 2) / CELL); j++) {
          const c = i * 65536 + j;
          for (const k of this.cells.get(c) ?? []) {
            const { a, b } = this.marks[k]!;
            const far = 1;
            if (Math.max(a[0], b[0]) + far < x0 || Math.min(a[0], b[0]) - far > x1 || Math.max(a[1], b[1]) + far < z0 || Math.min(a[1], b[1]) - far > z1) continue;
            if (!seen.has(k)) found.push(k);
            seen.add(k);
          }
        }
    }
    const age = (k: number) => (k - this.next + this.max) % this.max;
    found.sort((a, b) => age(a) - age(b));
    let n = 0;
    for (const k of found.slice(-Math.floor(out.length / MARK_FLOATS))) {
      const m = this.marks[k]!;
      const lost = this.fallen - m.fell;
      if (m.depth - lost > 0.002 || m.heap - lost * 0.5 > 0.002) lay(m, out, n++, lost);
    }
    return n;
  }

  /** A wheel stood here at `time` and pressed the snow down by `depth` metres. */
  press(x: number, z: number, depth: number, time: number): void {
    const [i, id] = this.spot(x, z);
    const now = this.where[i] === id ? this.deep[i]! - this.fallen : 0;
    // The first time counts: whoever stays in one place does not make it new again.
    if (now < 0.02) this.when[i] = time;
    this.where[i] = id;
    this.deep[i] = Math.max(now, depth) + this.fallen;
  }

  /** How far the snow is pressed down here, by something that came through a while before `time`. */
  pressed(x: number, z: number, time: number): number {
    const [i, id] = this.spot(x, z);
    return this.where[i] === id && time - this.when[i]! > 0.5 ? Math.max(this.deep[i]! - this.fallen, 0) : 0;
  }

  private spot(x: number, z: number): [number, number] {
    const [i, j] = [Math.floor(x / FINE), Math.floor(z / FINE)];
    const wrap = (n: number) => ((n % GRID) + GRID) % GRID;
    return [wrap(j) * GRID + wrap(i), (Math.floor(i / GRID) + 512) * 1024 + Math.floor(j / GRID) + 512];
  }

  clear(): void {
    this.marks.length = this.next = 0;
    this.cells.clear();
    this.last.clear();
    this.where.fill(-1);
  }
}
