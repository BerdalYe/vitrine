import { mat4, type Mat4 } from '../math/mat';
import { clamp, smooth, v3, type Vec3 } from '../math/vec';

/** What leaves a pipe or a mouth at this moment. */
export interface Breath {
  from: Vec3;
  /** Which way it is blown, and how fast it is in the opening, m/s. */
  way: Vec3;
  v: number;
  /** Half the width of the opening, metres. */
  wide: number;
  /** How fast whatever breathes moves itself. */
  carries: Vec3;
  /** As what it hides, square metres each second. */
  much: number;
  /** Seconds it is to be seen in still air, if not as long as a motor's. */
  lasts?: number;
}
/** One place in the stream. It goes along with the air it is made of, and what lies between it and the next older one is its own. */
export interface Knot {
  p: Vec3;
  v: Vec3;
  /** Half the width of the stream there. */
  r: number;
  much: number;
  /** Seconds since it came out, and at what time that was: its curls are tied to it. */
  age: number;
  born: number;
  /** How much of it the cold, dry air has eaten, 0..1, and how fast it does that by itself, a second. */
  gone: number;
  fades: number;
  /** How far the car had driven then: the eddies behind it are tied to that. */
  driven: number;
  /** Nothing hangs between this one and the next older one. */
  torn: boolean;
}

/** So often a knot is tied, seconds, at least so often for each metre the stream is drawn out by, and so long it is to be seen. */
const EVERY = 1 / 14;
const APART = 0.24;
export const LASTS = 3;
export const KNOTS = 44;
/** For each knot on the graphics chip: place and half the width; how dense in its middle, how far gone, -1 where it is torn; its speed. */
export const NUMBERS = 12;
/** A stream takes in the air round it and widens by this much for each metre it shoots ahead of that air. */
export const WIDENS = 0.135;
/** After so many seconds the times begin anew. All curls repeat after a whole part of it, so nobody sees that. */
const TURNS = 64;
/** Breath in the frost is never a wall: through its middle, between the billows, one still sees what is behind. As what is lost over half its width. */
const THICK = 1.15;
/**
 * Behind a car that drives the air is torn up. As shares of its speed: how fast that makes the stream wider and throws it about, up
 * to about the size of the car itself. And how much of the stream each metre driven mixes with so much cold air that it is gone.
 */
const TORN = { wider: 0.125, about: 0.13, gone: 0.13, size: 0.85 };
const ROUND = (2 * Math.PI) / TURNS;
/** The car behind which it comes out, for the air: half its width, its height, its tail. */
const CAR = { x: 0.84, y: 1.15, front: -2, back: 1.93 };

export interface Around {
  wind: Vec3;
  ground: (x: number, z: number) => number;
  /** From the world into the car and back, and how fast that drives. */
  into?: Mat4;
  car?: Mat4;
  carV?: Vec3;
}

const swirl = (born: number, age: number, k: number): number =>
  0.62 * Math.sin(born * 44 * ROUND + k * 2.1 + age * 1.7) + 0.38 * Math.sin(born * 111 * ROUND + k * 4.7 - age * 2.9 + 1.3);

/** Eddies behind a car: large ones as wide as the car, which come off one side after the other, and smaller ones among them. */
const eddy = (k: Knot, speed: number, a: number): number => {
  const at = k.driven + k.age * speed * 0.35;
  return 0.6 * Math.sin(at * 1.07 + a * 2.2) + 0.4 * Math.sin(at * 2.9 + a * 4.1 + 0.8);
};

/**
 * Warm, wet breath in cold air: the vapour from the pipe, or the driver's own. It is one stream that shoots out, widens, slows
 * down, goes with the wind, curls and dissolves. It is not kept as a cloud in cells but as a thread of knots that travel with the
 * air: whatever pattern hangs on them is seen to flow.
 */
export class Fume {
  /** Newest first. */
  readonly knots: Knot[] = [];
  readonly data = new Float32Array((KNOTS + 1) * NUMBERS);
  count = 0;
  readonly lo: Vec3 = [0, 0, 0];
  readonly hi: Vec3 = [0, 0, 0];
  private fed: Breath | null = null;
  private last: Breath | null = null;
  private clock = 0;
  private since = 0;
  private driven = 0;
  private waiting = 0;

  /** This frame's breath. A frame without one ends the stream; what is out already flies on. */
  feed(b: Breath): void {
    this.fed = b;
  }
  clear(): void {
    this.knots.length = this.count = 0;
    this.fed = this.last = null;
  }
  get live(): boolean {
    return this.count > 1;
  }

  step(dt: number, o: Around): void {
    if (dt <= 0) return;
    const { knots, fed } = this;
    for (const k of knots) this.drift(k, dt, o);
    while (knots.length && (knots.at(-1)!.gone >= 1 || knots.length > KNOTS - 1)) knots.pop();
    const speed = o.carV ? v3.len(o.carV) : 0;
    if (fed) {
      const before = this.last && v3.dist(this.last.from, fed.from) < 6 ? this.last : null;
      if (!before) {
        this.waiting = 0;
        this.since = EVERY;
      }
      const every = Math.min(Math.max(APART / (0.4 * speed + 0.3 * fed.v + 0.01), 1 / 45), EVERY);
      const from = before?.from ?? fed.from;
      let left = dt;
      while (this.since + left >= every) {
        const step = Math.max(every - this.since, 0);
        left -= step;
        this.driven += speed * step;
        this.clock = (this.clock + step) % TURNS;
        const k: Knot = {
          p: v3.lerp(from, fed.from, 1 - left / dt), v: v3.mad(fed.carries, fed.way, fed.v), r: fed.wide,
          much: this.waiting + fed.much * step, age: 0, born: this.clock, torn: !before && this.waiting === 0,
          gone: 0, fades: 1 / (fed.lasts ?? LASTS), driven: this.driven,
        };
        if (left > 0) this.drift(k, left, o);
        if (knots.length >= KNOTS) knots.pop();
        knots.unshift(k);
        this.waiting = this.since = 0;
      }
      this.since += left;
      this.driven += speed * left;
      this.clock = (this.clock + left) % TURNS;
      this.waiting += fed.much * left;
    }
    this.last = fed;
    this.fed = null;
    this.pack();
  }

  /** One knot flies on: ahead of the air at first, then with it. */
  private drift(k: Knot, dt: number, o: Around): void {
    const { wind } = o;
    const h = k.p[1] - o.ground(k.p[0], k.p[2]);
    const own = o.into && mat4.point(o.into, k.p);
    // Near the ground there is less wind, right behind the car hardly any, and at speed the car drags the air there along.
    const behind = own ? clamp(own[2] - CAR.back, 0, 9) : 9;
    const lee = own && own[1] < CAR.y + 0.4 && Math.abs(own[0]) < 1.4 && own[2] > 0 ? Math.exp(-behind / 0.9) : 0;
    const wake = own && own[2] > 0 ? 0.62 * Math.exp(-behind / 3.2) : 0;
    const blows = (0.35 + 0.5 * smooth(0, 3, h)) * (1 - 0.75 * lee);
    const air = v3.mad(v3.scale(wind, blows), o.carV ?? [0, 0, 0], wake);
    const speed = o.carV ? v3.len(o.carV) : 0;
    const torn = own && own[2] > CAR.back - 0.4 ? speed * Math.exp(-behind / 14) * smooth(2.4, 1.2, h) : 0;
    let rel = v3.sub(k.v, air);
    const fast = v3.len(rel);
    const grown = (WIDENS * fast + TORN.wider * torn * clamp(1 - k.r / TORN.size) + 0.09 + 0.05 * Math.hypot(wind[0], wind[2]) * blows * smooth(0.1, 0.7, k.age)) * dt;
    // What it takes in has to be brought up to speed, too.
    rel = v3.scale(rel, k.r / (k.r + grown));
    k.r += grown;
    const warm = Math.min(0.075 / k.r, 1) * Math.exp(-k.age / 1.3);
    k.v = v3.add(air, rel);
    k.v[1] += 1.5 * warm * dt;
    const a = (0.07 + 0.09 * fast + 0.07 * Math.hypot(wind[0], wind[2]) * blows) * smooth(0.08, 0.6, k.age);
    const b = TORN.about * torn * smooth(0, 0.9, behind);
    k.p = v3.mad(k.p, [k.v[0] + a * swirl(k.born, k.age, 0) + b * eddy(k, speed, 0), k.v[1] + 0.7 * a * swirl(k.born, k.age, 1) + b * (0.7 * eddy(k, speed, 1) + 0.35), k.v[2] + a * swirl(k.born, k.age, 2) + b * eddy(k, speed, 2)], dt);
    k.age += dt;
    // Some of it holds out longer than the rest, so it ends in rags.
    k.gone += dt * (k.fades + TORN.gone * torn * (1 + 0.45 * eddy(k, 0, 3)));
    const floor = o.ground(k.p[0], k.p[2]) + 0.45 * k.r;
    if (k.p[1] < floor) {
      k.p[1] = floor;
      k.v[1] = Math.max(k.v[1], 0);
    }
    if (own && o.car) this.outside(k, o.into!, o.car);
    // It dissolves, sooner where the wind tears at it.
    k.much *= Math.exp(-dt * (0.35 + 0.16 * fast));
  }

  /** A car is solid: what the wind blows against it goes round it. */
  private outside(k: Knot, into: Mat4, car: Mat4): void {
    const q = mat4.point(into, k.p);
    const room = Math.min(k.r * 0.55, 0.3);
    if (q[1] > CAR.y + room || q[1] < 0.1 || q[2] < CAR.front - room || k.age < 0.06) return;
    const [x, z] = [CAR.x + room - Math.abs(q[0]), CAR.back + room - q[2]];
    if (x <= 0 || z <= 0) return;
    if (z < x) q[2] += z;
    else q[0] += x * (Math.sign(q[0]) || 1);
    k.p = mat4.point(car, q);
  }

  /** 0 white steam, 1 black smoke. */
  soot = 0;

  /** Ready for the graphics chip: see NUMBERS. */
  private pack(): void {
    const { knots, data, lo, hi } = this;
    const head: Knot[] = this.last && knots.length ? [{ ...knots[0]!, p: this.last.from, v: v3.mad(this.last.carries, this.last.way, this.last.v), r: this.last.wide, much: this.waiting, age: 0, born: this.clock, torn: false, gone: 0 }] : [];
    const all = [...head, ...knots].slice(0, KNOTS + 1);
    this.count = all.length;
    lo.fill(1e9);
    hi.fill(-1e9);
    if (all.length < 2) return void (this.count = 0);
    const dense = all.map((k, i) => {
      const n = all[i + 1];
      if (!n || k.torn) return 0;
      const long = Math.max(v3.dist(k.p, n.p), 0.25 * k.r, 0.01);
      const r = (k.r + n.r) / 2;
      return Math.min((5 * k.much) / (Math.PI * r * r * long), THICK / r);
    });
    let gone = 0;
    all.forEach((k, i) => {
      if (i && !all[i - 1]!.torn) gone += v3.dist(k.p, all[i - 1]!.p);
      // It leaves the pipe clear and hot, and turns white a finger's length on.
      const white = head.length ? smooth(0.01, 0.13, gone) : 1;
      const near = i && !all[i - 1]!.torn ? (k.torn || i === all.length - 1 ? dense[i - 1]! : (dense[i]! + dense[i - 1]!) / 2) : dense[i]!;
      data.set([...k.p, k.r, near * white, clamp(k.gone), k.torn ? -1 : 1, 0, ...k.v, 0], i * NUMBERS);
      const wide = k.r * 2.1;
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, k.p[a]! - wide);
        hi[a] = Math.max(hi[a]!, k.p[a]! + wide);
      }
    });
  }
}

