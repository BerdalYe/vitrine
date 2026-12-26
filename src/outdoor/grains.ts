import type { Compute } from '../core/pass';
import type { Vec3 } from '../math/vec';

/** A handful of snow thrown into the air within one frame. */
export interface Burst {
  at: Vec3;
  /** Metres a second. */
  v: Vec3;
  /** How many of them, for a device that shows ten thousand; others get their share. */
  count: number;
  /** How far apart they begin, metres each way, and how much their speeds differ. */
  spread: Vec3;
  scatter: Vec3;
  /** How coarse it is: the largest crumbs, metres. Most are much smaller; the wisps of powder between them are several times as wide. */
  size: number;
  /** Seconds. */
  life: number;
}

/** The car in the way: its solid shape, where it is (world to car), and how fast it goes. */
export interface Obstacle { hull: GPUTexture; smp: GPUSampler; inverse: ArrayLike<number>; velocity: Vec3 }

const BURSTS = 32;
const FLOATS = 16;
const GROUP = 64;
const HEAD = 128;

/** Wisps and crumbs of snow, too many for the processor. They live in a ring: new ones take the place of the oldest. */
export class Grains {
  readonly buffer: GPUBuffer;
  private readonly bursts: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly data = new Float32Array(BURSTS * FLOATS);
  private readonly head = new ArrayBuffer(HEAD);
  private waiting = 0;
  private fresh = 0;
  private owed = 0;
  private next = 0;
  private turn = 0;
  /** Seconds until the last of them is gone. */
  private left = 0;
  /** What each frame threw, oldest first: how many, and until when some of them may still fly. */
  private readonly thrown: { count: number; until: number }[] = [];
  private clock = 0;
  /** The longest life of what waits to be thrown. */
  private longest = 0;

  constructor(private readonly device: GPUDevice, readonly max: number) {
    const store = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.buffer = device.createBuffer({ label: 'grains', size: Math.max(max, 1) * 48, usage: store });
    this.bursts = device.createBuffer({ label: 'bursts', size: this.data.byteLength, usage: store });
    this.params = device.createBuffer({ label: 'grain params', size: HEAD, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** Any of them in the air? */
  get flying(): boolean {
    return this.left > 0;
  }

  /**
   * The stretches of the ring that may hold grains in the air, in the order they lie in it. All others are gone, and
   * looking at each of them only to find that out takes the graphics chip longer than drawing those that are left.
   */
  get alive(): { first: number; count: number }[] {
    const { max, next } = this;
    const count = Math.min(this.thrown.reduce((sum, t) => sum + t.count, 0), max);
    const first = (next - count + max) % Math.max(max, 1);
    if (!count || this.left <= 0) return [];
    return first + count <= max ? [{ first, count }] : [{ first: 0, count: first + count - max }, { first, count: max - first }];
  }

  add(b: Burst): void {
    // What is less than a whole grain waits for the next one, whoever throws it.
    this.owed += (b.count * this.max) / 10_000;
    // Never more than a third of all at once: those before them are still in the air.
    const n = Math.min(Math.floor(this.owed), Math.floor(this.max / 3) - this.fresh);
    if (n < 1 || this.waiting >= BURSTS) return;
    this.owed = Math.min(this.owed - n, 1);
    this.data.set([...b.at, this.fresh, ...b.v, n, ...b.spread, b.size, ...b.scatter, b.life], this.waiting++ * FLOATS);
    this.fresh += n;
    this.left = Math.max(this.left, b.life);
    this.longest = Math.max(this.longest, b.life);
  }

  step(encoder: GPUCommandEncoder, pass: Compute, dt: number, wind: Vec3, heightTex: GPUTexture, time: number, car: Obstacle): void {
    if (dt <= 0 || this.left <= 0 || !this.max) return;
    const { device } = this;
    if (this.waiting) device.queue.writeBuffer(this.bursts, 0, this.data, 0, this.waiting * FLOATS);
    const f = new Float32Array(this.head);
    const u = new Uint32Array(this.head);
    f[0] = dt;
    u.set([this.next, this.fresh, this.waiting], 1);
    f.set([...wind, time], 4);
    u.set([this.max, ++this.turn], 8);
    f.set(car.inverse, 12);
    f.set(car.velocity, 28);
    device.queue.writeBuffer(this.params, 0, this.head);
    pass.run(encoder, { grains: this.buffer, bursts: this.bursts, params: this.params, heightTex, hullTex: car.hull, smp: car.smp }, Math.ceil(this.max / GROUP));
    this.next = (this.next + this.fresh) % this.max;
    this.clock += dt;
    // Counted out on the graphics chip in coarser numbers than here: a little to spare.
    if (this.fresh) this.thrown.push({ count: this.fresh, until: this.clock + this.longest + 0.1 });
    // One that lives longer keeps those thrown after it in the list: they lie in one row.
    while (this.thrown.length && this.thrown[0]!.until < this.clock) this.thrown.shift();
    this.longest = 0;
    this.left -= dt;
    this.waiting = this.fresh = 0;
  }

  destroy(): void {
    for (const b of [this.buffer, this.bursts, this.params]) b.destroy();
  }
}
