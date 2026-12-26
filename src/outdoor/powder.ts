import { smooth, type Vec3 } from '../math/vec';
import type { Hull, Moving } from './hull';

const FLOATS = 12;
/** Anything smaller than this, metres, is a crumb and not a cloud. */
const CLOD = 0.055;

/** Snow powder in the air. Moves on the processor; a few hundred soft puffs are enough. */
export class Powder {
  readonly data: Float32Array<ArrayBuffer>;
  count = 0;
  /** Where the tail lamps are and how strongly they light the powder around them. */
  lamps: { at: Vec3; glow: number } = { at: [0, 0, 0], glow: 0 };
  /** Takes over what is a cloud and not a crumb, where it can; what is left over is drawn as a soft puff. */
  cloud: ((at: Vec3, v: Vec3, size: number, thick: number) => boolean) | null = null;
  private next = 0;
  private readonly p: Float32Array;   // x y z size | vx vy vz thick | turn seed age life | grow drag weight -
  private readonly order: { i: number; d: number }[] = [];

  constructor(readonly max: number, private readonly random: () => number) {
    this.data = new Float32Array(max * FLOATS);
    this.p = new Float32Array(max * 16);
  }

  /** `weight` is the share of gravity it feels: near 0 for dust, 1 for crumbs, which stay where they land. */
  add(at: Vec3, v: Vec3, size: number, thick: number, life: number, grow: number, drag = 1.6, weight = 0): boolean {
    if (size > CLOD && this.cloud?.(at, v, size, thick)) return false;
    const r = this.random;
    this.p.set([...at, size, ...v, thick, r() * 6.28, r(), 0, life, grow, drag, weight, 0], this.next * 16);
    this.next = (this.next + 1) % this.max;
    return true;
  }

  /** Snow that the wind strips off a crest: drawn out long and low along its way. The whole number in its seed marks it. */
  veil(at: Vec3, v: Vec3, size: number, thick: number, life: number): void {
    if (!this.add(at, v, size, thick, life, 0.55, 0.8)) return;
    const o = ((this.next + this.max - 1) % this.max) * 16;
    this.p[o + 8] = 0;
    this.p[o + 9]! += 2;
  }

  private warmth(o: number): number {
    const { at, glow } = this.lamps;
    if (glow <= 0) return 0;
    const p = this.p;
    return glow * Math.exp(-((p[o]! - at[0]) ** 2 + (p[o + 1]! - at[1]) ** 2 + (p[o + 2]! - at[2]) ** 2) / 1.6);
  }

  /** `floor` gives the height of the snow, `car` is in the way. Results are ordered back to front as seen from `eye`. */
  step(dt: number, wind: Vec3, eye: Vec3, floor: (x: number, z: number) => number, car?: Moving & { hull: Hull; at: Vec3 }): void {
    const { p, order } = this;
    order.length = 0;
    for (let i = 0; i < this.max; i++) {
      const o = i * 16;
      const life = p[o + 11]!;
      if (life <= 0) continue;
      const age = (p[o + 10]! += dt);
      if (age > life) {
        p[o + 11] = 0;
        continue;
      }
      const k = Math.exp(-p[o + 13]! * dt);
      for (let c = 0; c < 3; c++) p[o + 4 + c] = wind[c]! + (p[o + 4 + c]! - wind[c]!) * k;
      const weight = p[o + 14]!;
      p[o + 5]! -= dt * (0.9 + 8.9 * weight);
      for (let c = 0; c < 3; c++) p[o + c]! += p[o + 4 + c]! * dt;
      if (car && Math.abs(p[o]! - car.at[0]) < 3.2 && Math.abs(p[o + 2]! - car.at[2]) < 3.2) {
        const [spot, v]: [Vec3, Vec3] = [[p[o]!, p[o + 1]!, p[o + 2]!], [p[o + 4]!, p[o + 5]!, p[o + 6]!]];
        car.hull.meet(spot, v, Math.min(p[o + 3]! * 0.5, 0.2), car, 1 - weight, dt, weight * 0.3);
        p.set(spot, o);
        p.set(v, o + 4);
      }
      const low = floor(p[o]!, p[o + 2]!) + p[o + 3]! * 0.25;
      if (p[o + 1]! < low) {
        if (weight > 0.5) {
          p[o + 11] = 0;
          continue;
        }
        p[o + 1] = low;
        p[o + 5] = Math.abs(p[o + 5]!) * 0.2;
      }
      p[o + 3]! += p[o + 12]! * dt * Math.exp(-age * 1.1);
      if (p[o + 9]! < 1) p[o + 8]! += dt * 0.35 * (p[o + 9]! - 0.5);
      order.push({ i, d: (p[o]! - eye[0]) ** 2 + (p[o + 1]! - eye[1]) ** 2 + (p[o + 2]! - eye[2]) ** 2 });
    }
    order.sort((a, b) => b.d - a.d);
    this.count = order.length;
    order.forEach(({ i }, n) => {
      const o = i * 16;
      const age = p[o + 10]! / p[o + 11]!;
      // A veil comes up out of the snow and goes down into it again; what a wheel throws is there at once.
      const fade = p[o + 9]! >= 2 ? smooth(0, 0.35, age) * smooth(1, 0.45, age) : Math.min(1, age * 14) * (1 - age) ** 1.4;
      this.data.set([p[o]!, p[o + 1]!, p[o + 2]!, p[o + 3]!, p[o + 4]!, p[o + 5]!, p[o + 6]!, p[o + 7]! * fade, p[o + 8]!, p[o + 9]!, age, this.warmth(o)], n * FLOATS);
    });
  }
}
