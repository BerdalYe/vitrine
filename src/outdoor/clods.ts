import { clamp, v3, type Vec3 } from '../math/vec';
import { DENSE } from './slab';

const FLOATS = 16;
const AIR = 1.29;

/** The car as a falling piece meets it: its place, its speed, and how high its skin is beside its middle line. */
export interface Anvil {
  /** World to car and back; columns as in every matrix here. */
  toCar: (p: Vec3) => Vec3;
  toWorld: (p: Vec3) => Vec3;
  turn: (v: Vec3) => Vec3;
  velocity: Vec3;
  /** Height of what lies there, snow included, or null beside the car. */
  skin: (x: number, z: number) => number | null;
  /** Takes in what has come to lie on it, litres. */
  keep?: (x: number, z: number, litres: number) => void;
}
interface Clod {
  at: Vec3; v: Vec3; size: Vec3;
  /** Which way it is turned, as a quaternion, and how it tumbles, radians a second. */
  q: [number, number, number, number]; spin: Vec3;
  seed: number; age: number;
  /** Of something else than snow: its colour, and how heavy it is, kilos a cubic metre. */
  of: Bit | null;
  /** Lies on the ground since; before that -1. */
  lain: number;
}
/** A bit of glass, plastic or paint. */
export interface Bit { color: Vec3; dense: number }
/** What broke when a piece hit the ground: for the powder that goes up. */
export interface Crash { at: Vec3; v: Vec3; litres: number }

/** A colour in eighteen bits, finer where it is dark. */
const packed = (c: Vec3): number => c.reduce((n, x, i) => n + Math.round(Math.sqrt(clamp(x)) * 63) * 64 ** i, 0);

/** Broken pieces of snow, and of the car itself, that have come off it: they fall, tumble, are held up by the air, and burst where they land. */
export class Clods {
  readonly data: Float32Array<ArrayBuffer>;
  count = 0;
  readonly crashes: Crash[] = [];
  private readonly all: Clod[] = [];

  constructor(readonly max = 220, private readonly random: () => number = Math.random) {
    this.data = new Float32Array(max * FLOATS);
  }

  /** Some have been added since the last step. */
  get fresh(): boolean {
    return this.all.length !== this.count;
  }
  get flying(): number {
    return this.all.filter((c) => c.lain < 0).length;
  }

  add(at: Vec3, v: Vec3, size: Vec3, spin: number, q: [number, number, number, number] = [0, 0, 0, 1], of: Bit | null = null): void {
    if (Math.max(...size) < (of ? 0.004 : 0.012)) return;
    const r = this.random;
    // The oldest that lies on the ground makes room.
    if (this.all.length >= this.max) this.all.splice(Math.max(this.all.findIndex((c) => c.lain >= 0), 0), 1);
    const way = v3.norm([r() - 0.5, (r() - 0.5) * 0.5, r() - 0.5]);
    this.all.push({ at: [...at], v: [...v], size: [...size], q: [...q], spin: v3.scale(way, spin), seed: r(), age: 0, lain: -1, of });
  }

  step(dt: number, wind: Vec3, floor: (x: number, z: number) => number, car: Anvil | null): void {
    this.crashes.length = 0;
    const r = this.random;
    const fresh: (() => void)[] = [];
    for (let i = this.all.length - 1; i >= 0; i--) {
      const c = this.all[i]!;
      c.age += dt;
      if (c.lain >= 0) {
        c.lain += dt;
        // It settles into the snow it fell on.
        if (c.lain > 90) this.all.splice(i, 1);
        continue;
      }
      // Snow is light: the air stops a piece within a few metres, a flat one sooner.
      const air = v3.sub(wind, c.v);
      const blow = v3.len(air);
      const [a, b, l] = c.size;
      const mass = (c.of?.dense ?? DENSE) * a * b * l;
      const area = (a * b + b * l + a * l) * 0.62;
      const hold = Math.min((0.5 * AIR * 1.05 * area * blow) / mass, 0.5 / dt);
      for (let k = 0; k < 3; k++) c.v[k]! += air[k]! * hold * dt;
      c.v[1]! -= 9.81 * dt;
      for (let k = 0; k < 3; k++) c.at[k]! += c.v[k]! * dt;
      this.tumble(c, dt);
      const low = Math.min(a, b, l) * 0.42;
      if (car && this.meet(c, car, low, dt)) {
        this.all.splice(i, 1);
        continue;
      }
      const ground = floor(c.at[0], c.at[2]) + low;
      if (c.at[1] > ground) continue;
      c.at[1] = ground;
      const fell = -c.v[1];
      const glide = Math.hypot(c.v[0], c.v[2]);
      const much = a * b * l * 1000;
      const big = Math.max(a, l);
      // Hard enough, and it bursts: into a few pieces that roll on, crumbs, and powder.
      if (!c.of && big > 0.045 && fell + glide * 0.35 > 1.2 + 2.2 * r()) {
        const n = 2 + Math.floor(r() * 3);
        this.crashes.push({ at: [...c.at], v: [c.v[0] * 0.4, 0.4, c.v[2] * 0.4], litres: much * 0.4 });
        this.all.splice(i, 1);
        for (let k = 0; k < n; k++) {
          const s = Math.cbrt(0.6 / n) * (0.65 + 0.6 * r());
          const size: Vec3 = [a * s, Math.min(b * (0.7 + 0.5 * r()), a * s), l * s];
          const v: Vec3 = [c.v[0] * (0.35 + 0.4 * r()) + (r() - 0.5) * 1.4, 0.25 + 0.16 * fell * r() + 0.04 * glide, c.v[2] * (0.35 + 0.4 * r()) + (r() - 0.5) * 1.4];
          const at: Vec3 = [c.at[0] + (r() - 0.5) * a, c.at[1] + 0.01, c.at[2] + (r() - 0.5) * l];
          const q = [...c.q] as Clod['q'];
          fresh.push(() => this.add(at, v, size, 3 + glide * 1.6, q));
        }
        continue;
      }
      // Smaller ones hop, roll and slide until they lie.
      c.v[1] = fell > 0.7 ? fell * (c.of ? 0.27 : 0.18) : 0;
      const slower = Math.max(glide - 5.5 * dt - (fell > 0.7 ? 0.25 * fell : 0), 0) / Math.max(glide, 1e-6);
      c.v[0] *= slower;
      c.v[2] *= slower;
      c.spin = v3.scale(c.spin, 0.8);
      if (glide * slower < 0.12 && c.v[1] === 0) this.rest(c);
    }
    for (const f of fresh) f();
    this.write(dt);
  }

  /** Lands flat on the bonnet or the boot and slides on with the car's air. True when it stays there. */
  private meet(c: Clod, car: Anvil, low: number, dt: number): boolean {
    const p = car.toCar(c.at);
    if (Math.abs(p[0]) > 0.9 || p[2] < -2.05 || p[2] > 1.95) return false;
    const skin = car.skin(p[0], p[2]);
    if (skin === null || p[1] > skin + low || p[1] < skin - 0.25) return false;
    c.at = car.toWorld([p[0], skin + low, p[2]]);
    const up = car.turn([0, 1, 0]);
    const rel = v3.sub(c.v, car.velocity);
    const into = v3.dot(rel, up);
    const along = v3.sub(rel, v3.scale(up, into));
    const fast = v3.len(along);
    const slower = Math.max(fast - 1.6 * dt, 0) / Math.max(fast, 1e-6);
    // Away from the middle it finds the way down.
    const out = car.turn([Math.sign(p[0]) * smooth01(Math.abs(p[0]) / 0.6) * 3 * dt, 0, 0]);
    c.v = v3.add(v3.add(car.velocity, v3.scale(along, slower)), v3.add(v3.scale(up, Math.max(-into * 0.15, 0)), out));
    c.spin = v3.scale(c.spin, 0.7);
    if (fast > 0.25 || Math.abs(into) > 0.6 || c.age < 0.2) return false;
    if (!c.of) car.keep?.(p[0], p[2], c.size[0] * c.size[1] * c.size[2] * 1000);
    return true;
  }

  private tumble(c: Clod, dt: number): void {
    const [x, y, z, w] = c.q;
    const [a, b, d] = v3.scale(c.spin, dt * 0.5);
    const q: Clod['q'] = [x + a * w + b * z - d * y, y + b * w + d * x - a * z, z + d * w + a * y - b * x, w - a * x - b * y - d * z];
    const l = Math.hypot(...q);
    c.q = q.map((v) => v / l) as Clod['q'];
  }

  /** It comes to lie on one of its flat sides, a little sunk in. */
  private rest(c: Clod): void {
    c.lain = 0;
    const [x, y, z, w] = c.q;
    const [turn, tip] = [Math.atan2(2 * (w * y + x * z), 1 - 2 * (y * y + x * x)), (this.random() - 0.5) * 0.4];
    c.q = [Math.sin(tip / 2) * Math.cos(turn / 2), Math.sin(turn / 2) * Math.cos(tip / 2), 0, Math.cos(turn / 2) * Math.cos(tip / 2)];
    const l = Math.hypot(...c.q);
    c.q = c.q.map((v) => v / l) as Clod['q'];
    c.at[1] -= Math.min(...c.size) * 0.12;
  }

  private write(dt: number): void {
    this.count = this.all.length;
    this.all.forEach((c, i) => {
      // The last ten seconds it sinks away under new snow and wind.
      const gone = clamp((c.lain - 80) / 10);
      this.data.set([c.at[0], c.at[1] - gone * Math.min(...c.size), c.at[2], c.seed, ...v3.scale(c.size, 0.5 * (1 - 0.5 * gone)), (c.lain >= 0 ? 1 : 0) + (c.of ? 2 * (1 + packed(c.of.color)) : 0), ...c.q, ...(c.lain >= 0 ? [0, 0, 0] : c.v), dt], i * FLOATS);
    });
  }
}
const smooth01 = (t: number): number => clamp(t) ** 2 * (3 - 2 * clamp(t));
