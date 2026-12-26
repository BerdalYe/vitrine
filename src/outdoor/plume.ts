import type { Compute } from '../core/pass';
import { clamp, type Vec3 } from '../math/vec';

/** Something that throws fine snow into the air, along a line. */
export interface Blow {
  from: Vec3;
  /** The other end of the line; without it, all comes from one spot. */
  to?: Vec3;
  /** How far it reaches to each side, metres. */
  r: number;
  /** Metres a second. */
  v: Vec3;
  /** How much dust: what it would hide if it were spread out thinly, square metres. */
  much: number;
  /** How well the air takes over its speed: 1 is most of it, 0 leaves the air as it is. */
  grip?: number;
}

export interface PlumeShape {
  /** Cells along each side, in eights. */
  n: number;
  /** And upwards, in eights. */
  tall: number;
  /** Their width and height, metres. */
  cell: number;
  rise: number;
  /** How fast it sinks, m/s; what share is gone after a second. */
  sinks: number;
  fades: number;
  /** How dense it has to be before it holds together: thinner than this, metre by metre, it is torn into billows. */
  torn: number;
  /** Seconds until nothing is left. */
  lasts: number;
  /** Turns taken to work out the pressure. */
  turns: number;
}

export interface PlumeAir {
  wind: Vec3;
  /** Where the middle of the block should be. */
  at: Vec3;
  carV: Vec3;
  /** World to car. */
  car: ArrayLike<number>;
  /** Where it is. */
  body: Vec3;
  /** Tail lamps: place and strength. */
  tail: [number, number, number, number];
  time: number;
  height: GPUTexture;
  /** The solid car. */
  hull: GPUTexture;
  /** Height of the ground on the map. */
  ground: (x: number, z: number) => number;
}

export interface PlumePasses { rest: Compute; move: Compute; gather: Compute; settle: [Compute, Compute]; steer: Compute; wake: Compute; roof: [Compute, Compute]; light: Compute }

/** Cells along each side of a tile. As in plume-move.wgsl. */
export const TILE = 8;
/** Cells between what may be dusty and the nearest that sleeps: over the last four of them the air turns into plain wind. */
const ROUND = 5;
/** Half a car's length and a bit more: whichever way it stands, the air it pushes aside is worked out. And how high that is. */
const BODY = 3.2;
const OVER = 2.2;
export interface Box { lo: Vec3; hi: Vec3 }

/**
 * Which tiles of the block there is anything to work out in: one entry for each, row by row along z. A cell stays where it is in
 * the world and comes round to the other end when the block has gone past it, and so do the tiles.
 */
export function awakeTiles(boxes: readonly Box[], first: readonly [number, number], n: number, cell: number): Uint8Array {
  const m = n / TILE;
  const awake = new Uint8Array(m * m);
  const span = (b: Box, i: 0 | 2, from: number): [number, number] => [
    Math.floor(Math.max(Math.floor(b.lo[i] / cell) - ROUND, from) / TILE), Math.floor(Math.min(Math.floor(b.hi[i] / cell) + ROUND, from + n - 1) / TILE),
  ];
  const round = (t: number) => ((t % m) + m) % m;
  for (const b of boxes) {
    const [x0, x1] = span(b, 0, first[0]);
    const [z0, z1] = span(b, 2, first[1]);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) awake[round(z) * m + round(x)] = 1;
  }
  return awake;
}

const BLOWS = 64;
const FLOATS = 12;
/** A part of the air that may hold dust. It drifts and grows as the dust does, so that nobody looks for any elsewhere. */
interface Patch { lo: Vec3; hi: Vec3; v: Vec3; age: number }

/** Fine snow in the air as what it is: a block of moving air around the car, with dust in it. Worked out on the graphics chip. */
export class Plume {
  readonly params: GPUBuffer;
  readonly light: GPUTexture;
  private readonly air: [GPUTexture, GPUTexture];
  private readonly press: GPUBuffer;
  private readonly blows: GPUBuffer;
  private readonly tiles: GPUBuffer;
  /** How high the dust stands, for every four by four cells: first in cells, then as heights in the world. */
  readonly roofs: GPUBuffer;
  /** How many rows of cells of each tile are awake. */
  private readonly rows: GPUBuffer;
  /** Tiles that may have been awake in the last step. */
  private awake: Uint8Array | null = null;
  private readonly data = new Float32Array(BLOWS * FLOATS);
  private readonly head = new Float32Array(92);
  private readonly ints = new Int32Array(this.head.buffer);
  private waiting = 0;
  private low: [number, number] = [0, 0];
  private middle: Vec3 = [0, 0, 0];
  private patches: Patch[] = [];
  private fresh = 0;
  private asleep = true;
  /** How far the air has carried the large swirls. Added up step by step: gusts change how fast it goes, never where it is. */
  private readonly swept: Vec3 = [0, 0, 0];
  /** Where dust may be, as corners in the world. */
  readonly lo: Vec3 = [0, 0, 0];
  readonly hi: Vec3 = [0, 0, 0];

  constructor(private readonly device: GPUDevice, readonly shape: PlumeShape) {
    const { n, tall } = shape;
    const block = (label: string, size: GPUExtent3D) =>
      device.createTexture({ label, size, dimension: '3d', format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    this.air = [block('air', [n, tall, n]), block('air, next', [n, tall, n])];
    this.light = block('light in the air', [n / 2, tall / 2, n / 2]);
    const store = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.press = device.createBuffer({ label: 'air pressure', size: n * n * tall * 8, usage: store });
    this.blows = device.createBuffer({ label: 'blows', size: this.data.byteLength, usage: store });
    this.tiles = device.createBuffer({ label: 'tiles of air', size: (n / TILE) ** 2 * 4, usage: store });
    this.rows = device.createBuffer({ label: 'rows of air', size: (n / TILE) ** 2 * 4, usage: store });
    this.roofs = device.createBuffer({ label: 'roofs of the cloud', size: (n / 4) ** 2 * 8, usage: store });
    this.params = device.createBuffer({ label: 'plume', size: this.head.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Metres across. */
  get across(): number {
    return this.shape.n * this.shape.cell;
  }
  /** Anything in the air? */
  get live(): boolean {
    return this.patches.length > 0;
  }
  get now(): GPUTexture {
    return this.air[0];
  }

  /** Whether a place lies well inside the block. */
  holds(p: Vec3): boolean {
    const half = this.across / 2 - 6 * this.shape.cell;
    return Math.abs(p[0] - this.middle[0]) < half && Math.abs(p[2] - this.middle[2]) < half;
  }

  /** Returns false when there is no room for it. */
  blow(b: Blow): boolean {
    if (this.waiting >= BLOWS || b.much <= 0) return false;
    // Nothing smaller than a cell can be told apart.
    const r = Math.max(b.r, this.shape.cell * 0.85);
    const to = b.to ?? b.from;
    const long = Math.hypot(to[0] - b.from[0], to[1] - b.from[1], to[2] - b.from[2]);
    const room = Math.PI * r * r * (long + Math.sqrt(Math.PI) * r);
    this.data.set([...b.from, r, ...to, b.much / room, ...b.v, b.grip ?? 0.8], this.waiting++ * FLOATS);
    const span = (f: (a: number, b: number) => number, out: number): Vec3 => [0, 1, 2].map((i) => f(b.from[i]!, to[i]!) + out) as Vec3;
    const [lo, hi] = [span(Math.min, -2 * r), span(Math.max, 2 * r)];
    const last = this.patches.at(-1);
    // What starts within the same quarter of a second goes into one patch.
    if (last && last.age < 0.02 && this.fresh < 0.25) {
      for (let i = 0; i < 3; i++) {
        last.lo[i] = Math.min(last.lo[i]!, lo[i]!);
        last.hi[i] = Math.max(last.hi[i]!, hi[i]!);
        last.v[i] = Math.abs(b.v[i]!) > Math.abs(last.v[i]!) ? b.v[i]! : last.v[i]!;
      }
    } else {
      this.patches.push({ lo, hi, v: [...b.v], age: 0 });
      this.fresh = 0;
    }
    return true;
  }

  private drift(dt: number, wind: Vec3): void {
    this.fresh += dt;
    const { lasts } = this.shape;
    for (const p of this.patches) {
      // The newest one stays young as long as things are put into it.
      if (p !== this.patches.at(-1) || this.fresh > 0.25) p.age += dt;
      const k = Math.exp(-p.age * 0.9);
      for (let i = 0; i < 3; i++) {
        const v = wind[i]! * 0.85 + p.v[i]! * k;
        const out = (0.45 + 0.25 * Math.abs(p.v[i]!) * k) * dt;
        p.lo[i]! += Math.min(v, wind[i]! * 0.3) * dt - out;
        p.hi[i]! += Math.max(v, wind[i]! * 0.3) * dt + out;
      }
    }
    this.patches = this.patches.filter((p) => p.age < lasts);
  }

  /** Moves the air on. With nothing in it there is nothing to do. */
  step(encoder: GPUCommandEncoder, passes: PlumePasses, noise: GPUTexture, smp: GPUSampler, dt: number, a: PlumeAir): void {
    const { device, shape, head, ints } = this;
    const { n, tall, cell, rise } = shape;
    this.middle = [...a.at];
    if (dt <= 0) return;
    this.drift(dt, a.wind);
    for (let i = 0; i < 3; i++) this.swept[i]! += a.wind[i]! * 0.4 * dt;
    if (!this.patches.length) {
      this.waiting = 0;
      this.asleep = true;
      return;
    }
    // The block goes along in steps of two cells, so that the coarser light always covers the same pairs.
    const lowest = (v: number) => Math.round((v - (n * cell) / 2) / (2 * cell)) * 2 * cell;
    const low: [number, number] = [lowest(a.at[0]), lowest(a.at[2])];
    // After a rest, what is still stored is long gone.
    const before = this.asleep ? [low[0] + 1e5, low[1] + 1e5] : this.low;
    if (this.asleep) this.awake = null;
    this.asleep = false;
    this.low = low;
    this.bound(a.ground);
    head.set([...low, ...before, ...a.wind, dt, ...a.carV, a.time, ...this.lo, this.waiting, ...this.hi, shape.sinks], 0);
    head.set(a.car, 20);
    ints.set([n, tall], 36);
    head.set([cell, rise, n * cell, tall * rise, n * cell, shape.fades, ...a.tail, ...this.swept, shape.torn], 38);
    const [busy, asleep] = this.rouse([Math.round(low[0] / cell), Math.round(low[1] / cell)], a.body, a.ground);
    device.queue.writeBuffer(this.params, 0, head);
    if (this.waiting) device.queue.writeBuffer(this.blows, 0, this.data, 0, this.waiting * FLOATS);
    this.waiting = 0;
    const [now, next] = this.air;
    const y = tall / 4;
    const { params: plume, press, tiles, rows, roofs } = this;
    const pass = encoder.beginComputePass({ label: 'snow in the air' });
    passes.wake.dispatch(pass, { plume, roofs, rows }, Math.ceil((n / TILE) ** 2 / 16));
    if (asleep) passes.rest.dispatch(pass, { plume, press, tiles, rows, dst: now }, asleep * 2, y, 2);
    passes.move.dispatch(pass, { plume, blows: this.blows, airTex: now, smp, noiseTex: noise, heightTex: a.height, hullTex: a.hull, dst: next, tiles, rows }, busy * 2, y, 2);
    passes.gather.dispatch(pass, { plume, press, airTex: next, tiles, rows }, busy * 2, y, 2);
    for (let i = 0; i < shape.turns; i++) for (const turn of passes.settle) turn.dispatch(pass, { plume, press, tiles, rows }, busy, y, 2);
    passes.steer.dispatch(pass, { plume, press, airTex: next, dst: now, tiles, rows }, busy * 2, y, 2);
    passes.roof[0].dispatch(pass, { plume, roofs, airTex: now, rows }, n / 16, n / 16);
    passes.roof[1].dispatch(pass, { plume, roofs, heightTex: a.height }, n / 16, n / 16);
    pass.end();
  }

  /**
   * Tells the graphics chip which tiles may be awake; it looks for itself where there still is dust in them. Returns how many
   * may be, and how many no longer can be.
   */
  private rouse(first: [number, number], body: Vec3, ground: (x: number, z: number) => number): [busy: number, asleep: number] {
    const { n, cell, rise, tall } = this.shape;
    const m = n / TILE;
    const car = { lo: body.map((v) => v - BODY) as Vec3, hi: body.map((v) => v + BODY) as Vec3 };
    // What is thrown up in this step has to find its cells awake, as wide as plume-move.wgsl spreads it.
    let high = OVER;
    const thrown = Array.from({ length: this.waiting }, (_, k): Box => {
      const [ax, ay, az, r, bx, by, bz] = this.data.subarray(k * FLOATS, k * FLOATS + 7) as unknown as number[] & [number, number, number, number, number, number, number];
      const out = 2.45 * r;
      high = Math.max(high, Math.max(ay, by) + out - Math.min(ground(ax, az), ground(bx, bz)));
      return { lo: [Math.min(ax, bx) - out, 0, Math.min(az, bz) - out], hi: [Math.max(ax, bx) + out, 0, Math.max(az, bz) + out] };
    });
    const awake = awakeTiles([...this.patches, ...thrown, car], first, n, cell);
    const must = awakeTiles([...thrown, car], first, n, cell);
    const all = Array.from(awake, (_, i) => i);
    // After a rest, everything that is still stored is old.
    const list = [...all.filter((i) => awake[i]), ...all.filter((i) => !awake[i] && (this.awake?.[i] ?? 1))];
    const busy = awake.reduce((s, v) => s + v, 0);
    const afresh = !this.awake;
    this.awake = awake;
    this.device.queue.writeBuffer(this.tiles, 0, Uint32Array.from(list, (i) => (i % m) | (Math.floor(i / m) << 16)));
    const { ints } = this;
    ints.set([...first, ...first.map((v) => ((v % n) + n) % n), m, busy, Math.min(Math.ceil(high / rise) + ROUND, tall), afresh ? 1 : 0], 52);
    ints.fill(0, 60);
    for (const i of all) {
      ints[60 + (i >> 5)]! |= awake[i]! << (i & 31);
      ints[76 + (i >> 5)]! |= must[i]! << (i & 31);
    }
    return [busy, list.length - busy];
  }

  /** Works out how much light arrives in the cloud; needs the shadows of this frame. */
  shine(encoder: GPUCommandEncoder, light: Compute, smp: GPUSampler): void {
    const { n, tall } = this.shape;
    light.run(encoder, { plume: this.params, airTex: this.now, smp, dst: this.light }, n / 8, tall / 8, n / 8);
  }

  private bound(ground: (x: number, z: number) => number): void {
    const { lo, hi, low, across } = this;
    const { tall, rise, cell } = this.shape;
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(...this.patches.map((p) => p.lo[i]!));
      hi[i] = Math.max(...this.patches.map((p) => p.hi[i]!));
    }
    for (const [i, k] of [[0, 0], [2, 1]] as const) {
      lo[i] = clamp(lo[i]!, low[k], low[k] + across);
      hi[i] = clamp(hi[i]!, low[k], low[k] + across);
    }
    // It lies on the ground, whatever that does.
    let [least, most] = [1e9, -1e9];
    for (let j = 0; j <= 6; j++)
      for (let i = 0; i <= 6; i++) {
        const y = ground(lo[0] + ((hi[0] - lo[0]) * i) / 6, lo[2] + ((hi[2] - lo[2]) * j) / 6);
        least = Math.min(least, y);
        most = Math.max(most, y);
      }
    lo[1] = Math.max(lo[1], least - cell);
    hi[1] = clamp(hi[1], lo[1], most + tall * rise);
  }

  destroy(): void {
    for (const t of [...this.air, this.light, this.press, this.blows, this.tiles, this.rows, this.roofs, this.params]) t.destroy();
  }
}

/** The block that takes what wheels and bumper throw up. */
export function plumeShape(n: number): PlumeShape {
  const cell = { 64: 0.44, 96: 0.36, 128: 0.31, 160: 0.27 }[n] ?? 29 / n;
  return { n, tall: n / 4, cell, rise: cell / 2, sinks: 0.22, fades: 0.16, torn: 0.5, lasts: 9, turns: Math.round(n / 14) };
}
