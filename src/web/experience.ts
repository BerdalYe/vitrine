import { createGPU, UnsupportedError, type GPU } from '../core/gpu';
import type { Engine } from '../engine';
import { LEVELS, type Level } from '../render/quality';
import { benchmark, chooseLevel, Climber, Governor, Pacer } from './governor';

/** What a page needs from whatever draws its picture. */
export interface Drawable {
  readonly gpu: GPU;
  readonly quality: { scale: number; minScale: number; maxScale?: number; maxPixelRatio: number; maxPixels: number };
  dynamicScale: number;
  /** 0 while drawing live, up to 1 while a still picture gets finer. */
  readonly refinement: number;
  readonly traceBudget: number;
  setTraceBudget(rays: number): void;
  setLevel(level: Level): Promise<void>;
  render(dt: number): void;
  destroy(): void;
}

export interface Stage<E extends Drawable = Engine> {
  engine: E;
  /** Called before each frame. `dt` is in seconds and never more than 1/20. */
  update(dt: number, view: View): void;
  /** Called after the quality level changed. */
  levelChanged?(level: Level): void;
  /** The visitor is moving something themselves. Time then runs even for those who asked for less motion. */
  readonly moving?: boolean;
  destroy?(): void;
}

export interface View {
  /** Size of the canvas in CSS pixels. */
  width: number;
  height: number;
  aspect: number;
  /** The visitor asked for less motion, in their system or with `setCalm`. */
  calm: boolean;
}

export interface ExperienceOptions<E extends Drawable = Engine> {
  canvas: HTMLCanvasElement;
  /** Builds the scene. Runs again if the browser resets the GPU. */
  create(gpu: GPU, level: Level): Promise<Stage<E>>;
  /** WebGPU is missing or failed. Show the still version. */
  onFallback(reason: string): void;
  /** The first picture is on screen. */
  onReady?(experience: Experience<E>): void;
  level?: Level | 'auto';
  /** Lets the automatic choice climb while there is time to spare, up to here. Left out, it only ever steps down. */
  climb?: { most: Level; handheld: Level };
  /** A name under which this browser remembers the level that suited it. */
  remember?: string;
  /** True while the page covers the picture completely. Nothing is drawn then, which saves the battery. */
  covered?(): boolean;
}

const FRAME_BUDGET = 15;

/** Runs a scene on a page: picks a quality level, sizes the canvas, holds the frame rate, survives resets. */
export class Experience<E extends Drawable = Engine> {
  stage: Stage<E> | null = null;
  level: Level = 'low';
  /** GPU speed measured at start, billions of operations per second; 0 before that. */
  speed = 0;
  private auto = true;
  private governor: Governor | null = null;
  private readonly climber: Climber;
  private calmChoice: boolean | null = null;
  private readonly calmQuery = matchMedia('(prefers-reduced-motion: reduce)');
  private raf = 0;
  private last = 0;
  /** Frames handed to the GPU and not finished yet. */
  private pending = 0;
  private latency = 0;
  private resets = 0;
  private readonly pacer = new Pacer(handheld());
  /** Frames drawn so far, and those of them that came later than their turn. */
  readonly frames = { drawn: 0, late: 0 };
  /** Milliseconds between the last frames, a ring that `frames.drawn` runs round in. */
  readonly intervals = new Float32Array(180);
  private busy = false;
  private changing: Promise<unknown> = Promise.resolve();
  private dead = false;
  private readonly sizes: ResizeObserver;

  constructor(private readonly o: ExperienceOptions<E>) {
    if (o.level && o.level !== 'auto') {
      this.level = o.level;
      this.auto = false;
    }
    const most = o.climb ? LEVELS.indexOf(handheld() ? o.climb.handheld : o.climb.most) : -1;
    this.climber = new Climber(LEVELS.slice(0, most + 1));
    this.sizes = new ResizeObserver(() => this.fit());
    this.sizes.observe(o.canvas);
    void this.start(true);
  }

  get calm(): boolean {
    return this.calmChoice ?? this.calmQuery.matches;
  }
  /** Overrides the system's reduced-motion setting for this visit. */
  setCalm(calm: boolean): void {
    this.calmChoice = calm;
  }
  get isAuto(): boolean {
    return this.auto;
  }
  /** Smoothed time per frame, ms. */
  get milliseconds(): number {
    return this.governor?.milliseconds ?? 0;
  }

  async setLevel(level: Level | 'auto'): Promise<void> {
    this.auto = level === 'auto';
    // A change that is under way goes first, or this one would be lost.
    while (this.busy) await this.changing;
    await this.apply(level === 'auto' ? this.guess() : level);
  }

  /** Pictures a second to stay at, `Infinity` for as many as the screen shows, or `null` to choose what is steady. */
  get rate(): number | null {
    return this.pacer.wish;
  }
  set rate(wish: number | null) {
    this.pacer.wish = wish;
    this.governor?.reset();
  }
  /** Call this when the engine's settings have changed: what was learnt about its speed no longer holds. */
  retuned(): void {
    if (!this.stage) return;
    this.stage.engine.dynamicScale = 1;
    this.governor?.reset();
    this.pacer.usual();
    this.fit();
  }

  destroy(): void {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.sizes.disconnect();
    this.stage?.destroy?.();
    this.stage?.engine.destroy();
  }

  /** `first` measures the device; after a reset the level is already known. */
  private async start(first: boolean): Promise<void> {
    try {
      const gpu = await createGPU(this.o.canvas);
      let gone = false;
      void gpu.lost.then((why) => {
        gone = true;
        this.lost(why);
      });
      if (first && this.auto) {
        this.speed = await benchmark(gpu);
        this.level = this.guess();
      }
      this.stage = await this.o.create(gpu, this.level);
      if (this.dead || gone) return;
      this.govern();
      this.fit();
      this.last = performance.now();
      // The first guess is on trial like any other level.
      if (this.auto && this.o.climb) this.climber.began(this.level, this.last);
      this.raf = requestAnimationFrame(this.frame);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (!this.dead && !gone) this.o.onReady?.(this);
    } catch (e) {
      if (!(e instanceof UnsupportedError)) console.error(e);
      if (!this.dead) this.fallBack((e as Error).message);
    }
  }

  /** What suited this device last time, or else what its speed suggests. */
  private guess(): Level {
    const best = chooseLevel(this.speed, handheld());
    if (!this.o.remember) return best;
    try {
      const kept = localStorage.getItem(this.o.remember) as Level | null;
      return kept && LEVELS.includes(kept) ? kept : best;
    } catch {
      return best;
    }
  }
  private keep(level: Level): void {
    if (!this.o.remember || !this.auto) return;
    try {
      localStorage.setItem(this.o.remember, level);
    } catch { /* private windows may refuse */ }
  }

  private lost(why: string): void {
    cancelAnimationFrame(this.raf);
    this.stage?.destroy?.();
    this.stage = null;
    this.pending = 0;
    this.latency = 0;
    if (this.dead) return;
    // Phones reset the GPU when they run short of memory, so come back lighter; give up the second time.
    if (this.resets++ > 0) return this.fallBack(why);
    // That holds for a level picked by hand too: it was too much for this device.
    this.climber.gaveUp(this.level);
    this.level = LEVELS[Math.max(0, LEVELS.indexOf(this.level) - 1)]!;
    this.keep(this.level);
    void this.start(false);
  }

  private fallBack(reason: string): void {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.sizes.disconnect();
    this.o.onFallback(reason);
  }

  private govern(): void {
    this.governor = new Governor(this.stage!.engine, this.pacer.budget, () => {
      const lighter = this.auto && this.down();
      if (!lighter && !this.busy && this.pacer.slower()) this.governor!.reset();
    }, (share) => {
      if (this.pacer.slow) {
        // The chip has cooled down, or the other program that kept it busy is gone.
        if (share < 0.46) {
          this.pacer.usual();
          this.governor!.reset();
        }
        return;
      }
      const next = this.auto && !document.hidden ? this.climber.up(this.level, share) : null;
      if (next) void this.apply(next).then(() => {
        this.climber.began(next, performance.now());
        this.keep(next);
      });
    });
  }

  /** Goes to the next lighter level, if there is one. */
  private down(): boolean {
    const lower = LEVELS[LEVELS.indexOf(this.level) - 1];
    if (!lower || this.busy) return false;
    this.climber.gaveUp(this.level);
    void this.apply(lower);
    this.keep(lower);
    return true;
  }

  private async apply(level: Level): Promise<void> {
    const stage = this.stage;
    if (!stage || this.busy || level === this.level) return;
    this.busy = true;
    try {
      const change = stage.engine.setLevel(level);
      this.changing = change.catch(() => {}).then(() => Promise.resolve());
      await change;
      this.level = level;
      stage.levelChanged?.(level);
      this.retuned();
    } finally {
      this.busy = false;
    }
  }

  private fit(): void {
    const { canvas } = this.o;
    const q = this.stage?.engine.quality;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (!q || w < 1 || h < 1) return;
    const r = Math.min(devicePixelRatio || 1, q.maxPixelRatio, Math.sqrt(q.maxPixels / (w * h)));
    const [pw, ph] = [Math.max(1, Math.round(w * r)), Math.max(1, Math.round(h * r))];
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
  }

  private readonly frame = (now: number): void => {
    if (this.dead || !this.stage) return;
    this.raf = requestAnimationFrame(this.frame);
    const due = this.pacer.tick(now);
    // Let a graphics chip that is behind catch up. Piling on more frames would only make scrolling lag.
    if (due && this.pending > 1) this.pacer.hold();
    if (!due || this.pending > 1) return;
    const interval = now - this.last;
    this.last = now;
    if (this.governor) {
      this.governor.budget = this.pacer.budget;
      this.governor.refresh = this.pacer.refresh;
      this.governor.extra = !this.pacer.trying;
    }
    if (this.o.covered?.()) return;
    this.intervals[this.frames.drawn++ % this.intervals.length] = interval;
    if (this.pacer.refresh && interval > this.pacer.refresh * (this.pacer.stride + 0.5)) this.frames.late++;
    const { canvas } = this.o;
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    if (width < 1 || height < 1) return;
    const { engine } = this.stage;
    const dt = Math.min(Math.max(interval, 0) / 1000, 1 / 20);
    this.stage.update(dt, { width, height, aspect: width / height, calm: this.calm });
    engine.render(this.calm && !this.stage.moving ? 0 : dt);

    // A light GPU finishes well inside the frame, a loaded one makes frames themselves late:
    // the smaller of the two numbers is the real cost.
    if (this.latency > 0) {
      const ms = Math.min(this.latency, interval);
      if (engine.refinement < 1) {
        this.governor?.sample(ms);
        const best = !this.auto || !this.climber.up(this.level, ms / this.pacer.budget);
        this.pacer.cost(ms, best && engine.dynamicScale >= 1);
        if (this.auto && !this.busy && this.climber.fails(engine.dynamicScale, now)) this.down();
      }
      else if (ms < FRAME_BUDGET * 0.7) engine.setTraceBudget(engine.traceBudget * 1.15 + 1);
      else if (ms > FRAME_BUDGET * 1.2) engine.setTraceBudget(engine.traceBudget * 0.75);
      this.latency = 0;
    }
    this.pending++;
    const t = performance.now();
    void engine.gpu.device.queue.onSubmittedWorkDone().then(() => {
      if (this.stage?.engine !== engine) return;   // a device that was lost since
      this.pending--;
      this.latency = performance.now() - t;
    }, () => {});
  };
}

function handheld(): boolean {
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 1100;
}
