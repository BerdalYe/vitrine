import { BIRCH_FLOATS, plantBirches } from './birch';
import { rng } from '../math/rng';
import { clamp, lerp, smooth, type Vec3 } from '../math/vec';
import { fbm, noise2, ridges } from './noise';
import type { Lake, LandPlan } from './landplan';
import { Place } from './real';
import { DEEP_SNOW, Road, roadProfile } from './road';
import { Roads } from './roads';
import { plantPines } from './pine';
import { lampPosts, POST_FLOATS } from './street';
import { corners, HOUSES, outside, settle, type House } from './town';

/** The land is a square of this many samples, this many metres apart, centred on the origin. */
export const GRID = 1280;
export const STEP = 2.5;
export const SIZE = GRID * STEP;
/** Trees are kept in square cells of this size, so that whole cells can be skipped. */
export const CELL = 64;
export const CELLS = SIZE / CELL;
const ROAD_REACH = 34;
const FAR = 128;

export interface TreeKind {
  height: number;
}
/** x, y, z, size, turn (radians), kind, tint (0..1), random (0..1). */
export const TREE_FLOATS = 8;
/** x, y, z, half width, height, strip, tint, random. */
export const STAND_FLOATS = 8;

/** The usual hills. */
const HILLS = { high: 13, rise: 30, wide: 330 };
/** Metres to the shore where there is no water anywhere. */
const DRY = 4000;

/** A land in winter as its plan wants it: hills and frozen lakes, roads with their banks, houses, lamps and every single tree. */
export class Land {
  readonly roads: Roads;
  /** The main road through the valley. */
  readonly road: Road;
  /** Ground height without snow, metres. */
  readonly height = new Float32Array(GRID * GRID);
  /** Slope across x and z, signed distance from the road (clamped to 40), and share of open sky above. */
  readonly info = new Float32Array(GRID * GRID * 4);
  trees!: Float32Array;
  /** First tree of each cell, plus the end. */
  readonly treeCells = new Uint32Array(CELLS * CELLS + 1);
  /** Groups of trees that stand in for single ones far away. */
  stands!: Float32Array;
  readonly standCells = new Uint32Array(CELLS * CELLS + 1);
  /** Bare birches and scrub near the road: BIRCH_FLOATS numbers each. */
  birches!: Float32Array<ArrayBuffer>;
  /** Tall pines near the road: TREE_FLOATS numbers each. */
  pines!: Float32Array<ArrayBuffer>;
  /** Street lamps: POST_FLOATS numbers each. */
  posts!: Float32Array<ArrayBuffer>;
  /** Every building. */
  houses: House[] = [];
  /** Lowest and highest ground in each cell. */
  readonly cellHeights = new Float32Array(CELLS * CELLS * 2);
  readonly canopy = new Float32Array(GRID * GRID);
  private readonly coarse = new Float32Array(FAR * FAR);
  /** Houses in and around squares of 16 metres. */
  private readonly plots = new Map<number, House[]>();

  /** Where the haze lies: at the lakes, or a little below the lowest road in the mountains. */
  low = 0;

  readonly seed: number;
  /** The lakes, with what is worked out once: the way they lie, and how far out their shore can be. */
  private readonly water: (Lake & { cos: number; sin: number; most: number })[];

  /** Where the land lies in the world, if it does. */
  readonly place: Place | null;

  constructor(readonly plan: LandPlan, slowly = false) {
    this.seed = plan.seed;
    this.place = plan.real ? new Place(plan.real, plan.seed) : null;
    this.water = plan.lakes.map((l) => ({ ...l, cos: Math.cos(l.turn), sin: Math.sin(l.turn), most: 393 * Math.max(l.long, l.wide) }));
    this.roads = new Roads(plan.roads, plan.yards);
    this.road = this.roads.list[0]!;
    if (!slowly) for (const _ of this.making());
  }
  /** The same with pauses in between, so that a page can go on showing something. `progress` hears how much of it is done, 0 to 1. */
  static async slowly(plan: LandPlan, progress: (share: number) => void, pause: () => Promise<unknown>): Promise<Land> {
    const land = new Land(plan, true);
    for (const share of land.making()) {
      progress(share);
      await pause();
    }
    return land;
  }

  /** Makes it, step by step. */
  private *making(): Generator<number, void, undefined> {
    yield* this.shape();
    this.houses = settle(this);
    yield 0.5;
    this.ease();
    yield 0.62;
    // Each stands on the highest corner's ground; the foundation reaches down on the other side.
    for (const h of this.houses) h.y = Math.max(...corners(h).map(([x, z]) => this.ground(x, z)));
    for (const h of this.houses)
      for (let i = -3; i <= 3; i++)
        for (let j = -3; j <= 3; j++) {
          const k = tile(h.x + i * 16, h.z + j * 16);
          (this.plots.get(k) ?? this.plots.set(k, []).get(k)!).push(h);
        }
    this.trees = this.plant();
    yield 0.8;
    this.stands = this.group();
    yield 0.86;
    this.finish();
    yield 0.95;
    this.birches = plantBirches(this);
    this.posts = lampPosts(this);
    this.pines = plantPines(this);
    if (this.place) this.low = Math.max(0, Math.min(...this.roads.list.map((r) => r.y.reduce((a, b) => Math.min(a, b)))) - 30);
    yield 1;
  }

  /** Distance to the shore: below 0 on a lake. Who does not care how far it is beyond `most` metres is told so much sooner; the answer is then `most` or more. */
  shore(x: number, z: number, most = DRY): number {
    if (this.place) return this.place.shore(x, z);
    let shore = most;
    for (const w of this.water) {
      const px = x - w.x;
      const pz = z - w.z;
      const reach = Math.max(shore + w.most, 0);
      if (px * px + pz * pz > reach * reach) continue;
      const far = Math.hypot(px, pz);
      const [u, v] = [(px * w.cos + pz * w.sin) / w.long, (pz * w.cos - px * w.sin) / w.wide];
      const away = Math.hypot(u, v);
      shore = Math.min(shore, away < 1 ? -200 : far * (1 - shoreRadius(Math.atan2(v, u) + (w.bays ?? 0)) / away));
    }
    for (const i of this.plan.islands ?? []) {
      const a = Math.atan2(z - i.z, x - i.x);
      shore = Math.max(shore, i.r * (1 + 0.2 * Math.sin(a * 2 + 1) + 0.12 * Math.sin(a * 5)) - Math.hypot(x - i.x, z - i.z));
    }
    return shore;
  }

  /** Height of the land before anyone built a road. */
  private wild(x: number, z: number): number {
    return this.shored(this.hills(x, z), x, z);
  }
  /** Its small hills and the shore, on top of the large shapes. */
  private shored(large: number, x: number, z: number): number {
    const shore = this.shore(x, z);
    if (shore < -6) return 0;
    const small = smooth(-6, 260, shore) * 2.4 * fbm(x / 46, z / 46, this.seed + 40, 3);
    if (this.place?.dry) return large + small;
    return Math.max((large + small) * smooth(-6, 60, shore) ** 0.6, 1.6 * smooth(-6, 10, shore));
  }
  /** The large shapes: hills, mountains, the shelf of a town. */
  private hills(x: number, z: number): number {
    if (this.place) return this.place.ground(x, z);
    const shore = this.shore(x, z);
    const { seed, plan } = this;
    const { high, rise: much, wide } = plan.hills ?? HILLS;
    const inland = smooth(-6, 260, shore);
    let h = inland * (high + much * fbm(x / wide, z / wide, seed + 20, 4, 0.45));
    const rise = smooth(330, 900, shore);
    if (rise > 0) h += rise * (22 + 62 * fbm(x / 520, z / 520, seed + 60, 3) + 16 * noise2(x / 150, z / 150, seed + 70));
    // A mountain: an even slope on its western side, long and gentle to the east, bare rock and snow on its crown.
    for (const f of plan.fells ?? []) {
      const [mx, mz] = [(x - f.x) / f.wide, (z - f.z) / f.deep];
      const m = Math.hypot(mx * (mx > 0 ? 0.92 : 1.15), mz);
      if (m >= 1.1) continue;
      const t = clamp((1.1 - m) / (f.flat === undefined ? 0.95 : 1.1 - f.flat));
      // One with a wide top has flanks that rise evenly, so that a road can climb them.
      const fell = f.flat === undefined ? t * t * (1.9 - 0.9 * t) : 0.6 * t + 0.4 * t * t * (3 - 2 * t);
      const crown = f.crown * smooth(0.42, 0, Math.hypot(mx * 1.7 + 0.25, mz * 1.6 + 0.22));
      h = lerp(h, f.high + 26 * fbm(x / 210, z / 210, seed + 65, 4) * (0.4 + fell) + crown, fell);
    }
    // A town lies on a shelf that leans towards the lake.
    const { town } = plan;
    const t = town ? Math.hypot(x - town.x, z - town.z) : Infinity;
    if (town && t < town.reach * 1.5) {
      const shelf = town.high + 0.045 * (x - town.x) - 0.03 * (z - town.z) + 2.2 * noise2(x / 120, z / 120, seed + 66);
      h = lerp(shelf, h, smooth(town.reach * 0.55, town.reach * 1.5, t));
    }
    // Hills all round, so that nobody sees where the land ends.
    const edge = Math.max(Math.abs(x), Math.abs(z));
    if (edge > 1190) h += 85 * smooth(1240, 1590, edge + 60 * noise2(x / 300, z / 300, seed + 67));
    return h;
  }
  /** Heights of the whole land. The large shapes are worked out at every fourth place only and drawn as a smooth sheet between. */
  private *raise(): Generator<number, void, undefined> {
    const { height } = this;
    const [EVERY, n] = [4, GRID / 4 + 3];
    const large = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) large[j * n + i] = this.hills(gx((i - 1) * EVERY), gx((j - 1) * EVERY));
    yield 0.05;
    const weights = Array.from({ length: EVERY }, (_, k) => {
      const f = k / EVERY;
      return [0.5 * f * (-1 + f * (2 - f)), 1 + 0.5 * f * f * (-5 + 3 * f), 0.5 * f * (1 + f * (4 - 3 * f)), 0.5 * f * f * (f - 1)];
    });
    const row = new Float32Array(n);
    for (let j = 0; j < GRID; j++) {
      const [a, b, c, d] = weights[j % EVERY] as [number, number, number, number];
      const o = Math.floor(j / EVERY) * n;
      for (let i = 0; i < n; i++) row[i] = a * large[o + i]! + b * large[o + n + i]! + c * large[o + 2 * n + i]! + d * large[Math.min(o + 3 * n, n * n - n) + i]!;
      for (let i = 0; i < GRID; i++) {
        const [e, f, g, h] = weights[i % EVERY] as [number, number, number, number];
        const k = Math.floor(i / EVERY);
        height[j * GRID + i] = this.shored(e * row[k]! + f * row[k + 1]! + g * row[k + 2]! + h * row[Math.min(k + 3, n - 1)]!, gx(i), gx(j));
      }
      if (j % 128 === 127) yield 0.05 + (0.2 * j) / GRID;
    }
  }

  private *shape(): Generator<number, void, undefined> {
    const { roads, height } = this;
    for (const road of roads.list) this.level(road);

    const n = GRID * GRID;
    yield* this.raise();

    // Every sample near a road learns which piece of road is nearest, and how high the roads around it are.
    const near = new Float32Array(n).fill(Infinity);
    const whose = new Int8Array(n).fill(-1);
    const piece = new Int32Array(n);
    const [sum, weight] = [new Float64Array(n), new Float64Array(n)];
    const R = Math.ceil(ROAD_REACH / STEP) + 1;
    roads.list.forEach((road, r) => {
      for (let k = 0; k < road.count; k++) {
        const ci = Math.round(toGrid(road.x[k]!));
        const cj = Math.round(toGrid(road.z[k]!));
        for (let j = Math.max(0, cj - R); j <= Math.min(GRID - 1, cj + R); j++)
          for (let i = Math.max(0, ci - R); i <= Math.min(GRID - 1, ci + R); i++) {
            const q = (gx(i) - road.x[k]!) ** 2 + (gx(j) - road.z[k]!) ** 2;
            const at = j * GRID + i;
            // What is close counts for much more. So a slope between two roads joins them, and where they meet they are level.
            const w = 1 / (q + 3) ** 3;
            sum[at]! += w * road.y[k]!;
            weight[at]! += w;
            if (q < near[at]!) {
              near[at] = q;
              whose[at] = r;
              piece[at] = k;
            }
          }
      }
    });
    yield 0.33;
    for (let at = 0; at < n; at++) {
      const r = whose[at]!;
      let d = 40;
      if (r >= 0) {
        const p = roads.list[r]!.project(gx(at % GRID), gx(Math.floor(at / GRID)), piece[at]!);
        const u = Math.sqrt(near[at]!);
        // Past the end of a road only the distance counts.
        d = Math.min(Math.max(Math.abs(p.d), Math.abs(p.d) < u - 1 ? u : 0), 40);
        height[at] = lerp(sum[at]! / weight[at]!, height[at]!, smooth(6, ROAD_REACH, d) ** 0.8);
      }
      this.info[at * 4 + 2] = d;
    }
    for (const y of roads.yards) this.flatten(y.x, y.z, y.r + (y.level ?? 3), y.r + (y.level ?? 3) + (y.level ? 45 : 19));
    yield 0.4;
    for (let at = 0; at < FAR * FAR; at++) {
      const x = ((at % FAR) / FAR - 0.5) * SIZE;
      const z = (Math.floor(at / FAR) / FAR - 0.5) * SIZE;
      let best = Infinity;
      for (const road of roads.list) for (let i = 0; i < road.count; i += 16) best = Math.min(best, (road.x[i]! - x) ** 2 + (road.z[i]! - z) ** 2);
      this.coarse[at] = Math.sqrt(best);
    }
    roads.list.forEach((road, r) => {
      const share = roads.bankShare(road);
      for (let i = 0; i < road.count; i++) {
        const s = i * road.step;
        const wobble = (k: number) => share * (0.86 + 0.42 * noise2(s / 9, k + 13 * r, this.seed + 90) + 0.3 * noise2(s / 41, k + 1 + 13 * r, this.seed + 91));
        road.bankLeft[i] = wobble(1.5);
        road.bankRight[i] = wobble(7.5);
      }
    });
    if (this.plan.landings) this.open();
  }

  /** Makes a round place level with the road beside it. */
  private flatten(x: number, z: number, r: number, end: number): void {
    const near = this.roads.nearest(x, z);
    if (!near) return;
    const y = near.road.sample(near.road.y, near.s);
    const R = Math.ceil(end / STEP);
    const [ci, cj] = [Math.round(toGrid(x)), Math.round(toGrid(z))];
    for (let j = cj - R; j <= cj + R; j++)
      for (let i = ci - R; i <= ci + R; i++) {
        const at = j * GRID + i;
        // The road itself keeps its own height.
        const road = smooth(3, 8, this.info[at * 4 + 2]!);
        this.height[at] = lerp(this.height[at]!, y, smooth(end, r, Math.hypot(gx(i) - x, gx(j) - z)) * road);
      }
  }

  /** Levels the ground for a house, as its builders did: dug off on the upper side, filled up on the lower one. */
  terrace(h: Pick<House, 'kind' | 'x' | 'z' | 'turn'>): void {
    const high = corners(h).map(([x, z]) => this.ground(x, z));
    const y = (Math.min(...high) + Math.max(...high)) / 2;
    const [level, end] = [2, 12];
    const R = Math.ceil((Math.hypot(...HOUSES[h.kind]) / 2 + end) / STEP) + 1;
    const [ci, cj] = [Math.round(toGrid(h.x)), Math.round(toGrid(h.z))];
    for (let j = Math.max(0, cj - R); j <= Math.min(GRID - 1, cj + R); j++)
      for (let i = Math.max(0, ci - R); i <= Math.min(GRID - 1, ci + R); i++) {
        const near = smooth(end, level, outside(h, gx(i), gx(j)));
        if (near <= 0) continue;
        const at = j * GRID + i;
        this.height[at] = lerp(this.height[at]!, y, near * smooth(3.5, 7.5, this.info[at * 4 + 2]!));
      }
  }

  /** Beside roads, yards and houses nothing is steeper than snow can lie: slopes are cut back or filled up until they meet the hill. */
  private ease(): void {
    const { height, info } = this;
    // The highest and lowest the ground may be, spread outwards from everything that stays as it is.
    const [cap, floor] = [new Float32Array(GRID * GRID).fill(1e6), new Float32Array(GRID * GRID).fill(-1e6)];
    const keep = (at: number) => { cap[at] = floor[at] = height[at]!; };
    for (let at = 0; at < GRID * GRID; at++) if (info[at * 4 + 2]! < 7) keep(at);
    const round = (x: number, z: number, r: number, is: (px: number, pz: number) => boolean) => {
      for (let j = Math.ceil(toGrid(z - r)); j <= toGrid(z + r); j++) for (let i = Math.ceil(toGrid(x - r)); i <= toGrid(x + r); i++) if (is(gx(i), gx(j))) keep(j * GRID + i);
    };
    for (const y of this.roads.yards) round(y.x, y.z, y.r + 2, (x, z) => Math.hypot(x - y.x, z - y.z) < y.r + 2);
    for (const h of this.houses) round(h.x, h.z, Math.hypot(...HOUSES[h.kind]) / 2 + 3, (x, z) => outside(h, x, z) < 2.5);
    // Up to 34 to 42 degrees, not the same everywhere. In real mountains the hill itself is as steep as that, and a road is cut into it more steeply.
    const usual = this.place ? 1.12 : 0.78;
    const steep = (at: number) => usual + 0.16 * noise2((at % GRID) / 11, Math.floor(at / GRID) / 11, this.seed + 120);
    const spread = (at: number, from: readonly (readonly [number, number])[], rise: number) => {
      for (const [o, far] of from) {
        const [a, b] = [cap[at + o]! + rise * far, floor[at + o]! - rise * far];
        if (a < cap[at]!) cap[at] = a;
        if (b > floor[at]!) floor[at] = b;
      }
    };
    const [side, across] = [STEP, STEP * Math.SQRT2];
    const [back, on] = [[[-1, side], [-GRID, side], [-GRID - 1, across], [-GRID + 1, across]], [[1, side], [GRID, side], [GRID + 1, across], [GRID - 1, across]]] as const;
    // Farther from any road than this the hills are gentle by themselves.
    const by = GRID / FAR;
    const reach = this.place ? 230 : 130;
    const away = (i: number, j: number) => this.coarse[Math.floor(j / by) * FAR + Math.floor(i / by)]! > reach;
    for (let j = 1; j < GRID - 1; j++) for (let i = 1; i < GRID - 1; i++) if (!away(i, j)) spread(j * GRID + i, back, steep(j * GRID + i));
    for (let j = GRID - 2; j > 0; j--) for (let i = GRID - 2; i > 0; i--) if (!away(i, j)) spread(j * GRID + i, on, steep(j * GRID + i));
    // Its edges are round where a slope runs out into the hill.
    const less = (a: number, b: number, k: number) => { const q = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - q * q * k * 0.25; };
    for (let at = 0; at < GRID * GRID; at++) {
      const [a, b, h] = [cap[at]!, floor[at]!, height[at]!];
      // On the ice, and where nothing had to change, it stays.
      if (a === b || a > 1e5 || (h < a - 4 && h > b + 4) || this.shore(gx(at % GRID), gx(Math.floor(at / GRID))) < 4) continue;
      // Between two roads close together and far apart in height nothing fits both.
      height[at] = a < b ? (a + b) / 2 : -less(-less(h, a, Math.min(4, a - b)), -b, Math.min(4, a - b));
    }
  }

  /** Height of a road's bed: it follows the land, but only as steeply as a road would, and starts and ends level with others. */
  private level(road: Road): void {
    const m = road.count;
    const plan = this.roads.planOf(road);
    let y = Float32Array.from({ length: m }, (_, i) => {
      const [x, z] = [road.x[i]!, road.z[i]!];
      return Math.max(this.wild(x, z), 1.5 * smooth(-4, 14, this.shore(x, z)));
    });
    const pins: [number, number][] = [];
    {
      for (const q of this.roads.meetings) {
        const other = q.b instanceof Road ? (q.b === road ? q.a : q.a === road ? q.b : null) : null;
        // Those built before this one are already level.
        if (!other || this.roads.list.indexOf(other) > this.roads.list.indexOf(road)) continue;
        const [mine, theirs] = q.b === road ? [q.sb, q.sa] : [q.sa, q.sb];
        pins.push([Math.round(mine / road.step), other.sample(other.y, theirs)]);
      }
      y = eased(y, road, pins, plan.steep ?? STEEP);
    }
    for (const reach of plan.soft ?? [24, 18, 12]) {
      const out = new Float32Array(m);
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += y[road.index(k)]!;
      for (let i = 0; i < m; i++) {
        out[i] = sum / (reach * 2 + 1);
        sum += y[road.index(i + reach + 1)]! - y[road.index(i - reach)]!;
      }
      y = out;
    }
    // Small crests that make a fast car light on its wheels.
    const r = this.roads.list.indexOf(road);
    const calm = (this.roads.bankShare(road) < 1 ? 0.25 : 1) * (plan.crests ?? 1);
    for (let i = 0; i < m; i++) {
      const s = (i * road.step) / 51;
      y[i]! += calm * (0.42 * noise2(s, 3.7 + 11 * r, this.seed + 80) + 0.12 * noise2(s * 4.33, 9.1 + 11 * r, this.seed + 81));
      // The land rolls, but no lake does.
      if (plan.rolls) y[i]! += plan.rolls * smooth(-20, 12, this.shore(road.x[i]!, road.z[i]!)) * noise2(s * 0.43, 5.3 + 11 * r, this.seed + 82);
    }
    // Those that the builders left in, or put there: up like a ramp, and away from under the wheels.
    for (const { at, high } of plan.jumps ?? []) {
      const lip = Math.round(road.locate(...at).s / road.step);
      for (let o = -JUMP; o <= JUMP; o++) if (lip + o >= 0 && lip + o < m) y[lip + o]! += high * (1 - Math.hypot(Math.abs(o) * road.step, 2) / Math.hypot(JUMP, 2)) ** 2;
    }
    for (const [k, high] of pins) {
      const miss = high - y[Math.min(k, m - 1)]!;
      for (let o = -70; o <= 70; o++) {
        const i = k + o;
        if (road.closed || (i >= 0 && i < m)) y[road.index(i)]! += miss * smooth(70, 8, Math.abs(o));
      }
    }
    road.y.set(y);
  }

  private open(): void {
    const { road } = this;
    const m = road.count;
    // Openings where a car can leave the road for the lake, or for a glade.
    for (const s0 of this.gates()) {
      for (let o = -26; o <= 26; o++) {
        const i = (Math.round(s0) + o + m) % m;
        const open = smooth(16, 26, Math.abs(o));
        for (const [bank, side] of [[road.bankLeft, -1], [road.bankRight, 1]] as const) {
          const x = road.x[i]! - road.tz[i]! * side * 30;
          const z = road.z[i]! + road.tx[i]! * side * 30;
          if (this.shore(x, z) < this.shore(road.x[i]!, road.z[i]!)) bank[i]! *= open;
        }
      }
    }
  }

  /** Places where the main road runs close to the shore: distances along it. Elsewhere one gets onto the lake by the ice road. */
  gates(): number[] {
    const { road } = this;
    const list: { s: number; q: number }[] = [];
    for (let i = 40; i < road.count - 40; i += 10) list.push({ s: i, q: this.shore(road.x[i]!, road.z[i]!) });
    list.sort((a, b) => a.q - b.q);
    const out: number[] = [];
    for (const { s, q } of list) if (q < 90 && out.every((o) => Math.abs(o - s) > 180)) out.push(s);
    return out;
  }

  /** How much forest stands around here, 0..1: what a sound comes back from. */
  woods(x: number, z: number): number {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      const [a, r] = [(i * Math.PI) / 6, i % 2 ? 16 : 34];
      const [px, pz] = [x + r * Math.cos(a), z + r * Math.sin(a)];
      sum += Math.min(1, 2 * this.density(px, pz, this.roadDistance(px, pz)));
    }
    // Beside a road through the thick of it a third of the places are wood.
    return smooth(0.02, 0.34, sum / 12);
  }
  /** How thickly trees stand here, 0..1. */
  density(x: number, z: number, d: number): number {
    const shore = this.shore(x, z);
    if (shore < 5) return 0;
    let bare = 1;
    for (const f of this.plan.fields ?? []) {
      const away = Math.hypot(x - f.x, z - f.z);
      if (away < f.r + 30) bare *= smooth(f.r - 14, f.r + 10, away + 26 * noise2(x / 60, z / 60, this.seed + 102));
    }
    if (this.place) bare *= smooth(-8, 12, this.place.wood(x, z) + 12 * noise2(x / 40, z / 40, this.seed + 102));
    if (bare < 0.01) return 0;
    // People keep the ground around their houses open, but for a tree or two.
    const wall = this.toHouse(x, z);
    if (wall < 4.5) return 0;
    bare *= lerp(0.1, 1, smooth(9, 30, wall));
    const n = noise2(x / 21, z / 21, this.seed + 100);
    const { dense = 0, line } = this.plan.woods ?? {};
    // On a mountain they give up one after the other.
    if (line) bare *= smooth(line[1], line[0], this.ground(x, z) + 14 * n);
    const glade = smooth(-0.16, 0.06, noise2(x / 118, z / 118, this.seed + 101) + n * 0.22 + 0.1 * smooth(60, 200, shore) + dense);
    const verge = smooth(6.4 + n * 3.2, 9.4 + n * 5, Math.abs(d));
    return bare * verge * glade * smooth(5, 16 + n * 8, shore) * (0.56 + n * 0.5);
  }

  private plant(): Float32Array {
    const rnd = rng(this.seed + 5);
    const cells: number[][] = Array.from({ length: CELLS * CELLS }, () => []);
    const spacing = 3.9;
    const n = Math.floor(SIZE / spacing);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = (i + rnd()) * spacing - SIZE / 2;
        const z = (j + rnd()) * spacing - SIZE / 2;
        const [r1, r2, r3, r4, r5] = [rnd(), rnd(), rnd(), rnd(), rnd()];
        // Single trees are only ever drawn within a few hundred metres of the road.
        const reach = Math.abs(this.fromRoad(x, z));
        if (reach >= 210) continue;
        const d = this.roadDistance(x, z);
        if (r1 >= this.density(x, z, d) || !this.free(x, z, 3)) continue;
        const edge = 1 - smooth(9, 24, d);
        const kind = r2 < 0.1 + edge * 0.22 ? 3 : r2 < 0.36 + edge * 0.16 ? 2 : r2 < 0.7 ? 0 : 1;
        const size = lerp(0.62, 1.12, r3 ** 0.8) * (1 + 0.18 * noise2(x / 60, z / 60, this.seed + 110));
        const cell = Math.floor((z + SIZE / 2) / CELL) * CELLS + Math.floor((x + SIZE / 2) / CELL);
        cells[cell]!.push(x, this.ground(x, z) + this.snow(x, z) - 0.12, z, size, r4 * Math.PI * 2, kind, r5, rnd());
      }
    return pack(cells, this.treeCells, TREE_FLOATS);
  }

  private group(): Float32Array {
    const rnd = rng(this.seed + 6);
    const cells: number[][] = Array.from({ length: CELLS * CELLS }, () => []);
    for (let c = 0; c < cells.length; c++) {
      const x0 = (c % CELLS) * CELL - SIZE / 2;
      const z0 = Math.floor(c / CELLS) * CELL - SIZE / 2;
      for (let k = 0; k < 15; k++) {
        const x = x0 + rnd() * CELL;
        const z = z0 + rnd() * CELL;
        const half = 13 + rnd() * 7;
        const strip = Math.floor(rnd() * 16);
        const [tint, r] = [rnd(), rnd()];
        let p = 0;
        for (const [dx, dz] of [[0, 0], [half, 0], [-half, 0], [0, half], [0, -half]] as const)
          p += this.density(x + dx, z + dz, this.roadDistance(x + dx, z + dz)) > 0.3 ? 0.2 : 0;
        if (p < 0.75) continue;
        const h = 17 + 5 * noise2(x / 90, z / 90, this.seed + 120) + 3 * rnd();
        cells[c]!.push(x, this.ground(x, z) + 0.1, z, half, h, strip, tint, r);
      }
    }
    return pack(cells, this.standCells, STAND_FLOATS);
  }

  /** Rough distance from the road for anywhere on the land, from the ring the road follows. */
  private fromRoad(x: number, z: number): number {
    const d = this.roadDistance(x, z);
    if (d < 39) return d;
    const i = clamp(Math.round((x / SIZE + 0.5) * FAR), 0, FAR - 1);
    const j = clamp(Math.round((z / SIZE + 0.5) * FAR), 0, FAR - 1);
    return this.coarse[j * FAR + i]!;
  }

  private finish(): void {
    const { height, info, trees, canopy } = this;
    const shade = new Float32Array(GRID * GRID);
    const heights = [15, 17.5, 10, 5.2];
    for (let t = 0; t < trees.length; t += TREE_FLOATS) {
      const [x, y, z, size, , kind] = trees.subarray(t, t + 6) as unknown as [number, number, number, number, number, number];
      const h = heights[kind]! * size;
      const [ci, cj] = [toGrid(x), toGrid(z)];
      const i0 = Math.round(ci);
      const j0 = Math.round(cj);
      for (let j = Math.max(0, j0 - 3); j <= Math.min(GRID - 1, j0 + 3); j++)
        for (let i = Math.max(0, i0 - 3); i <= Math.min(GRID - 1, i0 + 3); i++) {
          const q = Math.hypot(i - ci, j - cj) * STEP;
          const at = j * GRID + i;
          shade[at]! += (h / 15) * Math.exp(-((q / 3.6) ** 2)) * 0.62;
          const top = y + h * clamp(1 - q / (h * 0.16 + 1));
          if (q < h * 0.16 + 1) canopy[at] = Math.max(canopy[at]!, top);
        }
    }
    for (let t = 0; t < this.stands.length; t += STAND_FLOATS) {
      const [x, y, z, half, h] = this.stands.subarray(t, t + 5) as unknown as [number, number, number, number, number];
      if (this.fromRoad(x, z) < 200) continue;
      const i0 = Math.round(toGrid(x));
      const j0 = Math.round(toGrid(z));
      const r = Math.round(half / STEP);
      for (let j = Math.max(0, j0 - r); j <= Math.min(GRID - 1, j0 + r); j++)
        for (let i = Math.max(0, i0 - r); i <= Math.min(GRID - 1, i0 + r); i++) {
          const at = j * GRID + i;
          canopy[at] = Math.max(canopy[at]!, y + h * 0.72);
          shade[at] = Math.max(shade[at]!, 1.2);
        }
    }
    // Houses hide the sun as well.
    for (const h of this.houses) {
      const [ci, cj] = [toGrid(h.x), toGrid(h.z)];
      for (let j = Math.floor(cj) - 9; j <= cj + 9; j++)
        for (let i = Math.floor(ci) - 9; i <= ci + 9; i++) {
          if (outside(h, gx(i), gx(j)) > 0) continue;
          const at = j * GRID + i;
          canopy[at] = Math.max(canopy[at]!, h.y + (h.kind === 'church' ? 10 : 5.2));
        }
    }
    blur(shade);
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const at = j * GRID + i;
        const [l, r] = [j * GRID + Math.max(0, i - 1), j * GRID + Math.min(GRID - 1, i + 1)];
        const [u, d] = [Math.max(0, j - 1) * GRID + i, Math.min(GRID - 1, j + 1) * GRID + i];
        info[at * 4] = (height[r]! - height[l]!) / (2 * STEP);
        info[at * 4 + 1] = (height[d]! - height[u]!) / (2 * STEP);
        info[at * 4 + 3] = Math.exp(-shade[at]!);
      }
    for (let c = 0; c < CELLS * CELLS; c++) {
      let lo = Infinity;
      let hi = -Infinity;
      const n = CELL / STEP;
      for (let j = 0; j <= n; j += 2)
        for (let i = 0; i <= n; i += 2) {
          const h = height[Math.min(GRID - 1, Math.floor(Math.floor(c / CELLS) * n) + j) * GRID + Math.min(GRID - 1, Math.floor((c % CELLS) * n) + i)]!;
          lo = Math.min(lo, h);
          hi = Math.max(hi, h);
        }
      this.cellHeights[c * 2] = lo;
      this.cellHeights[c * 2 + 1] = hi;
    }
  }

  /**
   * For every place, the height below which the sun is hidden by hills or trees, and how far away the edge
   * is that hides it (the farther, the softer its shadow). `sun` points towards the sun.
   */
  sunMap(sun: Vec3): Float32Array {
    const work = this.shading(sun);
    let r = work.next();
    while (!r.done) r = work.next();
    return r.value;
  }
  /** The same, some rows at a time. */
  *shading(sun: Vec3): Generator<undefined, Float32Array, unknown> {
    const out = new Float32Array(GRID * GRID * 2);
    const flat = Math.hypot(sun[0], sun[2]);
    if (flat < 0.05) return out.fill(-1000);
    // March from the sunny side, one line at a time, reading the line before.
    const wide = Math.abs(sun[0]) >= Math.abs(sun[2]);
    const [major, minor] = wide ? [sun[0], sun[2]] : [sun[2], sun[0]];
    const lean = minor / Math.abs(major);
    const stride = Math.hypot(1, lean) * STEP;
    const sink = (sun[1] / flat) * stride;
    const tops = this.tops(wide);
    yield;
    // Heights along a line, then how far away their edges are.
    let last = new Float32Array(GRID).fill(-1000);
    let line = new Float32Array(GRID);
    let lastFar = new Float32Array(GRID);
    let lineFar = new Float32Array(GRID);
    // Finished lines wait until there are some of them: writing across the map one by one is slow.
    const AT_ONCE = 16;
    const some = new Float32Array(GRID * AT_ONCE * 2);
    for (let k = 0; k < GRID; k++) {
      const a = major > 0 ? GRID - 1 - k : k;
      if (k > 0) {
        const before = (major > 0 ? a + 1 : a - 1) * GRID;
        for (let b = 0; b < GRID; b++) {
          let f = b + lean;
          f = f < 0 ? 0 : f > GRID - 1 ? GRID - 1 : f;
          let p = f | 0;
          if (p > GRID - 2) p = GRID - 2;
          const t = f - p;
          const carried = last[p]! + (last[p + 1]! - last[p]!) * t;
          const [low, high] = [tops[before + p]!, tops[before + p + 1]!];
          const own = low + (high - low) * t;
          const fresh = own > carried;
          line[b] = (fresh ? own : carried) - sink;
          lineFar[b] = (fresh ? 0 : lastFar[p]! + (lastFar[p + 1]! - lastFar[p]!) * t) + stride;
        }
        [last, line, lastFar, lineFar] = [line, last, lineFar, lastFar];
      }
      const slot = a % AT_ONCE;
      for (let b = 0, o = slot * 2; b < GRID; b++, o += AT_ONCE * 2) {
        some[o] = last[b]!;
        some[o + 1] = lastFar[b]!;
      }
      if (k % AT_ONCE < AT_ONCE - 1) continue;
      const first = a - slot;
      if (wide) for (let b = 0; b < GRID; b++) out.set(some.subarray(b * AT_ONCE * 2, (b + 1) * AT_ONCE * 2), (b * GRID + first) * 2);
      else
        for (let i = 0; i < AT_ONCE; i++)
          for (let b = 0, o = (first + i) * GRID * 2, from = i * 2; b < GRID; b++, o += 2, from += AT_ONCE * 2) {
            out[o] = some[from]!;
            out[o + 1] = some[from + 1]!;
          }
      yield;
    }
    return out;
  }
  private readonly topsOf: (Float32Array | null)[] = [null, null];
  /** Highest thing at every place, line by line in the direction asked for. Takes a moment the first time. */
  tops(wide: boolean): Float32Array {
    const have = this.topsOf[wide ? 1 : 0];
    if (have) return have;
    const out = new Float32Array(GRID * GRID);
    const { height, canopy } = this;
    for (let a = 0, i = 0; a < GRID; a++)
      for (let b = 0; b < GRID; b++, i++) {
        const at = wide ? b * GRID + a : i;
        out[i] = Math.max(height[at]! + DEEP_SNOW, canopy[at]!);
      }
    return (this.topsOf[wide ? 1 : 0] = out);
  }

  /** Metres from here to the nearest wall, up to some thirty. */
  toHouse(x: number, z: number): number {
    let d = 40;
    for (const h of this.plots.get(tile(x, z)) ?? []) d = Math.min(d, outside(h, x, z));
    return d;
  }
  /** True when a tree or one of the tall pines stands within `reach` metres. */
  treesNear(x: number, z: number, reach: number): boolean {
    const cell = (a: number) => clamp(Math.floor((a + SIZE / 2) / CELL), 0, CELLS - 1);
    // Thousands are asked, and nearly all stand far off: those are told by one side alone.
    const near = (a: Float32Array, o: number) => {
      const dx = a[o]! - x;
      if (dx >= reach || dx <= -reach) return false;
      const dz = a[o + 2]! - z;
      return dx * dx + dz * dz < reach * reach;
    };
    for (let j = cell(z - reach); j <= cell(z + reach); j++)
      for (let i = cell(x - reach); i <= cell(x + reach); i++) {
        const c = j * CELLS + i;
        for (let t = this.treeCells[c]!; t < this.treeCells[c + 1]!; t++) if (near(this.trees, t * TREE_FLOATS)) return true;
      }
    for (let t = 0; t < this.pines.length; t += TREE_FLOATS) if (near(this.pines, t)) return true;
    for (let t = 0; t < this.birches.length; t += BIRCH_FLOATS) if (near(this.birches, t)) return true;
    for (let t = 0; t < this.posts.length; t += POST_FLOATS) if (near(this.posts, t)) return true;
    return false;
  }
  /** True where nothing is built within `reach` metres, and nobody has cleared the snow to park or turn round. */
  free(x: number, z: number, reach: number): boolean {
    return this.toHouse(x, z) > reach && !this.roads.yards.some((y) => Math.hypot(x - y.x, z - y.z) < y.r + 1 + reach * 0.5);
  }
  /** True on the cleared ground of a yard. */
  inYard(x: number, z: number): boolean {
    return this.roads.yards.some((y) => Math.hypot(x - y.x, z - y.z) < y.r);
  }
  /** Houses with a wall within some twenty metres. */
  housesNear(x: number, z: number): readonly House[] {
    return this.plots.get(tile(x, z)) ?? NOBODY;
  }

  /** Ground height without snow. */
  ground(x: number, z: number): number {
    return bilinear(this.height, x, z);
  }

  /**
   * Distance from the middle of the nearest road, up to 40 m. It has no sign: between a place far to the left of a road and one
   * far to the right of another, or of none, a signed one would pass through nought, as if there were a road.
   */
  roadDistance(x: number, z: number): number {
    const fx = clamp(toGrid(x), 0, GRID - 1.001);
    const fz = clamp(toGrid(z), 0, GRID - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const g = (a: number, b: number) => this.info[((j + b) * GRID + i + a) * 4 + 2]!;
    return lerp(lerp(g(0, 0), g(1, 0), fx - i), lerp(g(0, 1), g(1, 1), fx - i), fz - j);
  }

  /** Depth of snow lying here. */
  snow(x: number, z: number): number {
    if (this.shore(x, z) < 0) return 0.06;
    const d = this.roadDistance(x, z);
    return d > 8 ? DEEP_SNOW : Math.max(0, roadProfile(d, 0));
  }

  /** Share of open sky above, 0..1. */
  openness(x: number, z: number): number {
    const i = clamp(Math.round(toGrid(x)), 0, GRID - 1);
    const j = clamp(Math.round(toGrid(z)), 0, GRID - 1);
    return this.info[(j * GRID + i) * 4 + 3]!;
  }
}

const NOBODY: readonly House[] = [];
const tile = (x: number, z: number): number => (Math.floor(x / 16) + 4096) * 8192 + Math.floor(z / 16) + 4096;

/** The steepest a road climbs, metres per metre. */
const STEEP = 0.092;
/** How far before and after its lip a jump begins and ends, metres. */
const JUMP = 40;
/** Heights that follow `want` as closely as a road can that is nowhere too steep and goes through the `pins`. */
function eased(want: Float32Array, road: Road, pins: [number, number][], steep: number): Float32Array<ArrayBuffer> {
  const m = want.length;
  const g = steep * road.step;
  const [low, high] = [want.slice(), want.slice()];
  for (const [k, y] of pins) low[Math.min(k, m - 1)] = high[Math.min(k, m - 1)] = y;
  // Twice round, for the sake of rings.
  for (let turn = 0; turn < 2; turn++) {
    for (let i = 1; i < m + (road.closed ? 1 : 0); i++) {
      low[i % m] = Math.min(low[i % m]!, low[i - 1]! + g);
      high[i % m] = Math.max(high[i % m]!, high[i - 1]! - g);
    }
    for (let i = m - 2; i >= (road.closed ? -1 : 0); i--) {
      const at = (i + m) % m;
      low[at] = Math.min(low[at]!, low[i + 1]! + g);
      high[at] = Math.max(high[at]!, high[i + 1]! - g);
    }
  }
  const y = Float32Array.from(low, (v, i) => (v + high[i]!) / 2);
  // No higher or lower than the way from each pin allows.
  for (const [k, at] of pins)
    for (let i = 0; i < m; i++) {
      const o = road.closed ? Math.min(Math.abs(i - k), m - Math.abs(i - k)) : Math.abs(i - k);
      y[i] = clamp(y[i]!, at - g * o, at + g * o);
    }
  return y;
}

const gx = (i: number): number => (i - GRID / 2) * STEP;
const toGrid = (x: number): number => x / STEP + GRID / 2;

export function bilinear(a: Float32Array, x: number, z: number): number {
  const fx = clamp(toGrid(x), 0, GRID - 1.001);
  const fz = clamp(toGrid(z), 0, GRID - 1.001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const at = j * GRID + i;
  return lerp(lerp(a[at]!, a[at + 1]!, fx - i), lerp(a[at + GRID]!, a[at + GRID + 1]!, fx - i), fz - j);
}

function pack(cells: number[][], starts: Uint32Array, floats: number): Float32Array {
  let n = 0;
  cells.forEach((c, i) => {
    starts[i] = n / floats;
    n += c.length;
  });
  starts[cells.length] = n / floats;
  const out = new Float32Array(n);
  cells.forEach((c, i) => out.set(c, starts[i]! * floats));
  return out;
}

function blur(a: Float32Array): void {
  const t = new Float32Array(a.length);
  for (const [src, dst, stride] of [[a, t, 1], [t, a, GRID]] as const)
    for (let i = GRID * 2; i < a.length - GRID * 2; i++)
      dst[i] = (src[i]! * 6 + 4 * (src[i - stride]! + src[i + stride]!) + src[i - 2 * stride]! + src[i + 2 * stride]!) / 16;
}

/** Distance of the shore from the middle of a lake, by direction. */
function shoreRadius(a: number): number {
  return 268 + 62 * Math.sin(a * 2 + 0.6) + 38 * Math.sin(a * 3 + 2.1) + 16 * Math.sin(a * 7 + 1) + 9 * Math.sin(a * 13);
}

export interface Ring {
  /** x, y, z, share of rock and snow above the trees (0..1). */
  points: Float32Array;
  around: number;
  out: number;
}

/** Mountains beyond the edge of the land, as rings of points going outwards. */
export function mountains(land: Land, around = 400, out = 26): Ring {
  const { seed, place } = land;
  const edge = SIZE / 2 - 3 * STEP;
  const [low, high] = land.plan.woods?.line ?? (place ? [1e4, 2e4] : [230, 420]);
  const points = new Float32Array((around + 1) * out * 4);
  for (let j = 0; j < out; j++)
    for (let i = 0; i <= around; i++) {
      const a = ((i % around) / around) * Math.PI * 2;
      const t = j / (out - 1);
      // A square ring where it joins the land, a round one far away.
      const q = edge - 12 + 7600 * t ** 1.9;
      const r = q * lerp(1 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))), 1, smooth(0, 0.6, t));
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const far = smooth(edge, 4600, q);
      const big = ridges(x / 2300, z / 2300, seed + 200, 6);
      const top = place ? place.skyline(x, z) : lerp(20, 60, far) + 45 * (1 + fbm(x / 600, z / 600, seed + 230, 3)) + far * 780 * big * (0.55 + 0.75 * noise2(x / 3000, z / 3000, seed + 240));
      // It begins a little below the edge of the land and goes on from there.
      const y = lerp(land.ground(clamp(x, -edge, edge), clamp(z, -edge, edge)) - 14 * (1 - smooth(edge - 12, edge + 12, q)), top, smooth(edge, edge + (place ? 420 : 800), q));
      const at = (j * (around + 1) + i) * 4;
      points.set([x, y, z, smooth(low, high, y + 60 * fbm(x / 240, z / 240, seed + 250, 3))], at);
    }
  return { points, around, out };
}
