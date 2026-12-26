import { Compute, Uniform, type PassContext } from '../core/pass';
import type { GPU } from '../core/gpu';
import type { Level } from '../render/quality';

export interface Adjustable {
  dynamicScale: number;
  /** `maxScale` lets a fast chip draw more than one dot for each on the screen. */
  readonly quality: { scale: number; minScale: number; maxScale?: number };
}

/**
 * Keeps the frame rate steady by trading resolution, a few percent at a time. Watches a running
 * average so that one slow frame changes nothing, and waits after each change to see its effect.
 */
export class Governor {
  private average = 0;
  private frames = 0;
  private floorTime = 0;
  /** Samples in a row, at full resolution, that left most of the time unused. */
  private idle = 0;
  /** Follows sudden load sooner than `average`. */
  private quick = 0;
  /** Time between refreshes of the screen, ms, or 0. */
  refresh = 0;
  /** More than one dot for each on the screen is allowed. */
  extra = true;

  constructor(
    private readonly engine: Adjustable,
    /** Longest acceptable time per frame, ms. */
    public budget: number,
    /** Called once when even the lowest resolution of this level is too slow. */
    private readonly onTooSlow: () => void = () => {},
    /** Called when the chip has been this far from busy for a while. The number is the share of the budget it needs. */
    private readonly onSpare: (share: number) => void = () => {},
  ) {}

  get milliseconds(): number {
    return this.average;
  }

  reset(): void {
    this.average = 0;
    this.quick = 0;
    this.frames = 0;
    this.floorTime = 0;
    this.idle = 0;
  }

  sample(ms: number): void {
    if (!(ms > 0) || ms > 1000) return;   // a hidden tab or a stall says nothing about speed
    this.average = this.average ? this.average + (ms - this.average) * 0.1 : ms;
    this.quick = this.quick ? this.quick + (Math.min(ms, this.quick * 2) - this.quick) * 0.22 : ms;
    const e = this.engine;
    const share = this.average / this.budget;
    this.idle = share < 0.55 && e.dynamicScale >= 1 ? this.idle + 1 : 0;
    if (this.idle >= 150) {
      this.idle = 0;
      this.onSpare(share);
    }
    const top = this.extra ? Math.max(1, (e.quality.maxScale ?? 0) / e.quality.scale) : 1;
    const floor = Math.min(1, e.quality.minScale / e.quality.scale);
    this.frames++;
    // Far too slow: every moment of it is seen, so go most of the way at once.
    if (this.frames >= 10 && this.quick > this.budget * 1.45 && e.dynamicScale > floor + 0.02) {
      e.dynamicScale = Math.max(floor, Math.floor(e.dynamicScale * Math.max(0.65, Math.sqrt(this.budget / this.quick)) * 40) / 40);
      this.average = this.quick = this.budget;
      this.frames = 0;
      return;
    }
    if (this.frames < 24) return;
    if (this.average > this.budget * 1.04) {
      if (e.dynamicScale <= floor + 0.02) {          // rounding may leave it a little above
        this.floorTime += this.frames * this.average;
        this.frames = 0;
        if (this.floorTime > 2500) {
          this.floorTime = 0;
          this.onTooSlow();
        }
        return;
      }
      // Cost follows pixel count, so step by the square root of the overshoot, within reason.
      e.dynamicScale = Math.max(floor, e.dynamicScale * Math.max(0.8, Math.sqrt((this.budget * 0.94) / this.average)));
    } else if (e.dynamicScale >= 1 && this.onTheEdge(this.average)) {
      e.dynamicScale *= 0.95;
    } else if (e.dynamicScale >= 0.94 && this.onTheEdge(this.average * 1.1)) {
      this.floorTime = 0;
      return;
    } else if (this.average < this.budget * 0.72 && e.dynamicScale < 1) {
      e.dynamicScale = Math.min(1, e.dynamicScale * 1.05);
    } else if (this.average < this.budget * 0.5 && e.dynamicScale < top) {
      e.dynamicScale = Math.min(top, e.dynamicScale * 1.05);
    } else if (this.average > this.budget * 0.75 && e.dynamicScale > 1) {
      // Extra dots are a luxury: give them back long before anything stutters.
      e.dynamicScale = Math.max(1, e.dynamicScale * 0.92);
    } else {
      this.floorTime = 0;
      return;
    }
    e.dynamicScale = Math.round(e.dynamicScale * 40) / 40;
    this.frames = 0;
  }

  /** Pictures that take almost exactly as long as a refresh are shown now at one, now at the next: uneven for no reason. */
  private onTheEdge(ms: number): boolean {
    if (!this.refresh) return false;
    const k = Math.round(ms / this.refresh);
    return k > 0 && k * this.refresh < this.budget && Math.abs(ms / this.refresh / k - 1) < 0.075;
  }
}

const BENCH = /* wgsl */ `
struct Params { rounds: u32, a: u32, b: u32, c: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read_write> sink: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  var v = vec4f(f32(id.x) * 1e-5, 0.37, 0.71, 1.13);
  for (var i = 0u; i < params.rounds; i++) {
    v = v.yzwx * vec4f(0.9998, 1.0001, 0.9997, 1.0002) + vec4f(1e-3, -2e-3, 1e-3, 2e-3);
    v = v * v.wxyz + vec4f(0.11, -0.07, 0.05, 0.03);
    v = fract(v);
  }
  sink[id.x % 64u] = v.x + v.y + v.z + v.w;
}`;
const INVOCATIONS = 64 * 4096;
const FLOPS_PER_ROUND = 20;

/** Billions of operations per second this GPU sustains, from a workload of a few milliseconds. */
export async function benchmark(gpu: GPU): Promise<number> {
  const { device } = gpu;
  const layout = device.createBindGroupLayout({ entries: [] });
  const group = device.createBindGroup({ layout, entries: [] });
  const ctx: PassContext = { device, sceneLayout: layout, sceneGroup: group, sceneGroupBare: group, pending: [] };
  const kernel = new Compute(ctx, 'benchmark', BENCH);
  await Promise.all(ctx.pending);
  const sink = device.createBuffer({ size: 256, usage: GPUBufferUsage.STORAGE });
  const params = new Uniform(device, 'benchmark', 4);
  const run = async (rounds: number) => {
    params.set([0, 0, 0, 0], { 0: rounds });
    const encoder = device.createCommandEncoder();
    kernel.run(encoder, { params: params.buffer, sink }, INVOCATIONS / 64);
    await device.queue.onSubmittedWorkDone();
    const t = performance.now();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    return performance.now() - t;
  };
  await run(8); // wakes the GPU from idle clocks
  let rounds = 32;
  let ms = await run(rounds);
  while (ms < 8 && rounds < 1 << 16) {
    rounds *= ms < 1 ? 8 : 3;
    ms = await run(rounds);
  }
  sink.destroy();
  params.buffer.destroy();
  return (INVOCATIONS * rounds * FLOPS_PER_ROUND) / (ms * 1e6);
}

/** Decides when to try the next level up, and never tries one again that has proved too much. */
export class Climber {
  private readonly tooMuch = new Set<Level>();
  /** The level that is on trial, with the time it began. */
  private trial: { level: Level; since: number } | null = null;

  constructor(private readonly levels: readonly Level[]) {}

  /** The chip needs only this `share` of its time: which level to try, if any. */
  up(level: Level, share: number): Level | null {
    const next = this.levels[this.levels.indexOf(level) + 1];
    // Each step up costs about twice as much, the last one nearly three times.
    if (!next || this.tooMuch.has(next) || share > (next === 'ultra' ? 0.32 : 0.46)) return null;
    return next;
  }
  began(level: Level, now: number): void {
    this.trial = { level, since: now };
  }
  /** `scale` is the resolution left over. True when the level on trial has to go back. */
  fails(scale: number, now: number): boolean {
    const t = this.trial;
    // The first moments say little: pictures are still on their way to the chip.
    if (!t || now - t.since < 2500) return false;
    if (scale < 0.8) {
      this.tooMuch.add(t.level);
      this.trial = null;
      return true;
    }
    if (now - t.since > 12_000) this.trial = null;
    return false;
  }
  /** The level did not hold, whenever it was reached. */
  gaveUp(level: Level): void {
    this.tooMuch.add(level);
    this.trial = null;
  }
}

/** How many refreshes of the screen each picture stays at most: as many as fit into a sixtieth of a second. */
const turnsFor = (refresh: number) => Math.max(1, Math.floor(17.2 / refresh));

/**
 * Time a frame may take on a screen that refreshes every `refresh` ms when each picture stays for `turns` of them.
 * A frame that misses its turn waits for the next one, which the eye sees as a stutter.
 */
export function budgetFor(refresh: number, turns = turnsFor(refresh)): number {
  return Math.min(refresh * turns * 0.9, turns > turnsFor(refresh) ? 30 : 15);
}

/**
 * Hands out frames at an even beat. A chip that needs a little more than one refresh would otherwise deliver pictures after
 * one, two, one, two of them, which looks rougher than a steady two although it is faster on average.
 */
export class Pacer {
  /** Time between refreshes, ms; 0 until it is known. */
  refresh = 0;
  /** Refreshes for each picture. */
  stride = 1;
  private beats: number[] = [];
  private last = 0;
  private due = 0;
  private easy = 0;
  private late = 0;
  /** Frames that must be easy in a row before more of them are tried; more each time that did not last. */
  private patience = 240;
  private asked: number | null = null;

  /** `steady` stays near 60 pictures a second whatever the screen can do: more would only make a phone hot. */
  constructor(private readonly steady = false) {}

  /** Pictures a second that somebody has asked for, `Infinity` for as many as the screen shows; `null` leaves it to the pacer. */
  get wish(): number | null {
    return this.asked;
  }
  set wish(rate: number | null) {
    this.asked = rate;
    this.usual();
  }
  /** Refreshes for each picture when all is well: a screen can only leave out whole ones, so the nearest rate it has. */
  private get turns(): number {
    if (!this.refresh) return 1;
    return this.asked === null ? turnsFor(this.refresh) : Math.max(1, Math.round(1000 / this.asked / this.refresh));
  }

  /** Called at every refresh. True when it is time for a picture. */
  tick(now: number): boolean {
    const interval = now - this.last;
    this.last = now;
    // Watched all the time: phones change it while a page is open, and windows move to other screens.
    if (interval > 1 && interval < 100 && this.beats.push(interval) === 60) {
      // Only refreshes that came in time show the rate, so look at the quick ones.
      const refresh = this.beats.sort((x, y) => x - y)[7]!;
      this.beats = [];
      if (Math.abs(refresh - this.refresh) > refresh * 0.12) {
        this.refresh = refresh;
        this.usual();
      }
    }
    // Skipped refreshes count as well: the beat goes on by the clock.
    this.due -= this.refresh ? Math.max(1, Math.round(interval / this.refresh)) : 1;
    if (this.due > 0) return false;
    this.due = this.stride;
    return true;
  }
  /** The picture that was due could not be drawn: the next refresh will do. */
  hold(): void {
    this.due = 1;
  }
  /** Longest time a frame may take, ms. */
  get budget(): number {
    return this.refresh > 2 && this.refresh < 17.2 ? budgetFor(this.refresh, this.stride) : 15;
  }
  /** Fewer pictures than usual, because the chip cannot do more. */
  get slow(): boolean {
    return this.refresh > 0 && this.stride > this.turns;
  }
  /** Nothing is left to leave out. A steady 40 or 30 pictures a second look calmer than 45 that come and go. False at the end of that, too. */
  slower(): boolean {
    if (!this.refresh || this.refresh * (this.stride + 1) > 34.5) return false;
    this.stride++;
    return true;
  }
  /** Back to the usual beat, for another level or because the chip has recovered. */
  usual(): void {
    this.stride = this.turns;
    this.easy = this.late = 0;
  }
  /** Time to spare is about to go into more frames, so nothing else may use it. */
  get trying(): boolean {
    return this.easy > 0;
  }
  /** `ms` is what a frame costs. `best` says that the level is the finest for this chip, so time to spare may go into more frames. */
  cost(ms: number, best: boolean): void {
    const most = this.refresh ? turnsFor(this.refresh) : 1;
    if (this.asked !== null || most === 1 || this.steady || this.stride > most) return;
    // Up only for a chip that would do it with ease for seconds on end; back as soon as it no longer does.
    this.easy = best && this.stride > 1 && ms < this.refresh * (this.stride - 1) * 0.62 ? this.easy + 1 : 0;
    this.late = this.stride < most && ms > this.refresh * this.stride * 0.86 ? this.late + 1 : 0;
    if (this.easy > this.patience) {
      this.stride--;
      this.easy = 0;
    } else if (this.late > 20) {
      this.stride++;
      this.late = 0;
      this.patience *= 4;
    }
  }
}

/** First guess at a quality level. The governor corrects it from real frames. */
export function chooseLevel(gigaflops: number, handheld: boolean): Level {
  // Rather one too low: a picture that gets better after a few seconds is nicer than one that stutters.
  const level: Level = gigaflops < 350 ? 'low' : gigaflops < 1400 ? 'medium' : gigaflops < 6000 ? 'high' : 'ultra';
  // Phones and tablets reach their peak speed only until they get warm.
  return handheld && (level === 'high' || level === 'ultra') ? 'medium' : level;
}
