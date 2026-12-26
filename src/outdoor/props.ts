import { clamp, smooth } from '../math/vec';
import type { Stuff } from './damage';
import type { Land } from './land';
import { rng } from '../math/rng';
import { DEEP_SNOW, HALF_WIDTH, laneHeight, Road } from './road';
import type { Stage } from './stage';
import { PLACE_FLOATS } from './things';

/** What people have put up along the roads, by kind. Whoever makes the page brings their shapes, see `OutdoorAssets`. */
export const PROPS = [
  'rail', 'fence', 'bale', 'boat-red', 'boat-white', 'boat-tar', 'cutter', 'logs', 'shelter', 'mailboxes', 'garland',
  'bend-left', 'bend-right', 'elk', 'fifty', 'yield', 'parking', 'chevron-left', 'chevron-right',
  'start', 'warn', 'finish', 'stop', 'arrow-left', 'arrow-right', 'straw', 'tape', 'light', 'tent',
] as const;
export type PropKind = (typeof PROPS)[number];

/** One of them: its foot, the way its front looks (as houses do), and for what lies along the ground its rise to local x and z. */
export interface Prop { kind: PropKind; x: number; y: number; z: number; turn: number; lean?: [number, number]; power?: number; dice?: number }
/** Something round that stands in the way. `give` is how hard it is: 1 stops a car like a tree does, near 0 it just falls over, and is `down` from then on. */
export interface Post { x: number; z: number; r: number; give: number; of: number; down?: boolean }
/** A straight stretch of guard rail. */
export interface Bar { ax: number; az: number; bx: number; bz: number; of?: Stuff }

/** Height of the snow somewhere, as wheels and boots find it. */
export function snowAt(land: Land, x: number, z: number): number {
  const lane = land.roads.lane(x, z);
  return land.ground(x, z) + (lane && lane.u < 13 ? laneHeight(lane.u, lane.bank, 0) : DEEP_SNOW * smooth(-1, 1, land.shore(x, z)));
}

export const placeOf = (p: Prop): number[] => [p.x, p.y, p.z, p.turn, p.lean?.[0] ?? 0, p.lean?.[1] ?? 0, p.power ?? 1, p.dice ?? 0.5];

/** Everything of one set, and how to find what is near. */
export class Props {
  readonly posts: Post[] = [];
  readonly bars: Bar[] = [];
  /** Numbers of those that have moved since the renderer last asked. */
  readonly moved = new Set<number>();
  private readonly falling = new Map<number, { from: Prop; v: [number, number]; t: number; spin: number }>();

  constructor(readonly list: Prop[]) {
    list.forEach((p, of) => {
      const [c, s] = [Math.cos(p.turn), Math.sin(p.turn)];
      const at = (u: number, v: number): [number, number] => [p.x + u * c + v * s, p.z - u * s + v * c];
      for (const [u, v, r, give] of SOLID[p.kind] ?? []) {
        const [x, z] = at(u, v);
        this.posts.push({ x, z, r, give, of });
      }
      if (p.kind === 'rail' || p.kind === 'logs') {
        const [w, d] = p.kind === 'rail' ? [1.02, 0.08] : [7, 2.6];
        for (const v of p.kind === 'rail' ? [d] : [d, -d]) {
          const [a, b] = [at(-w, v), at(w, v)];
          this.bars.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], of: stuffOf(p.kind) });
        }
      }
    });
  }

  /** A car has run into one that gives way, at this speed over the ground. */
  topple(of: number, vx: number, vz: number): void {
    for (const p of this.posts) if (p.of === of) p.down = true;
    if (!this.falling.has(of)) this.falling.set(of, { from: { ...this.list[of]! }, v: [vx, vz], t: 0, spin: ((of * 0.618) % 1) * 2 - 1 });
  }
  /** Lets them fall. */
  step(dt: number): void {
    for (const [of, f] of this.falling) {
      if (f.t > 1.6) continue;
      f.t += dt;
      const p = this.list[of]!;
      const speed = Math.hypot(...f.v);
      const way = [f.v[0] / (speed || 1), f.v[1] / (speed || 1)] as const;
      if (p.kind === 'straw') {
        // Kicked off, and soon caught by the snow.
        const far = Math.min(speed, 26) * 0.5 * (1 - Math.exp(-f.t * 2.6));
        p.x = f.from.x + way[0] * far - way[1] * far * 0.2 * f.spin;
        p.z = f.from.z + way[1] * far + way[0] * far * 0.2 * f.spin;
        p.y = f.from.y + Math.max(0, Math.min(speed, 26) * 0.16 * f.t - 4.4 * f.t * f.t);
        p.turn = f.from.turn + f.spin * 2.2 * (1 - Math.exp(-f.t * 3));
      } else if (p.kind === 'fence' || p.kind === 'tape' || p.kind === 'rail') p.y = f.from.y - 1.5 * smooth(0, 0.25, f.t);
      else {
        const k = Math.min(1.15, 0.5 + speed * 0.05) * smooth(0, 0.28, f.t) * (1 - 0.12 * Math.exp(-f.t * 4) * Math.cos(f.t * 22));
        p.lean = [way[0] * k, way[1] * k];
      }
      this.moved.add(of);
    }
  }
  /** Puts everything back up. */
  mend(): void {
    for (const [of, f] of this.falling) {
      Object.assign(this.list[of]!, f.from, { lean: f.from.lean });
      this.moved.add(of);
    }
    this.falling.clear();
    for (const p of this.posts) p.down = false;
  }
  /** Numbers for the renderer, all of one kind. */
  places(kind: PropKind): Float32Array<ArrayBuffer> {
    const own = this.list.filter((p) => p.kind === kind);
    const out = new Float32Array(own.length * PLACE_FLOATS);
    own.forEach((p, i) => out.set(placeOf(p), i * PLACE_FLOATS));
    return out;
  }
}

/** Circles that a car meets: right, front, radius, how hard. What is heavy or stands on firm legs is 1; the rest takes about as much speed as its weight would. */
const BOAT: [number, number, number, number][] = [[-1.4, 0, 0.6, 1], [0, 0, 0.7, 1], [1.4, 0, 0.5, 1]];
const SIGN: [number, number, number, number][] = [[0, 0, 0.05, 0.04]];
const STAKES: [number, number, number, number][] = [[-0.4, 0, 0.04, 0.02], [0.4, 0, 0.04, 0.02]];
const SOLID: Partial<Record<PropKind, [number, number, number, number][]>> = {
  bale: [[-0.3, 0, 0.55, 1], [0.3, 0, 0.55, 1]],
  'boat-red': BOAT, 'boat-white': BOAT, 'boat-tar': BOAT,
  cutter: [[-3, 0, 1.3, 1], [-1, 0, 1.45, 1], [1, 0, 1.4, 1], [2.7, 0, 0.9, 1]],
  shelter: [[-1.45, 0.65, 0.12, 1], [1.45, 0.65, 0.12, 1], [-1.45, -0.7, 0.15, 1], [0, -0.75, 0.15, 1], [1.45, -0.7, 0.15, 1]],
  garland: [[-5.4, 0, 0.1, 1], [5.4, 0, 0.1, 1]],
  mailboxes: [[-0.7, 0, 0.12, 0.12], [0.7, 0, 0.12, 0.12]],
  fence: [[-0.5, 0, 0.08, 0.05], [0.5, 0, 0.08, 0.05]],
  'bend-left': SIGN, 'bend-right': SIGN, elk: SIGN, fifty: SIGN, yield: SIGN, parking: SIGN,
  'chevron-left': STAKES, 'chevron-right': STAKES, start: STAKES, warn: STAKES, finish: STAKES, stop: STAKES, 'arrow-left': STAKES, 'arrow-right': STAKES,
  straw: [[-0.28, 0, 0.27, 0.05], [0.28, 0, 0.27, 0.05]],
  tape: [[-1.5, 0, 0.04, 0.02], [-0.5, 0, 0.04, 0.005], [0.5, 0, 0.04, 0.005]],
  light: [[0, 0, 0.12, 0.02]],
  tent: [[-1.5, 1.5, 0.05, 0.04], [1.5, 1.5, 0.05, 0.04], [-1.5, -1.5, 0.05, 0.04], [1.5, -1.5, 0.05, 0.04]],
};

const STUFF: Partial<Record<PropKind, Stuff>> = {
  'boat-red': 'wood', 'boat-white': 'wood', 'boat-tar': 'wood', cutter: 'wood', logs: 'wood', fence: 'wood', tape: 'wood', bale: 'straw', straw: 'straw',
};
/** What a thing is made of, for the sound of a car that runs into it. */
export const stuffOf = (kind: PropKind): Stuff => STUFF[kind] ?? 'metal';

const towards = (x: number, z: number): number => Math.atan2(x, z);

/** Places beside a road: `side` 1 is its right, `d` metres from the middle. */
function beside(road: Road, s: number, side: number, d: number): { x: number; z: number; tx: number; tz: number; rx: number; rz: number } {
  const p = road.at(clamp(s, 0, road.length));
  const [rx, rz] = [-p.tz * side, p.tx * side];
  return { x: p.x + rx * d, z: p.z + rz * d, tx: p.tx, tz: p.tz, rx, rz };
}

/** Puts things up, but not where another road runs, a house stands or a tree grows. */
export class Dresser {
  readonly list: Prop[] = [];
  readonly random: () => number;
  constructor(readonly land: Land) {
    this.random = rng(land.seed + 400);
  }
  road(name: string): Road {
    return this.land.roads.named(name);
  }

  /** Nothing in the way within `r` metres, and no road closer than `road` to its middle. */
  clear(x: number, z: number, r: number, road = HALF_WIDTH + 0.6): boolean {
    const { land } = this;
    if (land.toHouse(x, z) < r + 0.3 || land.shore(x, z) < r) return false;
    const lane = land.roads.lane(x, z);
    if (lane && lane.u < road) return false;
    if (land.treesNear(x, z, r + 0.4)) return false;
    return this.list.every((p) => Math.abs(p.x - x) > r + 0.8 || Math.abs(p.z - z) > r + 0.8);
  }
  put(kind: PropKind, x: number, z: number, turn: number, more: Partial<Prop> = {}): void {
    this.list.push({ kind, x, y: snowAt(this.land, x, z), z, turn, ...more });
  }
  /** A sign for those who come along the road, on their right; `way` -1: against its direction. */
  sign(kind: PropKind, road: Road, s: number, way: number, d = HALF_WIDTH + 1.75): boolean {
    if (s < 6 || s > road.length - 6) return false;
    const p = beside(road, s, way, d);
    if (!this.clear(p.x, p.z, 0.35)) return false;
    // Turned a little towards the road.
    this.put(kind, p.x, p.z, towards(-p.tx * way - p.rx * 0.1, -p.tz * way - p.rz * 0.1), { y: snowAt(this.land, p.x, p.z) - 0.12 });
    return true;
  }
  /** The same, a little farther on or back if something is in the way. */
  about(kind: PropKind, road: Road, s: number, way: number): void {
    for (const off of [0, 3, -3, 6, -6, 10, -10, 15, -15]) if (this.sign(kind, road, s + off, way)) return;
  }
  /** The nearest level place for something `w` by `d` metres near a point, with its long side round it. */
  spot(near: readonly [number, number], reach: number, w: number, d: number): { x: number; z: number; turn: number } | null {
    const { land } = this;
    let best: { x: number; z: number; turn: number; far: number } | null = null;
    for (let a = 0; a < 40; a++)
      for (let r = 6; r <= reach; r += 3) {
        const [x, z] = [near[0] + Math.cos(a * 0.157) * r, near[1] + Math.sin(a * 0.157) * r];
        const turn = a * 0.157 + Math.PI / 2;
        if (best && best.far <= r) continue;
        const [c, s] = [Math.cos(turn), Math.sin(turn)];
        const heights: number[] = [];
        const ok = [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1], [0, 1], [0, -1], [1, 0], [-1, 0]].every(([i, j]) => {
          const [u, v] = [(i! * w) / 2, (j! * d) / 2];
          const [px, pz] = [x + u * c + v * s, z - u * s + v * c];
          heights.push(land.ground(px, pz));
          return this.clear(px, pz, 0.8, HALF_WIDTH + 2) && !land.inYard(px, pz);
        });
        if (ok && Math.max(...heights) - Math.min(...heights) < 0.3 + 0.045 * w) best = { x, z, turn, far: r };
      }
    return best;
  }
  /** A shelter for those who wait for the bus, or a row of letter boxes, near `s` on one side of a road. */
  along(kind: 'shelter' | 'mailboxes', road: Road, s: number, side: number, d: number, reach: number): void {
    const { land } = this;
    for (const off of [0, 6, -6, 12, -12, 20, -20, 30, -30, 42, -42]) {
      const p = beside(road, s + off, side, d);
      const n = kind === 'shelter' ? 2 : 1;
      // Nobody waits for the bus against somebody's wall.
      if (kind === 'shelter' && land.toHouse(p.x, p.z) < 7) continue;
      if (![-n, 0, n].every((e) => this.clear(p.x + p.tx * e, p.z + p.tz * e, reach, d - 1))) continue;
      this.put(kind, p.x, p.z, towards(-p.rx, -p.rz), { y: snowAt(land, p.x, p.z) - (kind === 'shelter' ? 0.12 : 0.2), dice: this.random() });
      return;
    }
  }
  /** Garlands over a street, half way between its lamps. */
  garlands(road: Road, from: number, to: number, most: number): void {
    const { land } = this;
    for (let s = from, n = 0; s < to && n < most; s += 84, n++) {
      for (const off of [0, 5, -5, 10, -10, 16, -16]) {
        const [l, r] = [beside(road, s + off, -1, 5.4), beside(road, s + off, 1, 5.4)];
        if (![l, r].every((p) => this.clear(p.x, p.z, 0.4) && (land.roads.lane(p.x, p.z)?.u ?? 9) > 5)) continue;
        const p = road.at(s + off);
        this.put('garland', p.x, p.z, towards(p.tx, p.tz), { y: land.ground(p.x, p.z), dice: 0.31 });
        break;
      }
    }
  }
  /** A fence beside a road, `d` metres from its middle. */
  fence(road: Road, side: number, from: number, to: number, d = 8.2): void {
    const { land } = this;
    for (let s = from + 1; s < to; s += 2 / Math.max(0.5, 1 - road.sample(road.bend, s) * side * d)) {
      const p = beside(road, s, side, d);
      const lane = land.roads.lane(p.x, p.z);
      if ((lane && lane.u < d - 0.4) || !land.free(p.x, p.z, 1.2) || land.treesNear(p.x, p.z, 0.5) || land.shore(p.x, p.z) < 2) continue;
      const turn = towards(-p.rx, -p.rz);
      const along = Math.sign(Math.cos(turn) * p.tx - Math.sin(turn) * p.tz) || 1;
      const [y0, y1] = [-1, 1].map((e) => snowAt(land, p.x + p.tx * e, p.z + p.tz * e)) as [number, number];
      this.list.push({ kind: 'fence', x: p.x, y: (y0 + y1) / 2 - 0.22, z: p.z, turn, lean: [((y1 - y0) / 2) * along, 0], dice: (s * 0.37) % 1 });
    }
  }
  /** Bales of hay in rows, on the nearest level ground. One is always missing. */
  bales(near: readonly [number, number], rows: number, n = 7): void {
    const { land, random: rnd } = this;
    const s = this.spot(near, 62, n * 1.34, rows * 1.5 + 0.4);
    if (!s) return;
    const [c, q] = [Math.cos(s.turn), Math.sin(s.turn)];
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < n; i++) {
        const [u, v] = [(i - (n - 1) / 2) * 1.32 + rnd() * 0.05, (j - (rows - 1) / 2) * 1.4 + (rnd() - 0.5) * 0.12];
        if (j === 0 && i === n - 1) continue;
        const [x, z] = [s.x + u * c + v * q, s.z - u * q + v * c];
        // They lie with their round side to the front.
        this.list.push({ kind: 'bale', x, y: land.ground(x, z) + 0.06, z, turn: s.turn + (rnd() - 0.5) * 0.12, dice: rnd() });
      }
  }
  /** A stack of timber that waits beside a road, somewhere near `s`. */
  timber(road: Road, s: number): void {
    const { land } = this;
    for (const off of Array.from({ length: 48 }, (_, i) => (i >> 2) * 14 * (i & 2 ? 1 : -1) * (i & 1 ? 1 : -1))) {
      const side = off % 28 ? 1 : -1;
      const p = beside(road, s + off, side, 7.6);
      const ends = [-6, -3, 0, 3, 6].map((e) => [p.x + p.tx * e, p.z + p.tz * e] as const);
      if (!ends.every(([x, z]) => this.clear(x, z, 2.7, 6.2))) continue;
      if (Math.abs(land.ground(...ends[0]!) - land.ground(...ends[4]!)) > 0.9) continue;
      this.list.push({ kind: 'logs', x: p.x, y: land.ground(p.x, p.z) + 0.02, z: p.z, turn: towards(-p.rx, -p.rz), dice: this.random() });
      return;
    }
  }
  /** Boats lie turned over round a quay until spring, and a big one stands on its cradle. `twist` turns them away from the quay. */
  boats(quay: { x: number; z: number }, list: readonly (readonly ['boat-red' | 'boat-white' | 'boat-tar' | 'cutter', number, number, number])[]): void {
    for (const [kind, x, z, twist] of list)
      this.list.push({ kind, x, y: snowAt(this.land, x, z) + 0.02, z, turn: Math.atan2(-(z - quay.z), x - quay.x) + twist, dice: this.random() });
  }
}

/** Stretches of a road where something holds, as pairs of metres; short gaps are closed, short ones left out. */
function stretches(road: Road, holds: (s: number) => boolean, gap: number, least: number, more = 0): [number, number][] {
  const out: [number, number][] = [];
  let [from, last] = [-1, -1e9];
  for (let s = 0; s <= road.length; s += 2) {
    if (holds(s)) {
      if (from < 0) from = s;
      last = s;
    }
    if (from >= 0 && (s - last > gap || s + 2 > road.length)) {
      if (last - from >= least) out.push([Math.max(0, from - more), Math.min(road.length, last + more)]);
      from = -1;
    }
  }
  return out;
}

/** Bends tighter than `radius`, from where to where, and to which side (1 right). */
function bendsOf(road: Road, radius: number): { from: number; to: number; side: number }[] {
  return [-1, 1].flatMap((side) => stretches(road, (s) => road.sample(road.bend, s) * side > 1 / radius, 6, 6).map(([from, to]) => ({ from, to, side }))).sort((a, b) => a.from - b.from);
}

const RAIL_AT = HALF_WIDTH + 0.75;

function rails(b: Dresser, road: Road, side: number, from: number, to: number): void {
  const { land } = b;
  const row: Prop[] = [];
  const top = (s: number) => {
    const p = beside(road, s, side, RAIL_AT);
    return snowAt(land, p.x, p.z) - 0.33;
  };
  for (let s = from + 1; s <= to - 1; ) {
    const p = beside(road, s, side, RAIL_AT);
    // Where another road leaves there is a gap.
    const free = [-1, 0, 1].every((e) => (land.roads.lane(p.x + p.tx * e, p.z + p.tz * e)?.u ?? 0) > RAIL_AT - 0.35);
    if (free && !land.inYard(p.x, p.z) && land.toHouse(p.x, p.z) > 1) {
      const turn = towards(-p.rx, -p.rz);
      // Local x runs along (cos, -sin): with or against the road.
      const along = Math.sign(Math.cos(turn) * p.tx - Math.sin(turn) * p.tz) || 1;
      row.push({ kind: 'rail', x: p.x, y: top(s), z: p.z, turn, lean: [((top(s + 1) - top(s - 1)) / 2) * along, 0], power: along });
    }
    // On the outside of a bend two metres of rail are less than two of road.
    s += 2 / Math.max(0.4, 1 - road.sample(road.bend, s) * side * RAIL_AT);
  }
  // Ends go down into the snow.
  row.forEach((p, i) => {
    const alone = (q?: Prop) => !q || Math.hypot(q.x - p.x, q.z - p.z) > 3;
    const [start, end] = [alone(row[i - 1]), alone(row[i + 1])];
    if (start && end) return;
    if (start || end) {
      const down = (end ? -1 : 1) * p.power!;
      p.lean = [p.lean![0] + down * 0.24, 0];
      p.y -= 0.22;
    }
    p.power = 1;
    b.list.push(p);
  });
}

/** Boards on the outside of a tight bend, for both directions. */
function chevrons(b: Dresser, road: Road, from: number, to: number, side: number): void {
  const long = to - from;
  const many = long > 24 ? 4 : 3;
  for (const way of [1, -1])
    for (let i = 0; i < many; i++) {
      const s = (way > 0 ? from : to) + way * (4 + ((long - 2) * (i + 0.35)) / many) + way * 0.8;
      const p = beside(road, s, -side, RAIL_AT + 1.55);
      const eye = road.at(clamp(s - way * 24, 0, road.length));
      if (b.clear(p.x, p.z, 0.3)) b.put(side * way > 0 ? 'chevron-right' : 'chevron-left', p.x, p.z, towards(eye.x - p.x, eye.z - p.z), { y: snowAt(b.land, p.x, p.z) - 0.05 });
    }
}

/** What stands beside the roads all the time. */
function build(land: Land): Prop[] {
  const b = new Dresser(land);
  const { roads } = land;
  const falls = (r: Road, s: number, side: number, far: number) => {
    const [p, q] = [r.at(s), beside(r, s, side, far)];
    return land.ground(p.x, p.z) - land.ground(q.x, q.z);
  };

  // Rails: outside bends over a drop, and where the road runs beside the water.
  for (const name of land.plan.rails ?? []) {
    const r = b.road(name);
    for (const side of [-1, 1]) {
      const wet = (s: number) => {
        const [p, q] = [r.at(s), beside(r, s, side, 13)];
        return land.shore(p.x, p.z) > 3 && land.shore(q.x, q.z) < 0;
      };
      for (const [from, to] of stretches(r, (s) => (r.sample(r.bend, s) * side < -1 / 150 && falls(r, s, side, 14) > 1.1) || wet(s), 18, 14, 12)) rails(b, r, side, from, to);
    }
  }
  // Signs before bends, boards in them.
  for (const name of land.plan.signs ?? []) {
    const r = b.road(name);
    const all = bendsOf(r, 46);
    for (const { from, to, side } of all) if (to - from > 10) chevrons(b, r, from, to, side);
    let last = -1e9;
    for (const { from, side } of all) if (from - last > 230) {
      b.about(side > 0 ? 'bend-right' : 'bend-left', r, from - 75, 1);
      last = from;
    }
    last = 1e9;
    for (const { to, side } of [...all].reverse()) if (last - to > 230) {
      b.about(side > 0 ? 'bend-left' : 'bend-right', r, to + 75, -1);
      last = to;
    }
  }
  // The smaller road gives way.
  for (const m of roads.meetings) {
    if (!(m.b instanceof Road)) continue;
    for (const [r, s] of [[m.b, m.sb], [m.a, m.sa]] as const) {
      if (roads.planOf(r).quiet || (s > 1 && s < r.length - 1)) continue;
      const way = s < r.length / 2 ? -1 : 1;
      b.about('yield', r, s - way * 13, way);
      break;
    }
  }
  land.plan.dress?.(b);
  return b.list;
}

const made = new WeakMap<Land, Props>();
/** What stands beside the roads of a land. The first call puts it up. */
export function propsOf(land: Land): Props {
  let p = made.get(land);
  if (!p) made.set(land, (p = new Props(build(land))));
  return p;
}

/** Lamps on the light at the start: this many are red, or 9 for go. */
export const GO = 9;

/** Boards, bales and tape that come with a stage. */
export function stageProps(land: Land, stage: Stage): Props {
  const { way, start, finish } = stage;
  const out: Prop[] = [];
  const own = propsOf(land);
  const open = (x: number, z: number, r: number) =>
    land.toHouse(x, z) > r && !land.treesNear(x, z, r) && own.posts.every((p) => Math.hypot(p.x - x, p.z - z) > r + p.r) && own.list.every((p) => p.kind !== 'garland' || Math.hypot(p.x - x, p.z - z) > r + 1);
  const put = (kind: PropKind, s: number, side: number, d: number, more: { along?: number; r?: number; sink?: number; twist?: number; power?: number } = {}) => {
    const p = beside(way, s, side, d);
    if (!open(p.x, p.z, more.r ?? 0.4)) return false;
    const [fx, fz] = more.along ? [-p.tx * more.along - p.rx * 0.15, -p.tz * more.along - p.rz * 0.15] : [-p.rx, -p.rz];
    out.push({ kind, x: p.x, y: snowAt(land, p.x, p.z) - (more.sink ?? 0.1), z: p.z, turn: towards(fx, fz) + (more.twist ?? 0), power: more.power ?? 1, dice: (s * 0.173) % 1 });
    return true;
  };
  const both = (kind: PropKind, s: number) => {
    for (const side of [1, -1]) if (![0, 3, -3, 6].some((o) => put(kind, s + o, side, HALF_WIDTH + 1.35, { along: 1 }))) continue;
  };
  // The start: boards, the light right beside the car, a tent for the timekeepers, tape on both sides.
  both('start', start + 1);
  put('light', start + 5.2, 1, HALF_WIDTH + 0.35, { along: 1, power: 5, sink: 0.05, r: 0.2 });
  for (const s of [start - 2, start - 7, start + 9, start + 14]) if (put('tent', s, -1, HALF_WIDTH + 3.9, { r: 2.2, sink: 0.2 }) || put('tent', s, 1, HALF_WIDTH + 3.9, { r: 2.2, sink: 0.2 })) break;
  both('warn', finish - 100);
  both('finish', finish);
  both('stop', way.length - 14);
  const line = (from: number, n: number, side: number) => {
    for (let i = 0; i < n; i++) {
      const p = beside(way, from + 1.5 + i * 3, side, HALF_WIDTH + 1.7);
      if (!open(p.x, p.z, 0.3) || (land.roads.lane(p.x, p.z)?.u ?? 9) < HALF_WIDTH + 1) continue;
      const turn = towards(-p.rx, -p.rz);
      const along = Math.sign(Math.cos(turn) * p.tx - Math.sin(turn) * p.tz) || 1;
      const [a, c] = [-1.5, 1.5].map((e) => snowAt(land, p.x + p.tx * e, p.z + p.tz * e)) as [number, number];
      out.push({ kind: 'tape', x: p.x, y: (a + c) / 2 - 0.05, z: p.z, turn, lean: [((c - a) / 3) * along, 0], dice: (i * 0.31) % 1 });
    }
  };
  for (const side of [1, -1]) {
    line(start + 8, 8, side);
    line(finish - 24, 14, side);
  }
  // Where it leaves one road for another: an arrow ahead, bales round the corner, and tape over the way it does not take.
  for (const { at, side } of stage.corners) {
    const arrow = side > 0 ? 'arrow-right' : 'arrow-left';
    put(arrow, at - 42, side, HALF_WIDTH + 1.5, { along: 1 });
    const p = way.at(at - 14);
    // Straight on, over the road that is not taken.
    const x = way.at(at);
    for (let i = -2; i <= 2; i++) {
      const [bx, bz] = [x.x + p.tx * 13 - p.tz * i * 1.35, x.z + p.tz * 13 + p.tx * i * 1.35];
      const lane = land.roads.lane(bx, bz);
      const way2 = way.locate(bx, bz, Math.round(at / way.step), 60);
      if (!lane || lane.u > HALF_WIDTH + 0.4 || Math.abs(way2.d) < HALF_WIDTH + 1.4) continue;
      out.push({ kind: 'straw', x: bx, y: snowAt(land, bx, bz) - 0.02, z: bz, turn: towards(-p.tx, -p.tz) + (((i * 7) % 3) - 1) * 0.09, dice: (i + 3) * 0.17 });
    }
    // Two on the inside, so that nobody cuts across the bank.
    for (const o of [-9, -7.4]) put('straw', at + o, side, HALF_WIDTH + 0.55, { r: 0.2, sink: 0.12, twist: 0.1 * o });
  }
  return new Props(out);
}
