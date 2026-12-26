import { clamp, smooth, v3, type Vec3 } from '../math/vec';
import { noise2 } from './noise';
import { FIRST_PANEL, fixed, KIND, numbered, partOf, piecesOf, WORKS_KIND, type Pieces } from './pieces';
import type { CarModel } from './vehicle';

/** Something hard has touched the body. All in the car's own metres: right, up, back. */
export interface Hit {
  at: Vec3;
  /** The way the metal is pushed: into the car, and level unless it is `flat`. */
  way: Vec3;
  /** Speed of the blow, and how fast the thing rubbed along the paint, m/s. */
  speed: number;
  rub: number;
  /** Half the width of what was hit: a trunk or a post. */
  width: number;
  /** A tree, with snow in its branches. */
  tree?: boolean;
  /** The ground itself, on which a side or the roof comes down: it presses everything there in at once, `way` being any way. */
  flat?: boolean;
  /** What it is made of, and how hard it was for the ear, m/s: a sign that gives way is heard long before it is felt. */
  of?: Stuff;
  heard?: number;
}
/** What stands beside a road, by its sound. */
export type Stuff = 'wood' | 'metal' | 'straw' | 'snow';

const STRIDE = 5;
const { paint: PAINT, glass: GLASS, detail: DETAIL } = KIND;
/** Longest edge a panel may have to take a dent, metres; trim and insides may be coarser. */
const FINE = 0.085;

const place = (m: Pick<CarModel, 'lo' | 'size'>, v: Uint32Array, i: number): Vec3 => {
  const [a, b] = [v[i * STRIDE]!, v[i * STRIDE + 1]!];
  return [m.lo[0] + ((a & 0xffff) / 65535) * m.size[0], m.lo[1] + ((a >>> 16) / 65535) * m.size[1], m.lo[2] + ((b & 0xffff) / 65535) * m.size[2]];
};

const half = new DataView(new ArrayBuffer(4));
/** Numbers of 16 bits, as the model keeps its places in the pictures. */
export function fromHalf(h: number): number {
  const [s, e, f] = [h >> 15 ? -1 : 1, (h >> 10) & 31, h & 1023];
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? s * Infinity : s * (1 + f / 1024) * 2 ** (e - 15);
}
export function toHalf(x: number): number {
  half.setFloat32(0, x);
  const b = half.getUint32(0);
  const s = (b >>> 16) & 0x8000;
  const e = ((b >>> 23) & 255) - 112;
  if (e <= 0) return s | Math.round(Math.abs(x) * 2 ** 24);
  return e >= 31 ? s | 0x7bff : s | (((b & 0x7fffffff) - 0x38000000 + 0x1000) >>> 13);
}
/** Directions folded into two numbers. */
export function unfold(n: number): Vec3 {
  const x = clamp(((n << 16) >> 16) / 32767, -1, 1);
  const y = clamp((n >> 16) / 32767, -1, 1);
  const z = 1 - Math.abs(x) - Math.abs(y);
  return v3.norm(z >= 0 ? [x, y, z] : [(1 - Math.abs(y)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (y >= 0 ? 1 : -1), z]);
}
export function fold(v: Vec3): number {
  const l = Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]) || 1;
  let [x, y] = [v[0] / l, v[1] / l];
  if (v[2] < 0) [x, y] = [(1 - Math.abs(y)) * (x >= 0 ? 1 : -1), (1 - Math.abs(x)) * (y >= 0 ? 1 : -1)];
  return ((Math.round(x * 32767) & 0xffff) | (Math.round(y * 32767) << 16)) >>> 0;
}

/** Cuts the large triangles of the body into smaller ones, so that it can bend anywhere. Neighbours always share their corners. */
export function refine<M extends CarModel>(m: M, longest = FINE): M {
  let count = m.vertices.length / STRIDE;
  let v = new Uint32Array(count * STRIDE * 2);
  v.set(m.vertices);
  let groups = m.groups;
  let parts: ArrayLike<number>[] = [];
  let from = 0;
  for (const n of groups) parts.push(m.indices.subarray(from, (from += n)));
  for (let round = 0; round < 4; round++) {
    const middle = new Map<number, number>();
    let cuts = 0;
    const long = (a: number, b: number, most: number) => v3.dist(place(m, v, a), place(m, v, b)) > most;
    const between = (a: number, b: number): number => {
      const key = Math.min(a, b) * 0x1000000 + Math.max(a, b);
      let i = middle.get(key);
      if (i !== undefined) return i;
      i = count++;
      if (count * STRIDE > v.length) {
        const more = new Uint32Array(v.length * 2);
        more.set(v);
        v = more;
      }
      const [x, y, o] = [a * STRIDE, b * STRIDE, i * STRIDE];
      const mean = (p: number, q: number) => (p + q) >>> 1;
      const pair = (k: number) => (mean(v[x + k]! & 0xffff, v[y + k]! & 0xffff) | (mean(v[x + k]! >>> 16, v[y + k]! >>> 16) << 16)) >>> 0;
      v[o] = pair(0);
      v[o + 1] = pair(1);
      v[o + 2] = fold(v3.norm(v3.add(unfold(v[x + 2]!), unfold(v[y + 2]!))));
      const uv = (s: number) => toHalf((fromHalf((v[x + 3]! >>> s) & 0xffff) + fromHalf((v[y + 3]! >>> s) & 0xffff)) / 2);
      v[o + 3] = (uv(0) | (uv(16) << 16)) >>> 0;
      v[o + 4] = v[x + 4]!;
      middle.set(key, i);
      cuts++;
      return i;
    };
    parts = parts.map((ix) => {
      const out: number[] = [];
      for (let t = 0; t < ix.length; t += 3) {
        const c = [ix[t]!, ix[t + 1]!, ix[t + 2]!] as [number, number, number];
        const kind = v[c[0] * STRIDE + 4]!;
        // Only the body bends; its wheels keep their shape. What is black underneath need not bend finely.
        const most = longest * ((kind & 255) === DETAIL ? 1.7 : (kind & 255) === KIND.black ? 2.4 : 1);
        const cut = (kind >>> 8 & 255) === 0 ? [long(c[0], c[1], most), long(c[1], c[2], most), long(c[2], c[0], most)] : [false, false, false];
        const n = +cut[0]! + +cut[1]! + +cut[2]!;
        if (!n) {
          out.push(...c);
          continue;
        }
        const e = cut.map((x, i) => (x ? between(c[i]!, c[(i + 1) % 3]!) : -1));
        if (n === 3) out.push(c[0], e[0]!, e[2]!, e[0]!, c[1], e[1]!, e[2]!, e[1]!, c[2], e[0]!, e[1]!, e[2]!);
        else if (n === 1) {
          const i = cut.indexOf(true);
          const [a, b, d] = [c[i]!, c[(i + 1) % 3]!, c[(i + 2) % 3]!];
          out.push(a, e[i]!, d, e[i]!, b, d);
        } else {
          const i = cut.indexOf(false);
          // From the uncut side a-b to the corner across it.
          const [a, b, d, p, q] = [c[i]!, c[(i + 1) % 3]!, c[(i + 2) % 3]!, e[(i + 1) % 3]!, e[(i + 2) % 3]!];
          out.push(p, d, q, a, b, p, a, p, q);
        }
      }
      return out;
    });
    if (!cuts) break;
  }
  groups = parts.map((p) => p.length);
  const indices = new Uint32Array(groups.reduce((a, b) => a + b, 0));
  let at = 0;
  for (const p of parts) {
    indices.set(p, at);
    at += p.length;
  }
  return numbered({ ...m, vertices: v.slice(0, count * STRIDE), indices, groups, plain: { indices: m.indices, groups: m.groups } });
}

/** How deep a blow goes into the metal, metres. A walking pace leaves nothing but a scratch. */
export const dentFor = (speed: number): number => (speed < 1.2 ? 0 : Math.min(0.012 * (speed - 1.2) + 0.0013 * (speed - 1.2) ** 2, 0.34));

/** Glass, lens or plastic that has just burst: where, how much of it, and what it was. */
export interface Burst { at: Vec3; wide: Vec3; what: 'glass' | 'lens' | 'red' }
/** Where the windscreen was hit, and how far the cracks run from there, metres. */
export interface Crack { at: Vec3; far: number }

/** A part of the car seen from above, metres: from x, to x, from z, to z. */
export type Box = [number, number, number, number];
const EVERYWHERE: Readonly<Box> = [-9, 9, -9, 9];

/**
 * The car's body as sheet metal: it keeps every dent. What it is hit by presses its own shape into it, the metal around is
 * drawn along, folds behind it buckle, and paint comes off where something rubbed.
 */
export class Bodywork {
  /** The packed corners as they are now. Same layout as the model's. */
  readonly vertices: Uint32Array<ArrayBuffer>;
  readonly shell: Uint32Array<ArrayBuffer>;
  /** Goes up with every change. */
  version = 0;
  /** What is left of the headlamps' light: left, right. */
  readonly lamps: [number, number] = [1, 1];
  /** Deepest dent, metres. */
  worst = 0;
  /** The part of it that each of the last changes reached. */
  private readonly traces: Readonly<Box>[] = [];
  private trace: Box = [9, -9, 9, -9];
  /** Not a scratch on it. */
  whole = true;
  private readonly rest: Float32Array;
  private readonly now: Float32Array;
  private readonly sore: Float32Array;
  /** How hard the metal is bent at each corner, 0..1: there it is creased. */
  private readonly bent: Float32Array;
  private readonly count: number;
  private readonly pieces: Pieces;
  /** Pieces that are no longer there, and how far each stiff thing has been pushed. */
  private readonly lost = new Set<number>();
  private readonly shoved: Float32Array;
  private readonly stiff: Stiff[];
  /** Cracks in the windscreen. */
  readonly cracks: Crack[] = [];
  private bursts: Burst[] = [];
  /** Corners that lie in the same place share a number, so that seams stay smooth. */
  private readonly weld: Uint32Array;
  private readonly facing: Float32Array;
  /** Where something changed since the shape was last packed: 1 moved, 2 next to that. */
  private readonly marks: Uint8Array;
  private readonly shellRest: Float32Array;
  private readonly shellNow: Float32Array;
  private readonly bend: Uint32Array;
  /** The same triangles by the shared numbers of their corners. */
  private readonly joint: Uint32Array;

  constructor(private readonly model: CarModel) {
    this.vertices = model.vertices.slice();
    this.shell = model.shell.slice();
    const n = (this.count = model.vertices.length / STRIDE);
    this.rest = new Float32Array(n * 3);
    this.weld = new Uint32Array(n);
    const same = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      this.rest.set(place(model, model.vertices, i), i * 3);
      const [a, b] = [model.vertices[i * STRIDE]!, model.vertices[i * STRIDE + 1]! & 0xffff];
      const key = b * 0x100000000 + a;
      const twin = same.get(key);
      this.weld[i] = twin ?? i;
      if (twin === undefined) same.set(key, i);
    }
    this.now = this.rest.slice();
    this.sore = new Float32Array(n);
    this.bent = new Float32Array(n);
    this.pieces = piecesOf(model);
    this.shoved = new Float32Array(this.pieces.units);
    this.stiff = this.fastened();
    // Triangles of the body itself, without its wheels.
    const body: number[] = [];
    for (let t = 0; t < model.indices.length; t += 3)
      if (fixed(partOf(model.vertices, model.indices[t]!))) body.push(model.indices[t]!, model.indices[t + 1]!, model.indices[t + 2]!);
    this.bend = Uint32Array.from(body);
    this.joint = this.bend.map((i) => this.weld[i]!);
    this.marks = new Uint8Array(n).fill(2);
    this.facing = this.faces(this.rest);
    this.marks.fill(0);
    this.shellRest = new Float32Array((model.shell.length / 2) * 3);
    for (let i = 0; i < model.shell.length / 2; i++) {
      const [a, b] = [model.shell[i * 2]!, model.shell[i * 2 + 1]!];
      this.shellRest.set([a & 0xffff, a >>> 16, b & 0xffff].map((q, k) => model.lo[k]! + (q / 65535) * model.size[k]!), i * 3);
    }
    this.shellNow = this.shellRest.slice();
  }

  /** Where a corner is now, and how far that is from where it was made. */
  corner(i: number): { at: Vec3; moved: number; sore: number; gone: boolean } {
    const o = i * 3;
    const d = Math.hypot(this.now[o]! - this.rest[o]!, this.now[o + 1]! - this.rest[o + 1]!, this.now[o + 2]! - this.rest[o + 2]!);
    return { at: [this.now[o]!, this.now[o + 1]!, this.now[o + 2]!], moved: d, sore: this.sore[i]!, gone: this.lost.has(this.pieces.of[i]!) };
  }

  /** The part of the car that looks different from above than it did at that version. */
  changedSince(version: number): Readonly<Box> {
    const n = this.version - version;
    if (n > this.traces.length) return EVERYWHERE;
    return this.traces.slice(this.traces.length - n).reduce<Box>((a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3])], [9, -9, 9, -9]);
  }
  private changed(where: Readonly<Box>): void {
    this.version++;
    if (this.traces.push(where) > 8) this.traces.shift();
    this.trace = [9, -9, 9, -9];
  }
  private reached(x: number, z: number): void {
    const { trace: m } = this;
    if (x < m[0]) m[0] = x;
    if (x > m[1]) m[1] = x;
    if (z < m[2]) m[2] = z;
    if (z > m[3]) m[3] = z;
  }

  /** The top of the body as triangles, for what lies on it: calls back with three corners each, for all that reach into a part of it. */
  triangles(each: (a: number, b: number, c: number, places: Float32Array, kind: number) => void, [x0, x1, z0, z1]: Readonly<Box> = EVERYWHERE): void {
    const { bend: b, now, vertices: v } = this;
    for (let t = 0; t < b.length; t += 3) {
      const i = b[t]!, j = b[t + 1]!, k = b[t + 2]!;
      if (this.loose.length && this.loose.includes(partOf(v, i) - FIRST_PANEL)) continue;
      const ax = now[i * 3]!, bx = now[j * 3]!, cx = now[k * 3]!;
      if ((ax < x0 && bx < x0 && cx < x0) || (ax > x1 && bx > x1 && cx > x1)) continue;
      const az = now[i * 3 + 2]!, bz = now[j * 3 + 2]!, cz = now[k * 3 + 2]!;
      if ((az < z0 && bz < z0 && cz < z0) || (az > z1 && bz > z1 && cz > z1)) continue;
      each(i, j, k, now, v[i * STRIDE + 4]! & 255);
    }
  }

  hit(h: Hit): number {
    const deep = dentFor(h.speed);
    // A blow leaves a mark, what rubs along the paint takes it off.
    const scratch = Math.min(1, h.speed * 0.045 + h.rub * 0.055);
    if (deep <= 0 && scratch < 0.04) return 0;
    const give = h.flat ? pressed(h, deep) : pushed(h, deep);
    let touched = this.sheet(h, give, scratch);
    touched += this.shove(h, give);
    this.dentShell(h, give);
    for (let i = 0; i < 2; i++) {
      const side = i ? 0.45 : -0.45;
      // Lamps sit in the front corners and break before the metal around them.
      const near = Math.hypot(h.at[0] - side, h.at[2] + 2.02);
      if (h.speed > 6.5 && near < 0.42 + h.width) this.lamps[i] = this.lamps[1 - i]! < 0.5 ? Math.min(this.lamps[i]!, 0.5) : 0;
    }
    touched += this.shatter(h);
    if (!touched) return 0;
    this.whole = false;
    this.pack();
    return deep;
  }
  /** Which panels are no longer in their places: no snow lies there. */
  open(panels: readonly number[]): void {
    if (panels.join() === this.loose.join()) return;
    this.loose = [...panels];
    this.changed(EVERYWHERE);
  }
  private loose: readonly number[] = [];
  /** What has burst since the last call. */
  takeBursts(): Burst[] {
    return this.bursts.splice(0);
  }

  /** Sheet metal: it gives way in one large dent, buckles in folds behind it, and keeps its paint but where it was touched. */
  private sheet(h: Hit, give: Give, scratch: number): number {
    const { rest, now, sore, bent, weld, facing, marks, pieces, lost } = this;
    const [wx, wy, wz] = h.way;
    let touched = 0;
    pieces.list.forEach((piece, id) => {
      if (piece.unit >= 0 || lost.has(id)) return;
      // Glass only follows its frame. All else goes the same way, or what lies behind would come through what lies in front.
      const stiff = piece.kind === KIND.glass ? 0.3 : 1;
      const folds = piece.kind === KIND.glass ? 0 : 1;
      // Pipes, frames and what is black behind them: they have two sides close together, which must not be blown apart, and keep their order.
      const inner = piece.kind === WORKS_KIND || piece.kind === KIND.black || (piece.kind === KIND.detail && piece.panel !== 0);
      for (const i of piece.corners) {
        const o = i * 3;
        const [x, y, z] = [now[o]!, now[o + 1]!, now[o + 2]!];
        const g = give(x, y, z);
        if (!g) continue;
        const [mx, my, mz] = [x - rest[o]!, y - rest[o + 1]!, z - rest[o + 2]!];
        const more = g.goal * stiff - Math.max(mx * wx + my * wy + mz * wz, 0);
        if (more > 0.0008) {
          this.reached(x, z);
          const n = weld[i]! * 3;
          // Pressed together along the blow, metal goes out of the way in folds, some inwards and some outwards.
          const fold = folds * Math.min(more * 0.42, 0.034) * g.fold;
          const [fx, fy, fz] = inner ? [wx * 0.5, wy * 0.5, wz * 0.5] : [facing[n]!, facing[n + 1]!, facing[n + 2]!];
          const to: Vec3 = [mx + wx * more + fx * fold, my + wy * more + fy * fold + g.up * more * stiff, mz + wz * more + fz * fold];
          const l = v3.len(to);
          // The cell the people sit in holds, nose and tail are made to give way.
          const most = yields(rest[o]!, rest[o + 1]!, rest[o + 2]!, h.flat);
          const k = l > most ? most / l : 1;
          for (let a = 0; a < 3; a++) now[o + a] = rest[o + a]! + to[a]! * k;
          bent[i] = Math.min(1, Math.max(bent[i]!, more * 3.4 * g.strain + Math.abs(fold) * 9));
          this.worst = Math.max(this.worst, Math.min(l, most));
          marks[weld[i]!] = 1;
          touched++;
        }
        const s = Math.max(sore[i]!, scratch * g.rubs);
        if (s > sore[i]! + 0.004) {
          this.reached(x, z);
          sore[i] = s;
          touched++;
        }
      }
    });
    return touched;
  }

  /** Finds for each stiff thing the sheet metal around it that carries it. */
  private fastened(): Stiff[] {
    const { rest, weld, pieces } = this;
    const cell = (x: number, y: number, z: number) => (Math.floor(x / NEAR) + 64) * 16384 + (Math.floor(y / NEAR) + 64) * 128 + Math.floor(z / NEAR) + 64;
    const metal = new Map<number, number[]>();
    for (const p of pieces.list) {
      if (p.unit >= 0 || (p.kind !== KIND.paint && p.kind !== KIND.detail)) continue;
      for (const i of p.corners) {
        if (weld[i] !== i) continue;
        const k = cell(rest[i * 3]!, rest[i * 3 + 1]!, rest[i * 3 + 2]!);
        const list = metal.get(k);
        if (list) list.push(i);
        else metal.set(k, [i]);
      }
    }
    const nearest = (x: number, y: number, z: number): number => {
      let [best, far] = [-1, NEAR * NEAR];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++)
        for (const i of metal.get(cell(x + a * NEAR, y + b * NEAR, z + c * NEAR)) ?? []) {
          const d = (rest[i * 3]! - x) ** 2 + (rest[i * 3 + 1]! - y) ** 2 + (rest[i * 3 + 2]! - z) ** 2;
          if (d < far) [best, far] = [i, d];
        }
      return best;
    };
    const out = Array.from({ length: pieces.units }, (): Stiff => ({ ids: [], lo: [9, 9, 9], hi: [-9, -9, -9], held: [], off: [0, 0, 0] }));
    pieces.list.forEach((p, id) => {
      if (p.unit < 0) return;
      const u = out[p.unit]!;
      u.ids.push(id);
      for (let i = 0; i < 3; i++) [u.lo[i], u.hi[i]] = [Math.min(u.lo[i]!, p.lo[i]!), Math.max(u.hi[i]!, p.hi[i]!)];
    });
    for (const u of out) {
      const held = new Set<number>();
      for (let c = 0; c < 8; c++) held.add(nearest(c & 1 ? u.hi[0] : u.lo[0], c & 2 ? u.hi[1] : u.lo[1], c & 4 ? u.hi[2] : u.lo[2]));
      held.delete(-1);
      u.held = [...held];
    }
    return out;
  }

  /** Lamps, grille bars, mirrors, handles: they go where the metal takes them that they are fixed to, tilted but never stretched. */
  private shove(h: Hit, give: Give): number {
    const { rest, now, bent, marks, weld, pieces, lost, shoved } = this;
    let touched = 0;
    this.stiff.forEach((u, unit) => {
      const ids = u.ids.filter((id) => !lost.has(id));
      if (!ids.length) return;
      const mid = v3.scale(v3.add(u.lo, u.hi), 0.5);
      const mean: Vec3 = [0, 0, 0];
      const spot: Vec3 = [0, 0, 0];
      for (const i of u.held) for (let a = 0; a < 3; a++) {
        mean[a] = mean[a]! + (now[i * 3 + a]! - rest[i * 3 + a]!) / u.held.length;
        spot[a] = spot[a]! + rest[i * 3 + a]! / u.held.length;
      }
      // What stands out of the metal is met before the metal is.
      const g = give(mid[0] + mean[0] + u.off[0], mid[1] + mean[1] + u.off[1], mid[2] + mean[2] + u.off[2]);
      const more = g ? g.goal - v3.dot(v3.add(mean, u.off), h.way) : 0;
      if (more > 0.002) for (let a = 0; a < 3; a++) u.off[a] = u.off[a]! + h.way[a]! * more;
      const go = v3.add(mean, u.off);
      const far = v3.len(go);
      if (far < 0.002) return;
      const turn = turned(rest, now, u.held, spot, mean);
      shoved[unit] = far;
      this.worst = Math.max(this.worst, far);
      for (const id of ids) for (const i of pieces.list[id]!.corners) {
        const o = i * 3;
        const r: Vec3 = [rest[o]! - mid[0], rest[o + 1]! - mid[1], rest[o + 2]! - mid[2]];
        const to = v3.add(turnedBy(r, turn), v3.add(mid, go));
        if (Math.abs(to[0] - now[o]!) + Math.abs(to[1] - now[o + 1]!) + Math.abs(to[2] - now[o + 2]!) < 1e-4) continue;
        this.reached(now[o]!, now[o + 2]!);
        now.set(to, o);
        bent[i] = Math.max(bent[i]!, Math.min(far * 3, 0.5));
        marks[weld[i]!] = 1;
        touched++;
      }
    });
    return touched;
  }

  /** Lenses and windows break. The windscreen cracks and stays where it is, as glass in two layers does; the others fall out in crumbs. */
  private shatter(h: Hit): number {
    const { pieces, lost, shoved, now, marks, weld, lamps } = this;
    let touched = 0;
    pieces.list.forEach((p, id) => {
      if (lost.has(id)) return;
      const [cx, cy, cz] = [0, 1, 2].map((i) => (p.lo[i]! + p.hi[i]!) / 2) as Vec3;
      let gone = false;
      if (p.kind === KIND.lens || p.kind === KIND.lensRear) {
        const head = p.kind === KIND.lens && Math.abs(cx) > 0.34 && cy > 0.5;
        gone = (p.unit >= 0 && shoved[p.unit]! > 0.05) || (head && lamps[cx > 0 ? 1 : 0]! < 0.5);
      } else if (p.kind === KIND.glass && Math.abs(cx) > 0.3) {
        // Beside the people: a blow on that side, or a roof that comes down.
        const by = h.flat ? h.at[1] > 0.7 && h.speed > 3 && h.at[0] * cx > 0 : h.at[0] * cx > 0 && Math.abs(h.way[0]) > 0.6 && h.speed > 5;
        gone = by && h.at[2] > p.lo[2] - 0.25 && h.at[2] < p.hi[2] + 0.25;
      } else if (p.kind === KIND.glass && cz > 1) gone = h.flat ? h.at[1] > 1 && h.at[2] > 0.8 && h.speed > 4 : h.way[2] < -0.6 && h.speed > 9;
      if (!gone) return;
      lost.add(id);
      this.bursts.push({ at: [cx, cy, cz], wide: [0, 1, 2].map((i) => p.hi[i]! - p.lo[i]!) as Vec3, what: p.kind === KIND.glass ? 'glass' : p.kind === KIND.lens ? 'lens' : 'red' });
      const o = p.corners[0]! * 3;
      const at = [now[o]!, now[o + 1]!, now[o + 2]!];
      for (const i of p.corners) {
        now.set(at, i * 3);
        marks[weld[i]!] = 1;
      }
      touched += p.corners.length;
    });
    // From the corner that was nearest to the blow, or from where the roof has come down on it.
    const front = !h.flat && h.way[2] > 0.6 && h.speed > 8.5;
    const above = h.flat && h.at[1] > 0.9 && h.at[2] < 0.2 && h.speed > 2.2;
    if ((front || above) && this.cracks.length < 3) {
      const x = clamp(h.at[0], -0.5, 0.5);
      // The harder the blow, the higher up the pane the edge of the bonnet and what flies off it strike.
      const high = 0.07 + 0.14 * clamp((h.speed - 9) / 7);
      const at: Vec3 = front ? [x, 0.895 + 0.529 * high, -0.862 + 0.849 * high] : [x, 1.2, -0.42];
      const far = Math.min(0.25 + (h.speed - (front ? 8.5 : 2.2)) * 0.09, 0.95);
      const near = this.cracks.find((c) => v3.dist(c.at, at) < 0.3);
      if (near) near.far = Math.max(near.far, far);
      else this.cracks.push({ at, far });
      touched++;
    }
    return touched;
  }

  /** The plain shape that throws the shadow. */
  private dentShell(h: Hit, give: Give): void {
    const { shellRest: rest, shellNow: now } = this;
    for (let o = 0; o < rest.length; o += 3) {
      const g = give(now[o]!, now[o + 1]!, now[o + 2]!);
      if (!g) continue;
      const more = Math.min(g.goal, h.flat ? 0.16 : 0.36) - Math.max((now[o]! - rest[o]!) * h.way[0] + (now[o + 1]! - rest[o + 1]!) * h.way[1] + (now[o + 2]! - rest[o + 2]!) * h.way[2], 0);
      if (more > 0.0008) for (let a = 0; a < 3; a++) now[o + a] = now[o + a]! + h.way[a]! * more;
    }
  }

  repair(): void {
    this.now.set(this.rest);
    this.shellNow.set(this.shellRest);
    this.sore.fill(0);
    this.bent.fill(0);
    this.shoved.fill(0);
    for (const u of this.stiff) u.off.fill(0);
    this.lost.clear();
    this.cracks.length = 0;
    this.bursts = [];
    this.loose = [];
    this.vertices.set(this.model.vertices);
    this.shell.set(this.model.shell);
    this.lamps.fill(1);
    this.worst = 0;
    this.whole = true;
    this.changed(EVERYWHERE);
  }

  /** Mean direction of the triangles around each marked place. */
  private faces(p: Float32Array): Float32Array {
    const out = new Float32Array(p.length);
    const { bend: b, joint, marks } = this;
    for (let t = 0; t < b.length; t += 3) {
      if (!marks[joint[t]!] && !marks[joint[t + 1]!] && !marks[joint[t + 2]!]) continue;
      const [i, j, k] = [b[t]! * 3, b[t + 1]! * 3, b[t + 2]! * 3];
      const [ax, ay, az] = [p[j]! - p[i]!, p[j + 1]! - p[i + 1]!, p[j + 2]! - p[i + 2]!];
      const [bx, by, bz] = [p[k]! - p[i]!, p[k + 1]! - p[i + 1]!, p[k + 2]! - p[i + 2]!];
      const [x, y, z] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
      for (let c = 0; c < 3; c++) {
        const w = joint[t + c]! * 3;
        out[w] = out[w]! + x;
        out[w + 1] = out[w + 1]! + y;
        out[w + 2] = out[w + 2]! + z;
      }
    }
    for (let i = 0; i < out.length; i += 3) {
      if (!out[i] && !out[i + 1] && !out[i + 2]) continue;
      const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
      out[i] = out[i]! / l;
      out[i + 1] = out[i + 1]! / l;
      out[i + 2] = out[i + 2]! / l;
    }
    return out;
  }

  /** Writes the new shape into the packed corners. */
  private pack(): void {
    const { now, rest, sore, bent, vertices: v, model, weld, facing: was } = this;
    const { marks, joint, bend } = this;
    for (let t = 0; t < joint.length; t += 3) {
      const i = joint[t]!, j = joint[t + 1]!, k = joint[t + 2]!;
      if (marks[i] !== 1 && marks[j] !== 1 && marks[k] !== 1) continue;
      for (let c = 0; c < 3; c++) this.reached(now[bend[t + c]! * 3]!, now[bend[t + c]! * 3 + 2]!);
      marks[i] ||= 2;
      marks[j] ||= 2;
      marks[k] ||= 2;
    }
    const is = this.faces(now);
    const q = (x: number, k: number) => clamp(Math.round(((x - model.lo[k]!) / model.size[k]!) * 65535), 0, 65535);
    for (let i = 0; i < this.count; i++) {
      const o = i * 3, c = i * STRIDE;
      const marked = marks[weld[i]!]!;
      if (marked && (now[o] !== rest[o] || now[o + 1] !== rest[o + 1] || now[o + 2] !== rest[o + 2])) {
        v[c] = (q(now[o]!, 0) | (q(now[o + 1]!, 1) << 16)) >>> 0;
        v[c + 1] = ((v[c + 1]! & 0xffff0000) | q(now[o + 2]!, 2)) >>> 0;
      }
      if (bent[i]! > 0) v[c + 4] = ((v[c + 4]! & 0x00ffffff) | (Math.round(bent[i]! * 255) << 24)) >>> 0;
      if (sore[i]! > 0) v[c + 4] = ((v[c + 4]! & 0xff00ffff) | (Math.round(sore[i]! * 255) << 16)) >>> 0;
      if (!marked) continue;
      const w = weld[i]! * 3;
      const turn: Vec3 = [is[w]! - was[w]!, is[w + 1]! - was[w + 1]!, is[w + 2]! - was[w + 2]!];
      // The model's own soft edges stay: only the change of the metal is added to them.
      if (Math.abs(turn[0]) + Math.abs(turn[1]) + Math.abs(turn[2]) > 0.004) {
        const n = unfold(model.vertices[c + 2]!);
        const side = v3.dot(n, [was[w]!, was[w + 1]!, was[w + 2]!]) < 0 ? -1 : 1;
        v[c + 2] = fold(v3.norm(v3.mad(n, turn, side)));
      }
    }
    marks.fill(0);
    for (let i = 0; i < this.shell.length / 2; i++) {
      const o = i * 3;
      const { shellNow: at, shellRest: made } = this;
      if (at[o] === made[o] && at[o + 1] === made[o + 1] && at[o + 2] === made[o + 2]) continue;
      this.shell[i * 2] = (q(this.shellNow[o]!, 0) | (q(this.shellNow[o + 1]!, 1) << 16)) >>> 0;
      this.shell[i * 2 + 1] = ((this.shell[i * 2 + 1]! & 0xffff0000) | q(this.shellNow[o + 2]!, 2)) >>> 0;
    }
    this.changed(this.trace);
  }

  /** Whether a corner is painted metal or glass, for tests and tools. */
  kind(i: number): 'paint' | 'glass' | 'light' | 'other' {
    const k = this.vertices[i * STRIDE + 4]! & 255;
    return k === PAINT ? 'paint' : k === GLASS ? 'glass' : k === KIND.light || k === KIND.lens ? 'light' : 'other';
  }
}

/** How far from its middle a stiff thing looks for metal that carries it, metres. */
const NEAR = 0.16;
/** How far metal can be pushed in at a place, metres. A cage of steel tubes stands close behind the pillars and the edges of the roof; between them there is more room. */
function yields(x: number, y: number, z: number, flat: boolean | undefined): number {
  const open = flat ? 0.16 : 0.125 + 0.235 * smooth(0.85, 1.5, Math.abs(z));
  const caged = smooth(0.88, 0.97, y) * smooth(-0.9, -0.78, z) * (1 - smooth(1.3, 1.5, z));
  return open + (0.03 + 0.055 * (1 - smooth(0.25, 0.48, Math.abs(x))) - open) * caged;
}
interface Stiff { ids: number[]; lo: Vec3; hi: Vec3; held: number[]; off: Vec3 }

/** The turn that explains best how these corners have moved around their middle: an axis, as long as its angle. */
function turned(rest: Float32Array, now: Float32Array, held: readonly number[], spot: Vec3, mean: Vec3): Vec3 {
  if (held.length < 3) return [0, 0, 0];
  let [xx, yy, zz, xy, xz, yz] = [1e-4, 1e-4, 1e-4, 0, 0, 0];
  let t: Vec3 = [0, 0, 0];
  for (const i of held) {
    const r: Vec3 = [rest[i * 3]! - spot[0], rest[i * 3 + 1]! - spot[1], rest[i * 3 + 2]! - spot[2]];
    const d: Vec3 = [now[i * 3]! - rest[i * 3]! - mean[0], now[i * 3 + 1]! - rest[i * 3 + 1]! - mean[1], now[i * 3 + 2]! - rest[i * 3 + 2]! - mean[2]];
    t = v3.add(t, v3.cross(r, d));
    xx += r[1] * r[1] + r[2] * r[2];
    yy += r[0] * r[0] + r[2] * r[2];
    zz += r[0] * r[0] + r[1] * r[1];
    xy -= r[0] * r[1];
    xz -= r[0] * r[2];
    yz -= r[1] * r[2];
  }
  const [a, b, c] = [yy * zz - yz * yz, xz * yz - xy * zz, xy * yz - xz * yy];
  const det = xx * a + xy * b + xz * c;
  const w: Vec3 = [
    (a * t[0] + b * t[1] + c * t[2]) / det,
    (b * t[0] + (xx * zz - xz * xz) * t[1] + (xy * xz - xx * yz) * t[2]) / det,
    (c * t[0] + (xy * xz - xx * yz) * t[1] + (xx * yy - xy * xy) * t[2]) / det,
  ];
  const l = v3.len(w);
  return l > 0.55 ? v3.scale(w, 0.55 / l) : w;
}
const turnedBy = (r: Vec3, w: Vec3): Vec3 => {
  const l = v3.len(w);
  if (l < 1e-5) return r;
  const k = v3.scale(w, 1 / l);
  return v3.add(v3.add(v3.scale(r, Math.cos(l)), v3.scale(v3.cross(k, r), Math.sin(l))), v3.scale(k, v3.dot(k, r) * (1 - Math.cos(l))));
};

/** What a blow wants of a place: how far it goes along, how much it rises for each metre, which way it folds, how it is strained and rubbed. */
interface Given { goal: number; up: number; fold: number; strain: number; rubs: number }
type Give = (x: number, y: number, z: number) => Given | null;

/** Folds that run across the way of the blow, about a foot apart, and never quite straight. */
const folds = (t: number, u: number, y: number): number => {
  const a = t / 0.27 + 0.7 * noise2(u * 2.3 + 4, y * 2.6, 11) + 0.25 * noise2(u * 7, y * 7 + 3, 12);
  const s = a - Math.floor(a);
  // Rounded on one side and sharp on the other.
  return 1 - 2 * Math.abs(2 * s - 1) ** 1.35;
};

/** A trunk, a post or a rail: it presses its own round shape into the metal, which is drawn along beside it and gives way less and less behind. */
function pushed(h: Hit, deep: number): Give {
  const [wx, , wz] = h.way;
  const end = Math.abs(wz) > 0.6;             // nose or tail rather than a flank
  const depth = deep * (end ? 1 : 0.8);
  const long = Math.max(depth * 3.2, 0.42);
  const shoulder = end ? 0.16 + depth * 0.95 : 0.13 + depth * 0.7;
  const reach = h.width + shoulder * 2.6;
  const g: Given = { goal: 0, up: 0, fold: 0, strain: 0, rubs: 0 };
  return (px, y, pz) => {
    const [x, z] = [px - h.at[0], pz - h.at[2]];
    const u = x * -wz + z * wx;
    if (u > reach || u < -reach) return null;
    const t = x * wx + z * wz;
    if (t > long || t < -0.3) return null;
    const a = Math.abs(u);
    const round = h.width - Math.sqrt(Math.max(h.width * h.width - Math.min(a, h.width * 0.92) ** 2, 0));
    const beside = a < h.width ? 1 : Math.exp(-(((a - h.width) / shoulder) ** 2) * 1.1);
    // Sills and pillars are strong, the middle of a panel is not.
    const weak = end ? 1 : 0.45 + 0.55 * smooth(0.22, 0.45, y) * (1 - 0.7 * smooth(0.84, 1.02, y));
    const s = Math.max(t, 0) / long;
    const uneven = 1 + 0.16 * noise2(u * 3.1, y * 3.3, 13);
    g.goal = Math.max(depth * beside - round * beside * 0.7, 0) * (1 - s) ** 1.35 * weak * uneven;
    // What has nowhere to go rises: a bonnet folds up behind a blow from the front.
    const tent = 1 - Math.abs(2 * clamp(t / (long * 0.85)) - 1) ** 1.4;
    g.up = end ? 0.95 * smooth(0.6, 0.78, y) * tent : 0;
    // Along a flank it is drawn in from both sides and throws up ridges that run up and down beside the dent.
    g.fold = depth <= 0.03 ? 0 : end ? folds(t, u, y) * smooth(-0.02, 0.1, t) : folds(a - h.width, y * 1.4, u) * 0.8 * smooth(h.width * 0.7, h.width + 0.06, a);
    g.strain = end ? 0.35 + 0.65 * smooth(0, 0.12, t) : smooth(h.width * 0.3, h.width + 0.05, a) * 0.8 + 0.2;
    g.rubs = (1 - smooth(h.width * 0.35, h.width + 0.09, a)) * (1 - smooth(0.04, 0.16, t));
    return g;
  };
}

/** The ground: a side or the roof has come down on it. The cage under the skin holds, so a roof is dished in and not flattened. */
function pressed(h: Hit, deep: number): Give {
  const [wx, wy, wz] = h.way;
  const depth = Math.min(deep * 1.9, 0.14);
  const wide = 0.42 + depth * 1.6;
  const long = 0.34;
  const g: Given = { goal: 0, up: 0, fold: 0, strain: 0, rubs: 0 };
  return (px, py, pz) => {
    const [x, y, z] = [px - h.at[0], py - h.at[1], pz - h.at[2]];
    const t = x * wx + y * wy + z * wz;
    if (t > long || t < -0.3) return null;
    const far = Math.hypot(x - t * wx, y - t * wy, z - t * wz);
    if (far > wide * 1.7) return null;
    const uneven = 1 + 0.2 * noise2(px * 3.4 + py * 2, pz * 3.4 + py * 3, 13);
    g.goal = depth * Math.exp(-((far / wide) ** 2) * 1.3) * (1 - Math.max(t, 0) / long) ** 1.3 * uneven;
    g.fold = depth > 0.02 ? folds(far, px + py, pz) * 0.55 : 0;
    g.strain = 0.35 + 0.65 * smooth(0.1, wide, far);
    // Only what stands out touches the ground.
    g.rubs = (1 - smooth(wide * 0.5, wide * 1.2, far)) * (1 - smooth(0.01, 0.06, t));
    return g;
  };
}
