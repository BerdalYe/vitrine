import { clamp, smooth, type Vec3 } from '../math/vec';
import type { Grains } from './grains';
import { CELL, CELLS, SIZE, TREE_FLOATS, type Land } from './land';
import type { Powder } from './powder';

interface Load {
  at: Vec3;
  /** Metres it falls. */
  high: number;
  wide: number;
  age: number;
  much: number;
  owed: number;
}

/** Loaded trees let go of their snow now and then, and many at once when a blow goes through them. */
export class Boughs {
  private readonly loads: Load[] = [];
  private wait = 3;

  constructor(private readonly land: Land, private readonly random: () => number) {}

  get falling(): number {
    return this.loads.length;
  }

  /** `blow` 0..1 is how hard a gust has hold of the trees, `wind` its speed. */
  step(dt: number, o: { blow: number; wind: number; eye: Vec3; ahead: Vec3; powder: Powder; grains: Grains }): void {
    const { random: r } = this;
    this.wait -= dt * (0.12 + 0.9 * smooth(3, 13, o.wind) * o.blow);
    if (this.wait <= 0 && this.loads.length < 4) {
      this.wait = 0.4 + 1.1 * r();
      const load = this.pick(o.eye, o.ahead);
      if (load) this.loads.push(load);
    }
    const share = Math.min(1.4, o.powder.max / 340);
    const lie = (x: number, z: number) => this.land.ground(x, z) + 0.3;
    for (let i = this.loads.length - 1; i >= 0; i--) {
      const l = this.loads[i]!;
      l.age += dt;
      // The first of it goes at once, and takes along what lies on the branches below.
      const fall = 0.5 * 7 * l.age ** 2;
      if (fall > l.high) {
        // It bursts on the ground, spreads out along it and hangs there as haze until the wind has taken it.
        const at: Vec3 = [l.at[0], lie(l.at[0], l.at[2]) + 0.15, l.at[2]];
        for (let n = 3 + Math.round(7 * share * l.much); n > 0; n--) {
          const [a, v] = [r() * 6.283, 0.6 + 2.2 * r()];
          o.powder.add([at[0] + Math.sin(a) * l.wide * 0.4 * r(), at[1] + 0.3 * r(), at[2] + Math.cos(a) * l.wide * 0.4 * r()], [Math.sin(a) * v, 0.5 + 1.1 * r(), Math.cos(a) * v], 0.35 + 0.35 * r(), 0.75 * l.much, 2.2 + 2 * r(), 1.1, 1.8, 0.02);
        }
        this.loads.splice(i, 1);
        continue;
      }
      const y = l.at[1] - fall;
      const wide = l.wide * (0.5 + 0.8 * Math.min(fall / l.high, 1));
      // A curtain: thick where the load is now, and thinner and thinner up to where it came from.
      for (l.owed += 46 * share * l.much * dt; l.owed >= 1; l.owed--) {
        const up = r() * r() * Math.min(fall, 3.2);
        const p: Vec3 = [l.at[0] + (r() - 0.5) * wide, y + up, l.at[2] + (r() - 0.5) * wide];
        if (r() < 0.3) o.powder.add(p, [(r() - 0.5) * 0.8, -7 * l.age * 0.8, (r() - 0.5) * 0.8], 0.018 + 0.036 * r() ** 2, 1.6, 2.2, 0, 0.25, 1);
        else o.powder.add(p, [(r() - 0.5) * 0.6, -1.6 - 4 * l.age * r(), (r() - 0.5) * 0.6], 0.3 + 0.35 * r(), 0.55 + 0.45 * r(), 2 + 2.6 * r(), 0.55, 1.2, 0.05);
      }
      o.grains.add({ at: [l.at[0], y + 0.5, l.at[2]], v: [0, -7 * l.age * 0.6, 0], count: 4200 * l.much * dt, spread: [wide * 0.5, 0.8, wide * 0.5], scatter: [0.7, 1.4, 0.7], size: 0.013, life: 3 });
    }
  }

  /** A tree that can be seen, neither right beside the lens nor lost in the distance. */
  private pick(eye: Vec3, ahead: Vec3): Load | null {
    const { land, random: r } = this;
    for (let tries = 0; tries < 6; tries++) {
      const far = 9 + 34 * r();
      const a = Math.atan2(ahead[0], ahead[2]) + (r() - 0.5) * 1.3;
      const [x, z] = [eye[0] + Math.sin(a) * far, eye[2] + Math.cos(a) * far];
      const cell = (v: number) => clamp(Math.floor((v + SIZE / 2) / CELL), 0, CELLS - 1);
      const c = cell(z) * CELLS + cell(x);
      const n = land.treeCells[c + 1]! - land.treeCells[c]!;
      if (!n) continue;
      const t = (land.treeCells[c]! + Math.floor(r() * n)) * TREE_FLOATS;
      const [tx, tz, s] = [land.trees[t]!, land.trees[t + 2]!, land.trees[t + 3]!];
      const d = Math.hypot(tx - eye[0], tz - eye[2]);
      if (d < 6 || d > 55) continue;
      // On the side one can see, and farther out the lower it lies: spruces are pointed.
      const high = (2.8 + 6.4 * r()) * s;
      const b = Math.atan2(eye[0] - tx, eye[2] - tz) + (r() - 0.5) * 3;
      const out = (0.5 + 0.6 * r() + 0.9 * (1 - high / (9.2 * s))) * s;
      const at: Vec3 = [tx + Math.sin(b) * out, 0, tz + Math.cos(b) * out];
      at[1] = land.ground(at[0], at[2]) + 0.3 + high;
      return { at, high, wide: (0.9 + 1.1 * r()) * s, age: 0, much: 0.5 + 0.7 * r(), owed: 0 };
    }
    return null;
  }
}
