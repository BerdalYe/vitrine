import { createGPU, Experience, Follow, Pointer, progressAt, QUALITY, type Level, type Stage, type View } from '../../src';
import { capturing, exposeCapture, query } from '../harness';
import { aim, isTall } from './story';
import { Watch } from './watch';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const root = document.documentElement;
const canvas = $<HTMLCanvasElement>('#view');
const beats = [...document.querySelectorAll<HTMLElement>('.beat')];
const words = beats.map((b) => b.querySelector<HTMLElement>('.words')!);
const end = $('#made');
const shade = $('#shade');

let tops: number[] = [];
const measure = () => (tops = [...beats, end].map((e) => e.offsetTop));
/** Seconds since midnight where the visitor is. */
const now = () => {
  const d = new Date();
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
};

/** Turning the watch by hand: sideways drags anywhere on the page, up and down too with a mouse. */
class Hold {
  private at: [number, number] | null = null;
  private readonly goal: [number, number] = [0, 0];
  private readonly smooth = [new Follow(0, 0.22), new Follow(0, 0.22)] as const;
  private idle = 0;
  private readonly stop = new AbortController();

  constructor() {
    const o = { passive: true, signal: this.stop.signal } as const;
    const story = $('#story');
    story.addEventListener('pointerdown', (e) => {
      // A mouse on the words selects them, as anywhere else.
      if (e.button === 0 && !(e.pointerType === 'mouse' && (e.target as HTMLElement).closest('.words'))) this.at = [e.clientX, e.clientY];
    }, o);
    addEventListener('pointermove', (e) => {
      if (!this.at) return;
      const size = Math.min(innerWidth, 900);
      this.goal[0] += ((e.clientX - this.at[0]) / size) * 4;
      if (e.pointerType === 'mouse') this.goal[1] = Math.max(-0.7, Math.min(0.7, this.goal[1] + ((e.clientY - this.at[1]) / size) * 3));
      this.at = [e.clientX, e.clientY];
      this.idle = 0;
      root.classList.add('holding');
    }, o);
    const drop = () => {
      this.at = null;
      root.classList.remove('holding');
    };
    addEventListener('pointerup', drop, o);
    addEventListener('pointercancel', drop, o);
  }
  /** Lets go of the watch, which then drifts back to where the story wants it. */
  update(dt: number, moving: boolean): [number, number] {
    if (!this.at) this.idle += dt;
    if (!this.at && (moving || this.idle > 2.5)) {
      const k = Math.exp(-dt * (moving ? 5 : 1.4));
      this.goal[0] *= k;
      this.goal[1] *= k;
    }
    return [this.smooth[0].update(this.goal[0], dt), this.smooth[1].update(this.goal[1], dt)];
  }
  destroy(): void {
    this.stop.abort();
  }
}

/** The watch, the words beside it and the visitor's hand, driven by the scroll position. */
class Show implements Stage {
  readonly engine;
  private readonly progress = new Follow(0, 0.42);
  private readonly sway = [new Follow(0, 0.9), new Follow(0, 0.9)] as const;
  private readonly pointer = capturing ? null : new Pointer(canvas);
  private readonly hold = capturing ? null : new Hold();
  private shown = -1;
  private fading = false;

  constructor(readonly watch: Watch) {
    this.engine = watch.engine;
    this.progress.jump(progressAt(scrollY, tops));
  }

  update(dt: number, view: View): void {
    const goal = progressAt(scrollY, tops);
    if (view.calm) return this.updateCalm(Math.round(goal), view);
    if (this.shown >= 0) {
      this.shown = -1;
      this.progress.jump(goal);
      this.engine.cut();
    }
    const p = this.progress.update(goal, dt);
    const lean = this.pointer?.present && matchMedia('(hover: hover)').matches ? [this.pointer.x, this.pointer.y] : [0, 0];
    this.draw(p, now(), view, this.hold!.update(dt, Math.abs(goal - p) > 0.02), [this.sway[0].update(lean[0]!, dt), this.sway[1].update(lean[1]!, dt)]);
  }

  /** Reduced motion: one still view per section with a short fade between them. The hands move once a second. */
  private updateCalm(beat: number, view: View): void {
    if (beat !== this.shown && !this.fading) {
      const first = this.shown < 0;
      this.fading = true;
      canvas.classList.add('changing');
      setTimeout(() => {
        this.shown = beat;
        this.progress.jump(beat);
        this.engine.cut();
        this.fading = false;
        canvas.classList.remove('changing');
      }, first ? 0 : 260);
    }
    this.draw(this.shown < 0 ? this.progress.value : this.shown, Math.floor(now()) + 0.12, view);
  }

  draw(p: number, seconds: number, view: View, held: readonly [number, number] = [0, 0], sway: readonly [number, number] = [0, 0]): void {
    this.watch.setTime(seconds);
    aim(this.watch, this.engine.camera, p, view.aspect, held, sway);
    root.classList.toggle('tall', isTall(view.aspect));
    let most = 0;
    words.forEach((w, k) => {
      const d = Math.abs(p - k);
      const o = d > 0.42 ? 0 : Math.min(1, (0.42 - d) / 0.24);
      w.style.opacity = o.toFixed(3);
      w.style.visibility = o > 0 ? 'visible' : 'hidden';
      most = Math.max(most, o);
    });
    shade.style.opacity = most.toFixed(3);
  }

  destroy(): void {
    this.pointer?.destroy();
    this.hold?.destroy();
  }
}

/** The clock in the first paragraph. */
function tellTime(): void {
  const line = $('#time');
  const show = () => {
    const d = new Date();
    line.textContent = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    setTimeout(show, (60 - d.getSeconds()) * 1000 + 20);
  };
  show();
}

async function capture(): Promise<void> {
  const level = (query.get('level') as Level | null) ?? 'medium';
  let p = Number(query.get('p') ?? 0);
  // Ten past ten and 36 seconds, as every watch is photographed.
  let t = Number(query.get('t') ?? 10 * 3600 + 9 * 60 + 36.1);
  root.classList.add('live');
  root.classList.remove('loading');
  if (query.has('bare')) root.classList.add('bare');
  await document.fonts.ready;
  const gpu = await createGPU(canvas);
  const share = Number(query.get('px') ?? 1);
  canvas.width = Math.round(canvas.clientWidth * share);
  canvas.height = Math.round(canvas.clientHeight * share);
  const show = new Show(await Watch.create(gpu, level));
  const held: [number, number] = [Number(query.get('yaw') ?? 0), Number(query.get('pitch') ?? 0)];
  const view: View = { width: canvas.clientWidth, height: canvas.clientHeight, aspect: canvas.clientWidth / canvas.clientHeight, calm: false };
  show.engine.quality.probeShare = 1;
  // Time stands still for a picture unless the tool asks for it to run.
  const rate = Number(query.get('rate') ?? 0);
  exposeCapture(
    show.engine,
    (dt) => {
      t += dt * rate;
      show.draw(p, t, view, held);
      show.engine.render(dt);
    },
    (next) => {
      p = next;
      show.engine.cut();
    },
  );
}

function run(): void {
  measure();
  addEventListener('resize', measure);
  // The buttons steer the picture, so they leave once the text below it reaches them.
  new IntersectionObserver(([e]) => root.classList.toggle('reading', e!.isIntersecting), { rootMargin: '0px 0px -72px 0px' }).observe($('#made'));
  void document.fonts.ready.then(measure);
  const wanted = query.get('level') as Level | null;
  const quality = $<HTMLSelectElement>('#quality');
  const motion = $<HTMLButtonElement>('#motion');
  const experience = new Experience({
    canvas,
    level: wanted && wanted in QUALITY ? wanted : 'auto',
    create: async (gpu, level) => new Show(await Watch.create(gpu, level)),
    covered: () => scrollY >= tops[tops.length - 1]!,
    onReady(e) {
      root.classList.add('live');
      root.classList.remove('loading');
      $('#pieces').textContent = String((e.stage as Show).watch.pieces);
    },
    onFallback(reason) {
      console.info(`[vitrine] Showing stills: ${reason}`);
      root.classList.remove('live', 'loading');
      root.classList.add('stills');
      for (const w of words) w.removeAttribute('style');
    },
  });
  quality.addEventListener('change', () => void experience.setLevel(quality.value as Level | 'auto'));
  const label = () => {
    motion.textContent = experience.calm ? 'Play motion' : 'Pause motion';
  };
  motion.addEventListener('click', () => {
    experience.setCalm(!experience.calm);
    label();
  });
  label();
  setInterval(() => {
    const e = experience.stage?.engine;
    if (!e || document.hidden) return;
    const [w, h] = e.targets.render;
    $('#pixels').textContent = `${w} × ${h}`;
    $('#level').textContent = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' }[experience.level] + (experience.isAuto ? ', chosen automatically' : '');
    const ms = experience.milliseconds;
    $('#speed').textContent = ms ? `${ms.toFixed(1)} ms` : 'Measuring';
  }, 1000);
  Object.assign(window, { vitrineExperience: experience });
}

tellTime();
if (capturing) void capture();
else run();
