import { clamp, smooth, v3, type Vec3 } from '../math/vec';
import type { Bodywork } from './damage';
import { noise2 } from './noise';
import { DENSE, Slab, type Bed } from './slab';

/** Squares across and along the car, and their size, metres. */
export const ACROSS = 60;
export const ALONG = 140;
export const SQUARE = 0.03;
const HALF = (ACROSS * SQUARE) / 2;
export const FRONT = -2.08;
const CELLS = ACROSS * ALONG;
/** Fresh snow after a night outside, metres. */
const NIGHT = 0.075;
/** Snow stands no steeper than this from one square to the next, freshly fallen and where it has broken. */
const STEEP = 0.03;
const BROKEN = 0.055;
/** What stands free on both sides crumbles until it is no higher than this above the higher one of them. */
const FREE = 0.012;
/** So many beats it goes on crumbling after something has moved. */
const CRUMBLES = 8;
/** A plate of fewer squares than this belongs to the one beside it. */
const SCRAP = 14;
/** The car's own shape is a step where it drops by more than this from one square to the next. */
const CLIFF = 0.065;
/** The snow is worked on in steps of this length, seconds. */
const BEAT = 0.05;
/** What is thinner than this is no snow any more. */
const DUST = 0.0025;
/** How firmly a night in the frost glues it to the car, newtons for each square metre. */
const GLUE = 185;
/** Loose powder on top of the settled snow, metres. */
const FLUFF = 0.013;
/** What the motor and the heater reach in the end, degrees above the frost. */
const HOT = 46;

/** What works on the snow during one step. Directions are the car's own: right, up, back. */
export interface Weather {
  /** Speed through the air along the nose, m/s. */
  speed: number;
  /** What pulls at anything loose on the car: the earth, less the car's own acceleration, m/s2. */
  pull: Vec3;
  /** Hardest knock, m/s. */
  knock: number;
  /** 0..1 */
  snowing: number;
  /** Snow that is thrown over the bonnet by the bank it runs into, 0..1. */
  spray: number;
  /** How warm the motor is, 0 after a night in the frost, 1 when it has run for a long time. */
  heat: number;
  /** Where the wipers were and are, radians from lying flat; the same twice when they rest. */
  wipers: readonly [number, number];
}

/** A piece that has just come off: where, how it is thrown, its length, thickness and width in metres. */
export interface Piece { at: Vec3; way: Vec3; size: Vec3; spin: number }
/** Powder that the wind has just taken: where, and how much, litres. */
export interface Wisp { at: Vec3; much: number }
/** Where the wipers turn, and how far they reach, metres. The same as in frost.wgsl. */
const ARMS: readonly Vec3[] = [[-0.47, 0.897, -0.881], [0.05, 0.897, -0.881]];
const REACH = 0.527;
const WIDEST = 1.78;

/**
 * The snow that lies on the car, square by square. It falls on and sticks while everything is cold. The wind takes the loose
 * powder off its top and wears its edges down. Motor and heater warm it from below: it melts, gets wet and lets go. What has
 * let go slides as a slab, by brakes, bends and wind, until it lies still again or breaks over an edge.
 */
export class Blanket {
  /** For each square: height of the snow's surface, its thickness, how wet it is, and how far inside the outline it lies: 0.5 is on it. */
  readonly data: Float32Array<ArrayBuffer> = new Float32Array(CELLS * 4);
  /** Goes up whenever the picture of it has to be renewed. */
  version = 0;
  /** Triangles between the squares that can carry snow, for whoever draws it. */
  quads: Uint32Array<ArrayBuffer> = new Uint32Array(0);
  quadsVersion = 0;
  /** Snow on the car, and what of it lies in the wipers' way, litres. */
  litres = 0;
  screen = 0;
  /** Slabs that slide just now. */
  readonly slabs: Slab[] = [];
  /** What broke off, and what the wind took, in the last step. */
  readonly pieces: Piece[] = [];
  readonly wisps: Wisp[] = [];
  /** Water that runs off, litres since the start. */
  melted = 0;
  /** Settled snow, the loose powder in it on top, how well each square holds it (0 = nothing stays there). */
  private readonly depth = new Float32Array(CELLS);
  private readonly fluff = new Float32Array(CELLS);
  private readonly hold = new Float32Array(CELLS);
  /** How evenly it sticks to the car, how much of that glue is left, how warm the car is there, and how wet the snow. */
  private readonly grain = new Float32Array(CELLS);
  private readonly bond = new Float32Array(CELLS);
  private readonly warm = new Float32Array(CELLS);
  private readonly wet = new Float32Array(CELLS);
  /** How warm each square gets in the end, as a share, and what it is of. */
  private readonly oven = new Float32Array(CELLS);
  private readonly glass = new Uint8Array(CELLS);
  private readonly skin = new Float32Array(CELLS);
  private readonly slopeX = new Float32Array(CELLS);
  private readonly slopeZ = new Float32Array(CELLS);
  /** How hard the wind sucks at a square, as a share of its pressure. */
  private readonly suck = new Float32Array(CELLS);
  /** And how much of the wind gets there at all: little behind the roof. */
  private readonly face = new Float32Array(CELLS);
  /** The most that can lie there: towards an edge it rounds off, along a smooth line and not from square to square. */
  private readonly most = new Float32Array(CELLS);
  /** Which plate a square breaks off with, and the squares of each. */
  private readonly plate = new Int16Array(CELLS);
  private plates: number[][] = [];
  /** The car itself as it was last seen from above: height of the metal, and how level it is. */
  private readonly bare = new Float32Array(CELLS).fill(-9);
  private readonly flat = new Float32Array(CELLS);
  /** The point that the snow of a square breaks off around; 0 until it is asked for. It stays the same however the car is bent. */
  private readonly cracks = new Int32Array(CELLS);
  /** Thickness of what slides over a square. */
  private readonly moving = new Float32Array(CELLS);
  /** Each wiper's angle and distance for a square of the windscreen. */
  private swept: { k: number; angle: number }[] = [];
  private live: number[] = [];
  private waited = 0;
  private crumbling = 0;
  private time = 0;
  private changed = true;
  private bodyVersion = -1;
  /** The metal has moved, and the snow has not followed yet. */
  private late = false;
  private readonly ground = { there: false, x: 0, z: 0, rub: 0, suck: 0, face: 1 };

  constructor(private readonly body: Bodywork, private readonly random: () => number = Math.random) {
    for (let i = 0; i < CELLS; i++) {
      const [x, z] = this.spot(i);
      // Patches the size of a hand, with ragged edges.
      this.grain[i] = clamp(1 + noise2(x * 4.2, z * 3.4, 5) * 0.5 + noise2(x * 13, z * 13, 6) * 0.25, 0.35, 1.7);
    }
    this.settle();
  }

  private spot(i: number): [number, number] {
    return [((i % ACROSS) + 0.5) * SQUARE - HALF, (Math.floor(i / ACROSS) + 0.5) * SQUARE + FRONT];
  }

  /** Thickness at a place on the car, metres. */
  at(x: number, z: number): number {
    const [a, b] = [Math.floor((x + HALF) / SQUARE), Math.floor((z - FRONT) / SQUARE)];
    return a < 0 || b < 0 || a >= ACROSS || b >= ALONG ? 0 : this.depth[b * ACROSS + a]! + this.moving[b * ACROSS + a]!;
  }
  /** How wet the snow is there, 0..1. */
  wetAt(x: number, z: number): number {
    return this.wet[this.cell(x, z)] ?? 0;
  }
  private cell(x: number, z: number): number {
    const [a, b] = [Math.floor((x + HALF) / SQUARE), Math.floor((z - FRONT) / SQUARE)];
    return a < 0 || b < 0 || a >= ACROSS || b >= ALONG ? -1 : b * ACROSS + a;
  }
  /** Height of the car itself there, or null beside it. */
  skinAt(x: number, z: number): number | null {
    const [a, b] = [Math.floor((x + HALF) / SQUARE), Math.floor((z - FRONT) / SQUARE)];
    const i = b * ACROSS + a;
    return a < 0 || b < 0 || a >= ACROSS || b >= ALONG || !this.hold[i] ? null : this.skin[i]!;
  }

  /** Looks at the car from above: how high it is in each square and whether snow can stay there. */
  settle(): void {
    if (this.bodyVersion === this.body.version) return;
    // Only where the metal has moved is it looked at anew.
    const [x0, x1, z0, z1] = this.body.changedSince(this.bodyVersion);
    this.bodyVersion = this.body.version;
    const { skin, bare, flat, hold } = this;
    const [left, right] = [Math.max(0, Math.ceil((x0 + HALF) / SQUARE - 0.5)), Math.min(ACROSS - 1, Math.floor((x1 + HALF) / SQUARE - 0.5))];
    const [fore, aft] = [Math.max(0, Math.ceil((z0 - FRONT) / SQUARE - 0.5)), Math.min(ALONG - 1, Math.floor((z1 - FRONT) / SQUARE - 0.5))];
    for (let j = fore; j <= aft; j++)
      for (let k = j * ACROSS + left; k <= j * ACROSS + right; k++) {
        bare[k] = -9;
        flat[k] = 0;
        this.glass[k] = 0;
      }
    this.body.triangles((a, b, c, p, kind) => {
      const [ax, ay, az] = [p[a * 3]!, p[a * 3 + 1]!, p[a * 3 + 2]!];
      const [bx, by, bz] = [p[b * 3]!, p[b * 3 + 1]!, p[b * 3 + 2]!];
      const [cx, cy, cz] = [p[c * 3]!, p[c * 3 + 1]!, p[c * 3 + 2]!];
      // Most of them are so small that they lie between the middles of the squares.
      const [i0, i1] = [Math.max(left, Math.ceil((Math.min(ax, bx, cx) + HALF) / SQUARE - 0.5)), Math.min(right, Math.floor((Math.max(ax, bx, cx) + HALF) / SQUARE - 0.5))];
      const [j0, j1] = [Math.max(fore, Math.ceil((Math.min(az, bz, cz) - FRONT) / SQUARE - 0.5)), Math.min(aft, Math.floor((Math.max(az, bz, cz) - FRONT) / SQUARE - 0.5))];
      if (i0 > i1 || j0 > j1) return;
      const area = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      if (Math.abs(area) < 1e-9) return;
      const n = v3.norm(v3.cross([bx - ax, by - ay, bz - az], [cx - ax, cy - ay, cz - az]));
      const up = Math.abs(n[1]);
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const [x, z] = [(i + 0.5) * SQUARE - HALF, (j + 0.5) * SQUARE + FRONT];
          const s = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / area;
          const t = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / area;
          if (s < -1e-4 || t < -1e-4 || s + t > 1.0001) continue;
          const y = ay + s * (by - ay) + t * (cy - ay);
          const k = j * ACROSS + i;
          if (y > bare[k]!) {
            bare[k] = y;
            flat[k] = up;
            this.glass[k] = +(kind === 9);
          }
        }
    }, [x0, x1, z0, z1]);
    skin.set(bare);
    for (let k = 0; k < CELLS; k++) {
      hold[k] = skin[k]! > 0.4 && !(this.glass[k] && flat[k]! < 0.6) ? smooth(0.44, 0.66, flat[k]!) : 0;
      if (!hold[k]) this.depth[k] = this.fluff[k] = 0;
    }
    // Rubber seals and gaps no wider than a square: snow lies across them, and not on what sticks out alone.
    for (let round = 0; round < 2; round++) {
      const was = hold.slice();
      for (let j = 1; j < ALONG - 1; j++)
        for (let i = 1; i < ACROSS - 1; i++) {
          const k = j * ACROSS + i;
          let [held, sum] = [0, 0];
          for (let row = k - ACROSS; row <= k + ACROSS; row += ACROSS)
            for (let n = row - 1; n <= row + 1; n++)
              if (n !== k && was[n]! > 0.25 && Math.abs(skin[n]! - skin[k]!) < CLIFF * 1.5) { held++; sum += was[n]!; }
          if (was[k]! <= 0.25 && held >= 5) hold[k] = sum / held;
          else if (was[k]! > 0 && held <= 2) hold[k] = 0;
        }
    }
    for (let k = 0; k < CELLS; k++) if (!hold[k]) this.depth[k] = this.fluff[k] = 0;
    // A step in the car, as between spoiler and hatch, is an edge too: above it the snow ends, below it lies up against it.
    // At the car's own outline it goes on to the very edge and rounds off over it.
    const open = hold.slice();
    this.around((k, n) => {
      if (skin[k]! - skin[n]! > CLIFF && hold[n]! > 0) open[k] = 0;
      else if (skin[n]! - skin[k]! > CLIFF) open[k] = Math.min(open[k]!, 0.6);
    });
    hold.set(open);
    let soft: Float32Array = Float32Array.from(hold, (h) => (h > 0.25 ? 1 : h * 2));
    for (let round = 0; round < 2; round++) {
      const wide = new Float32Array(CELLS);
      for (let j = 1; j < ALONG - 1; j++)
        for (let i = 1; i < ACROSS - 1; i++) {
          const k = j * ACROSS + i;
          const [a, c] = [k - ACROSS, k + ACROSS];
          const two = Math.fround(Math.fround((soft[a - 1]! + soft[a]! + soft[a + 1]!) / 9) + (soft[k - 1]! + soft[k]! + soft[k + 1]!) / 9);
          wide[k] = two + (soft[c - 1]! + soft[c]! + soft[c + 1]!) / 9;
        }
      soft = wide;
    }
    // Whoever draws it finds its outline in this, finer than the squares are.
    for (let k = 0; k < CELLS; k++) this.data[k * 4 + 3] = soft[k]!;
    for (let k = 0; k < CELLS; k++) this.most[k] = NIGHT * 1.35 * smooth(0.36, 1.02, soft[k]!);
    this.live = [];
    for (let k = 0; k < CELLS; k++) if (hold[k]! > 0) this.live.push(k);
    // Squares beside the snow take the height of the edge, so that it rounds off there instead of hanging down.
    const edge = new Uint8Array(CELLS);
    for (let round = 0; round < 2; round++) {
      const level = skin.slice();
      this.around((k, n) => {
        if (!hold[k] && (hold[n]! > 0 || (round && edge[n])) && level[n]! - 0.012 > (edge[k] ? skin[k]! : -9)) {
          skin[k] = level[n]! - 0.012;
          edge[k] = 1;
        }
      });
    }
    const quads: number[] = [];
    for (let j = 0; j < ALONG - 1; j++)
      for (let i = 0; i < ACROSS - 1; i++) {
        const k = j * ACROSS + i;
        const [a, b, c, d] = [k, k + 1, k + ACROSS, k + ACROSS + 1];
        if (!(hold[a]! > 0 || hold[b]! > 0 || hold[c]! > 0 || hold[d]! > 0)) continue;
        // Snow does not hang down like a curtain. Where only one corner lies far below, the half without it stays.
        const near = (...ks: number[]) => Math.max(...ks.map((n) => skin[n]!)) - Math.min(...ks.map((n) => skin[n]!)) < CLIFF * 1.3;
        const [A, B, C, D] = [skin[a]!, skin[b]!, skin[c]!, skin[d]!];
        const step = Math.max(Math.abs(A - B), Math.abs(C - D), Math.abs(A - C), Math.abs(B - D));
        if (step < CLIFF * 1.3) quads.push(a, c, b, b, c, d);
        else for (const half of [[a, c, b], [b, c, d], [a, c, d], [a, d, b]]) {
          if (!near(...half) || !half.some((n) => hold[n]! > 0)) continue;
          quads.push(...half);
          break;
        }
      }
    this.survey();
    this.quads = Uint32Array.from(quads);
    this.quadsVersion++;
    this.changed = true;
  }

  private around(each: (cell: number, neighbour: number) => void): void {
    for (let j = 0; j < ALONG; j++)
      for (let i = 0; i < ACROSS; i++) {
        const k = j * ACROSS + i;
        if (i) each(k, k - 1);
        if (i < ACROSS - 1) each(k, k + 1);
        if (j) each(k, k - ACROSS);
        if (j < ALONG - 1) each(k, k + ACROSS);
      }
  }

  /** Slopes, plates, warmth and wind for each square: all that follows from the shape of the car. */
  private survey(): void {
    const { skin, hold, slopeX, slopeZ, oven, suck, plate, glass } = this;
    const near = (k: number, n: number) => (hold[n]! > 0 && Math.abs(skin[n]! - skin[k]!) < CLIFF * 1.5 ? skin[n]! : skin[k]!);
    const names = new Map<number, number>();
    this.plates = [];
    this.swept = [];
    for (let k = 0; k < CELLS; k++) {
      plate[k] = -1;
      if (!hold[k]) continue;
      const [x, z] = this.spot(k);
      const i = k % ACROSS;
      slopeX[k] = (near(k, i < ACROSS - 1 ? k + 1 : k) - near(k, i ? k - 1 : k)) / (2 * SQUARE);
      slopeZ[k] = (near(k, Math.min(k + ACROSS, CELLS - 1)) - near(k, Math.max(k - ACROSS, 0))) / (2 * SQUARE);
      // The motor sits across the car under the middle of the bonnet; the heater blows at the windscreen; wires run through the rear window.
      const motor = Math.exp(-((x / 0.42) ** 2) - ((z + 1.38) / 0.33) ** 2);
      const bonnet = z < -0.8 ? 0.34 + 0.66 * motor : 0;
      oven[k] = glass[k] ? (z < 0.4 ? 0.62 * smooth(-0.2, -0.75, z) + 0.36 : 0.42) : z < -0.8 ? bonnet : z > 1.12 ? 0.06 : 0.19;
      // It speeds up where the shape turns away from it and is stopped at the foot of the windscreen.
      suck[k] = z < -0.8 ? 0.36 - 0.66 * smooth(-1.75, -0.95, z) : glass[k] && z < 0.4 ? -0.25 + 0.38 * smooth(-0.6, -0.3, z) : 0.24 + 0.3 * smooth(0.25, -0.3, z) - 0.1 * smooth(0.8, 1.25, z);
      this.face[k] = 1 - 0.72 * smooth(1.05, 1.35, z);
      const who = (this.cracks[k] ||= this.crack(x, z));
      // Where the car bends, at the top of the windscreen, it breaks as well.
      const name = who * 4 + (glass[k] ? 1 : 0) + (Math.abs(slopeZ[k]!) > 0.36 ? 2 : 0);
      if (!names.has(name)) names.set(name, this.plates.push([]) - 1);
      this.plates[(plate[k] = names.get(name)!)]!.push(k);
      if (glass[k] && z < 0.4)
        for (const [ax, ay, az] of ARMS) {
          const [rx, rz] = [x - ax, z - az];
          const up = Math.sign(rz) * Math.hypot(rz, skin[k]! - ay);
          const far = Math.hypot(rx, up);
          const angle = Math.atan2(up, rx);
          if (far > 0.04 && far < REACH + 0.015 && angle > -0.03 && angle < WIDEST + 0.03) this.swept.push({ k, angle });
        }
    }
    this.join();
  }

  /** Narrow strips, as along the top of the windscreen, are no plates of their own: with too few squares to come loose they would stay behind for ever. */
  private join(): void {
    const { plates, plate, skin } = this;
    for (let p = 0; p < plates.length; p++) {
      const small = plates[p]!;
      if (!small.length || small.length >= SCRAP) continue;
      const beside = new Map<number, number>();
      for (const k of small)
        for (const n of [k - 1, k + 1, k - ACROSS, k + ACROSS]) {
          const q = plate[n] ?? -1;
          if (q >= 0 && q !== p && Math.abs(skin[n]! - skin[k]!) < CLIFF * 1.5) beside.set(q, (beside.get(q) ?? 0) + 1);
        }
      let [most, into] = [0, -1];
      for (const [q, n] of beside) if (n > most) [most, into] = [n, q];
      if (into < 0) continue;
      for (const k of small) plate[k] = into;
      plates[into]!.push(...small);
      plates[p] = [];
    }
  }

  /** Which of the points that cracks run around is nearest to a place. They lie about a hand's length apart, never in rows. */
  private crack(x: number, z: number): number {
    const wide = 0.34;
    const point = (a: number, b: number): [number, number] => [(a + 0.5 + noise2(a * 3.7, b * 5.1, 21) * 0.9) * wide, (b + 0.5 + noise2(a * 4.3, b * 2.9, 22) * 0.9) * wide];
    const [px, pz] = [x + noise2(x * 9, z * 9, 23) * 0.035 + noise2(x * 27, z * 27, 25) * 0.012, z + noise2(x * 9, z * 9, 24) * 0.035 + noise2(x * 27, z * 27, 26) * 0.012];
    const [a, b] = [Math.floor(px / wide), Math.floor(pz / wide)];
    let [best, who] = [1e9, 0];
    for (let q = -1; q <= 1; q++)
      for (let p = -1; p <= 1; p++) {
        const [cx, cz] = point(a + p, b + q);
        const far = (cx - px) ** 2 + (cz - pz) ** 2;
        if (far < best) [best, who] = [far, (a + p + 40) * 1000 + (b + q + 40)];
      }
    return who;
  }

  /** As it looks in the morning. `share` 0..1 is how much of the night's snow has fallen. */
  cover(share = 1): void {
    const { depth, fluff, hold } = this;
    depth.fill(0);
    fluff.fill(0);
    this.wet.fill(0);
    this.moving.fill(0);
    this.slabs.length = 0;
    for (const k of this.live) {
      const [x, z] = this.spot(k);
      // Less stays where it is steep.
      const lie = 1 - 0.45 * smooth(0.3, 0.8, Math.hypot(this.slopeX[k]!, this.slopeZ[k]!));
      depth[k] = NIGHT * share * lie * smooth(0, 0.8, hold[k]!) * (0.94 + noise2(x * 2.1, z * 1.7, 7) * 0.32 + noise2(x * 7, z * 7, 8) * 0.12);
      this.bond[k] = 1;
    }
    for (let i = 0; i < 4; i++) this.slump(STEEP);
    for (const k of this.live) fluff[k] = Math.min(depth[k]! * 0.5, FLUFF * share * (1 + noise2(...this.spot(k), 11) * 0.3));
    this.changed = true;
    this.publish();
  }
  clear(): void {
    for (const a of [this.depth, this.fluff, this.moving]) a.fill(0);
    this.slabs.length = 0;
    this.changed = true;
    this.publish();
  }
  /** Something fell on it and stays, litres. */
  add(x: number, z: number, litres: number): void {
    const at = this.cell(x, z);
    if (at < 0 || litres <= 0) return;
    const [near, reach]: [number[], number] = [[], 2];
    for (let j = -reach; j <= reach; j++)
      for (let i = -reach; i <= reach; i++) {
        const k = at + j * ACROSS + i;
        if (i * i + j * j < 6 && k >= 0 && k < CELLS && this.hold[k]! > 0) near.push(k);
      }
    for (const k of near) {
      this.depth[k] = Math.min(this.depth[k]! + litres / (near.length * SQUARE * SQUARE * 1000), NIGHT * 1.5);
      this.bond[k] = Math.min(this.bond[k]!, 0.2);
    }
    this.changed = true;
  }
  /** Takes the snow from the part of the windscreen that the wipers reach. */
  wipeClean(): void {
    for (const { k } of this.swept) this.depth[k] = this.fluff[k] = 0;
    this.changed = true;
    this.publish();
  }

  /** Nothing piles up steeper than snow can stand; towards every edge it thins out. */
  private slump(steep: number): void {
    const { depth, hold } = this;
    for (const k of this.live) {
      if (depth[k]! <= 0) continue;
      const [i, j] = [k % ACROSS, Math.floor(k / ACROSS)];
      const [l, r] = [i ? depth[k - 1]! : 0, i < ACROSS - 1 ? depth[k + 1]! : 0];
      const [f, b] = [j ? depth[k - ACROSS]! : 0, j < ALONG - 1 ? depth[k + ACROSS]! : 0];
      // An edge may be as steep as snow breaks. A rest that has nothing beside it is a crumb and no spike.
      const free = Math.min(Math.max(l, r), Math.max(f, b)) + FREE;
      const most = Math.min(Math.min(l, r, f, b) + steep * (0.45 + 0.55 * hold[k]!), free, this.most[k]!);
      if (depth[k]! > most) depth[k] = depth[k]! + (most - depth[k]!) * 0.7;
    }
  }

  step(dt: number, w: Weather): void {
    this.pieces.length = 0;
    this.wisps.length = 0;
    // To bend the metal is work enough for one frame. The snow on it follows in the next.
    if (this.late) this.settle();
    this.late = this.bodyVersion !== this.body.version;
    if (dt <= 0) return this.publish();
    if (this.slabs.length) this.slide(dt, w);
    if (w.wipers[0] !== w.wipers[1]) this.wipe(w);
    // Knocks are answered at once, everything else a few times a second.
    this.waited += dt;
    if (this.waited < BEAT - 1e-6 && w.knock < 0.8) return this.publish();
    dt = Math.min(this.waited, 0.1);
    this.waited = 0;
    this.time += dt;
    let moved = this.heat(dt, w);
    if (this.fall(dt, w)) moved = true;
    if (this.litres > 0.5 && this.blow(dt, w)) moved = true;
    if (moved) this.crumbling = CRUMBLES;
    if (this.crumbling > 0) {
      this.crumbling--;
      this.slump(BROKEN);
      moved = true;
    }
    if (this.litres > 0.5 && this.loosen(dt, w)) [moved, this.crumbling] = [true, CRUMBLES];
    if (moved) this.changed = true;
    this.publish();
  }

  /** Motor and heater warm the car from inside, frost and wind cool it. Where it is warm, the snow melts from below. */
  private heat(dt: number, w: Weather): boolean {
    const { warm, oven, depth, wet, bond, glass } = this;
    if (w.heat <= 0 && !this.melted) return false;
    let moved = false;
    // The wind carries warmth away from bare metal; under snow it stays.
    const wind = Math.min(Math.abs(w.speed) / 28, 1.2);
    const [slow, quick] = [1 - Math.exp(-dt / 16), 1 - Math.exp(-dt / 9)];
    for (const k of this.live) {
      const d = depth[k]!;
      const under = smooth(0.002, 0.025, d);
      const goal = HOT * w.heat * oven[k]! * (1 - 0.55 * Math.min(wind, 1) * (1 - 0.75 * under)) - (w.heat > 0 ? 3 : 0);
      warm[k]! += (goal - warm[k]!) * (glass[k] ? quick : slow);
      const t = warm[k]!;
      if (d <= 0) {
        if (wet[k]! <= 0) continue;
        // Meltwater runs down over bare metal; what stays behind dries, sooner in the wind and where it is warm.
        const flow = Math.max(wet[k]! - 0.3, 0) * Math.min(dt * 7, 0.6);
        this.drain(k, flow);
        wet[k] = Math.max(wet[k]! - flow - dt * (0.006 + 0.05 * wind + 0.0006 * Math.max(t, 0)), 0);
        this.changed = true;
        continue;
      }
      if (t <= 0) {
        // Water in it freezes, and it sticks again.
        if (wet[k]! > 0) wet[k] = Math.max(wet[k]! - dt * 0.02, 0);
        if (bond[k]! < 0.55) bond[k] = Math.min(bond[k]! + dt * 0.004, 0.55);
        continue;
      }
      // First of all the film that glues it on turns to water.
      bond[k] = Math.max(bond[k]! - dt * t * 0.0034, 0.02);
      const take = Math.min(d, dt * t * 0.0000215);
      depth[k] = d - take < DUST * 0.3 ? 0 : d - take;
      this.fluff[k] = Math.min(this.fluff[k]!, depth[k]!);
      this.melted += take * SQUARE * SQUARE * 1000 * (DENSE / 1000);
      // Snow drinks its water like a sponge. A thin layer is soaked through soon, a thick one stays white on top.
      const goalWet = smooth(0.045, 0.008, d) * smooth(1, 9, t);
      wet[k]! += (goalWet - wet[k]!) * Math.min(dt * 0.35, 1);
      if (take > 0) {
        moved = true;
        this.drain(k, take * 700);
      }
    }
    return moved;
  }
  /** Water goes on to the next square downhill, in the same lanes every time. */
  private drain(k: number, much: number): void {
    const [x, z] = [this.slopeX[k]!, this.slopeZ[k]!];
    const n = Math.abs(z) * (0.35 + this.grain[k]!) > Math.abs(x) ? k - Math.sign(z) * ACROSS : k - Math.sign(x);
    if (n !== k && this.hold[n]! > 0) this.wet[n] = Math.min(this.wet[n]! + much, 1);
  }

  /** What comes down on it from the sky and from the banks. */
  private fall(dt: number, w: Weather): boolean {
    const { depth, fluff, hold, warm, wet } = this;
    const fall = w.snowing * 0.0011 * dt * (1 - 0.85 * smooth(3, 14, Math.abs(w.speed)));
    const spray = w.spray * dt * 0.03;
    if (fall <= 0 && spray <= 0) return false;
    for (const k of this.live) {
      const more = (fall + (spray > 0 ? spray * smooth(-0.55, -1.2, this.along(k)) * (this.grain[k]! - 0.35) : 0)) * hold[k]!;
      if (more <= 0 || depth[k]! >= NIGHT * 1.15) continue;
      // On warm metal a flake is a drop at once.
      const melts = smooth(2, 12, warm[k]!) * (1 - smooth(0.004, 0.02, depth[k]!));
      if (melts > 0) wet[k] = Math.min(wet[k]! + melts * more * 900, 1);
      if (depth[k]! <= 0) this.bond[k] = 0.25;
      depth[k]! += more * (1 - melts);
      fluff[k]! += more * (1 - melts);
    }
    return true;
  }
  private along(k: number): number {
    return Math.floor(k / ACROSS) * SQUARE + FRONT;
  }

  /** The wind takes the loose powder in gusts, then wears the settled snow down, most where it stands up against it. */
  private blow(dt: number, w: Weather): boolean {
    const v = Math.abs(w.speed);
    if (v < 5) return false;
    const { depth, fluff, skin, random: r } = this;
    const upwind = w.speed > 0 ? -ACROSS : ACROSS;
    let [taken, moved] = [0, false];
    const spots: [number, number][] = [];
    for (const k of this.live) {
      const d = depth[k]!;
      if (d <= 0) continue;
      const u = k + upwind;
      const before = u >= 0 && u < CELLS && skin[u]! > 0 ? skin[u]! + depth[u]! : skin[k]!;
      const face = clamp(1 + 1.1 * ((skin[k]! + d - before) / SQUARE - (skin[k]! - (skin[u] ?? 0) < 0.1 ? this.slopeZ[k]! * -Math.sign(upwind) * 0.4 : 0)), 0.2, 2.6);
      const press = v * v * face;
      const loose = fluff[k]!;
      // Out of the wind nothing moves, whatever the gusts do.
      if (press <= (loose > 0 ? 49 : 300)) continue;
      const dry = 1 - this.wet[k]!;
      let take: number;
      if (loose > 0) {
        const [x, z] = this.spot(k);
        const gust = 0.35 + 1.1 * smooth(-0.35, 0.5, noise2(x * 2.6 + 7, z * 1.9 - this.time * v * 0.16, 31));
        take = 0.0002 * Math.max(press / 49 - 1, 0) * gust;
      } else take = 0.000012 * Math.max(press / 300 - 1, 0) * this.grain[k]!;
      take = Math.min(take * dt * dry, loose > 0 ? loose : d);
      if (take <= 0) continue;
      moved = true;
      if (loose > 0) fluff[k] = loose - take < 0.0002 ? 0 : loose - take;
      depth[k] = d - take < DUST * 0.2 ? 0 : d - take;
      taken += take;
      if (r() * taken < take) spots.push([k, take]);
      // Some of it only hops a little farther and comes to rest behind a rise.
      const on = k - upwind * (3 + Math.floor(r() * 7)) + Math.floor(r() * 3) - 1;
      if (on >= 0 && on < CELLS && this.hold[on]! > 0.5 && depth[on]! > DUST && depth[on]! < this.most[on]! * 0.95) {
        depth[on]! += take * 0.3;
        fluff[on]! += take * 0.3;
        taken -= take * 0.3;
      }
    }
    const litres = taken * SQUARE * SQUARE * 1000;
    const from = spots.slice(-5);
    for (const [k] of from) {
      const [x, z] = this.spot(k);
      this.wisps.push({ at: [x, skin[k]! + depth[k]! + 0.015, z], much: litres / from.length });
    }
    return moved;
  }

  /** Looks at each plate: does what pulls at it still find enough hold? */
  private loosen(dt: number, w: Weather): boolean {
    const { depth, bond, grain, slopeX, slopeZ, suck, face, skin, wet, random: r } = this;
    const [px, py, pz] = w.pull;
    const press = 0.6 * w.speed * w.speed;
    const jolt = Math.max(w.knock - 1.5, 0);
    let moved = false;
    // A blow goes the way the pull goes; everything on the car wants to fly on.
    const long = Math.hypot(px, pz) || 1;
    for (let p = 0; p < this.plates.length; p++) {
      const cells = this.plates[p]!;
      let [mass, fx, fz, falls, rests, glue, hold, open, n, deepest] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (const k of cells) {
        const d = depth[k]!;
        if (d < DUST) continue;
        n++;
        deepest = Math.max(deepest, d);
        const m = d * DENSE;
        mass += m;
        fx += m * (px + py * slopeX[k]!);
        fz += m * (pz + py * slopeZ[k]!);
        const weighs = m * (-py + px * slopeX[k]! + pz * slopeZ[k]!);
        const down = Math.max(weighs, 0) - press * suck[k]!;
        falls += Math.max(-weighs, 0);
        rests += Math.max(weighs, 0);
        // What is wet slides on a film of water.
        glue += GLUE * bond[k]! * bond[k]! * grain[k]!;
        hold += Math.max(down, -400) * (down > 0 ? 0.42 - 0.24 * (1 - bond[k]!) - 0.1 * wet[k]! : 1);
        const u = k + (w.speed > 0 ? -ACROSS : ACROSS);
        // Only what stands higher than the car and the snow before it is in the wind.
        const rise = skin[k]! + d - (skin[u] ?? 0) - (depth[u] ?? 0) - Math.max(slopeZ[k]! * SQUARE * Math.sign(k - u), 0);
        open += clamp(rise, 0, d) * face[k]!;
      }
      if (n < 4 || deepest < 0.006) continue;
      // Frozen on, it is hard to push along the metal. With nothing that presses it down, on a car that lies on its side or its roof, it peels off.
      hold += glue * (1 - 0.88 * smooth(0.3, 0.05, rests / (9.81 * mass)));
      fz += (Math.sign(w.speed) * press * 1.05 * open) / SQUARE;
      const drag = Math.hypot(fx, fz, falls) + (jolt * mass * 13) / (1 + mass / n / 12);
      if (drag <= hold) {
        // Close to its limit it gives a little with every second.
        if (drag > hold * 0.7) for (const k of cells) bond[k] = Math.max(bond[k]! - dt * 0.05, 0.02);
        continue;
      }
      if (this.slabs.length > 46) break;
      const s = this.free(cells, n);
      if (!s) continue;
      const kick = Math.min(jolt * 0.55, 5);
      s.vx = (px / long) * kick;
      s.vz = (pz / long) * kick;
      s.spin = (r() - 0.5) * (0.25 + kick * 0.5);
      // The crack runs on into what lies beside it.
      for (const k of cells) for (const o of [k - 1, k + 1, k - ACROSS, k + ACROSS]) if (o >= 0 && o < CELLS && this.plate[o] !== p) bond[o] = bond[o]! * 0.86;
      moved = true;
    }
    return moved;
  }

  /** Cuts a plate out of the snow. A thin crust stays behind in places. */
  private free(cells: number[], n: number): Slab | null {
    const { depth, fluff, bond, wet } = this;
    let [i0, i1, j0, j1] = [ACROSS, 0, ALONG, 0];
    for (const k of cells) {
      if (depth[k]! < DUST) continue;
      const [i, j] = [k % ACROSS, Math.floor(k / ACROSS)];
      i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
    }
    const [wide, long] = [i1 - i0 + 3, j1 - j0 + 3];
    const deep = new Float32Array(wide * long);
    let much = 0;
    for (const k of cells) {
      const d = depth[k]!;
      if (d < DUST) continue;
      const [x, z] = this.spot(k);
      const crust = wet[k]! > 0.3 ? 0 : Math.max(noise2(x * 16, z * 16, 33) - 0.12, 0) * 0.012 * bond[k]!;
      const rest = Math.min(d, crust);
      deep[(Math.floor(k / ACROSS) - j0 + 1) * wide + (k % ACROSS) - i0 + 1] = d - rest;
      much += d - rest;
      depth[k] = rest;
      fluff[k] = 0;
    }
    if (much / n < 0.003) return null;
    const s = new Slab(((i0 + i1) / 2 + 0.5) * SQUARE - HALF, ((j0 + j1) / 2 + 0.5) * SQUARE + FRONT, wide, long, deep, SQUARE);
    this.slabs.push(s);
    return s;
  }

  private readonly bed = (x: number, z: number): Bed => {
    const g = this.ground;
    const k = this.cell(x, z);
    g.there = k >= 0 && this.hold[k]! > 0;
    if (!g.there) return g;
    g.x = this.slopeX[k]!;
    g.z = this.slopeZ[k]!;
    g.suck = this.suck[k]!;
    g.face = this.face[k]!;
    // On snow it is slow, on wet metal and wet glass quick.
    const dry = smooth(9, 0, this.warm[k]!);
    g.rub = this.depth[k]! > 0.006 ? 0.34 : (this.glass[k] ? 0.05 : 0.09) + 0.13 * dry;
    return g;
  };

  /** Slabs on their way. What gets over an edge breaks off, a hand's breadth at a time. */
  private slide(dt: number, w: Weather): void {
    const { slabs, moving, random: r } = this;
    const f = { pull: w.pull, wind: w.speed };
    moving.fill(0);
    for (let at = slabs.length - 1; at >= 0; at--) {
      const s = slabs[at]!;
      s.move(dt, f, this.bed);
      const { over } = s;
      let left = 0;
      s.squares((n, x, z) => {
        const d = s.deep[n]!;
        if (this.bed(x, z).there && !s.lifted) {
          left += d;
          return;
        }
        s.deep[n] = 0;
        over.x += x * d;
        over.z += z * d;
        over.much += d;
        over.deep = Math.max(over.deep, d);
        if (!over.next) over.next = (0.35 + 2.4 * r() * r()) / (SQUARE * SQUARE * 1000);
        if (over.much >= over.next) this.drop(s, w);
      });
      const done = left * SQUARE * SQUARE * 1000 < 0.12;
      if (over.much && (done || over.much > over.next)) this.drop(s, w);
      if (done) {
        slabs.splice(at, 1);
        continue;
      }
      // Come to rest, it belongs to the snow around it again.
      const rests = s.still > 0.3;
      const [reach, span] = [s.reach + SQUARE, ACROSS * SQUARE];
      const i0 = Math.max(Math.floor((s.x - reach + span / 2) / SQUARE), 0), i1 = Math.min(Math.ceil((s.x + reach + span / 2) / SQUARE), ACROSS - 1);
      const j0 = Math.max(Math.floor((s.z - reach - FRONT) / SQUARE), 0), j1 = Math.min(Math.ceil((s.z + reach - FRONT) / SQUARE), ALONG - 1);
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * ACROSS + i;
          if (!this.hold[k]) continue;
          const d = s.at((i + 0.5) * SQUARE - HALF, (j + 0.5) * SQUARE + FRONT);
          if (d <= 0) continue;
          if (rests) {
            this.depth[k] = Math.min(this.depth[k]! + d, NIGHT * 1.7);
            this.bond[k] = Math.min(this.bond[k]!, 0.12);
          } else moving[k] = Math.min(moving[k]! + d, NIGHT * 1.7);
        }
      if (rests) slabs.splice(at, 1);
    }
    this.changed = true;
  }

  /** What hangs over the edge breaks off. */
  private drop(s: Slab, w: Weather): void {
    const { over } = s;
    if (this.pieces.length < 40) {
      const [x, z] = [over.x / over.much, over.z / over.much];
      const thick = Math.max(over.deep, 0.012);
      const side = Math.sqrt((over.much * SQUARE * SQUARE) / thick);
      const long = 0.75 + 0.6 * this.random();
      // Beside the car there is no skin: it leaves from the height of the nearest place that has one.
      let y = 0;
      for (let q = 0; q < 1 && !y; q += 0.12) {
        const k = this.cell(x + (s.x - x) * q, z + (s.z - z) * q);
        if (k >= 0 && this.skin[k]! > 0.5) y = this.skin[k]!;
      }
      const up = s.lifted ? 0.8 + 0.9 * this.random() : 0.05;
      this.pieces.push({ at: [x, (y || 0.9) + thick / 2, z], way: [s.vx, up, s.vz + (s.lifted ? w.speed * 0.08 : 0)], size: [side * long, thick, side / long], spin: 1.2 + 2.5 * this.random() + Math.hypot(s.vx, s.vz) });
    }
    over.much = over.x = over.z = over.deep = over.next = 0;
  }

  /** The wipers push it off the glass: most of it to the side, some of it down onto the bonnet. */
  private wipe(w: Weather): void {
    const { depth, fluff, random: r } = this;
    const [from, to] = w.wipers;
    const [lo, hi] = [Math.min(from, to) - 0.02, Math.max(from, to) + 0.02];
    let [much, x, z, last] = [0, 0, 0, 0];
    for (const { k, angle } of this.swept) {
      if (angle < lo || angle > hi) continue;
      const d = depth[k]!;
      if (d > 0) {
        const rest = d < 0.004 ? 0 : d * 0.24;
        depth[k] = rest;
        fluff[k] = Math.min(fluff[k]!, rest);
        const [a, b] = this.spot(k);
        much += d - rest;
        x += a * (d - rest);
        z += b * (d - rest);
        last = k;
        this.wet[k] = 0.5;
      }
    }
    // A slab that is on its way gets pushed along with the blade.
    for (const s of this.slabs) {
      const k = this.cell(s.x, s.z);
      if (k < 0 || !this.glass[k] || s.z > 0.4) continue;
      s.vx += (to > from ? -1 : 1) * 0.35;
      s.still = 0;
    }
    if (much <= 0) return;
    this.changed = true;
    x /= much;
    z /= much;
    const litres = much * SQUARE * SQUARE * 1000;
    const way = to > from ? -1 : 1;
    for (let n = Math.min(Math.floor(litres / 0.7 + r()), 4); n > 0; n--) {
      const side = 0.05 + 0.1 * r();
      this.pieces.push({ at: [x + (r() - 0.5) * 0.5, this.skin[last]! + 0.08, z + (r() - 0.5) * 0.3], way: [way * (1.2 + 1.6 * r()), 0.5 + 0.7 * r(), -0.3 + w.speed * 0.05], size: [side, 0.03, side * 0.7], spin: 5 * r() });
    }
    // The rest slides down to the foot of the glass.
    for (let n = 0; n < 10; n++) {
      const k = this.cell(x + (r() - 0.5) * 0.7, -0.93 - 0.09 * r());
      if (k < 0 || !this.hold[k]) continue;
      depth[k] = Math.min(depth[k]! + (much * 0.35) / 10, NIGHT * 1.3);
      this.bond[k] = Math.min(this.bond[k]!, 0.3);
    }
  }

  private publish(): void {
    if (!this.changed) return;
    this.changed = false;
    const { data, skin, depth, moving, wet } = this;
    let [sum, screen] = [0, 0];
    for (let k = 0, o = 0; k < CELLS; k++, o += 4) {
      const d = depth[k]! + moving[k]!;
      data[o] = skin[k]! + d;
      data[o + 1] = d;
      data[o + 2] = wet[k]!;
      sum += d;
    }
    this.litres = sum * SQUARE * SQUARE * 1000;
    for (const { k } of this.swept) screen += depth[k]! + moving[k]!;
    this.screen = screen * SQUARE * SQUARE * 1000;
    this.version++;
  }
}
