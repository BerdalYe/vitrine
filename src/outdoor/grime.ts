import { clamp, smooth } from '../math/vec';

/** Places on the car that get dirty each in their own way. */
export const NOSE = 0, RIGHT = 1, LEFT = 2, TAIL = 3;

export interface Splash {
  /** Forward, m/s. */
  speed: number;
  /** For each wheel, front right, front left, rear right, rear left: how fast it slides, m/s, how deep it runs in loose snow, 0..1, and whether it touches the ground. */
  wheels: readonly { slide: number; deep: number; down: boolean }[];
  /** Snow in the air, 0..1. */
  snowing: number;
}

/** Fraction of what is still clean that gets dirty per second at 20 m/s on the hard road. */
const PACE = 1 / 85;

/**
 * Salt, grit and meltwater of the road, drying on the car as it drives. Wheels throw it at the side they are on and at the
 * tail, a sliding wheel far more of it; loose snow that is ploughed through scrubs some of it off again.
 */
export class Grime {
  /** Nose, right side, left side, tail, each 0 (washed) to 1. */
  readonly on: [number, number, number, number];
  /** The windscreen where no wiper reaches. */
  glass: number;
  /** Where a wash or a mud bath is taking it, or null. */
  private goal: number | null = null;

  constructor(much = 0.5) {
    this.on = [much * 0.8, much, much, Math.min(1, much * 1.2)];
    this.glass = much;
  }

  step(dt: number, { speed, wheels, snowing }: Splash): void {
    if (dt <= 0) return;
    if (this.goal !== null) return this.head(dt, this.goal);
    const v = Math.abs(speed);
    const wind = Math.min(2, (v / 20) ** 1.5);
    const thrown = [0, 0, 0, 0];
    let scrub = 0;
    wheels.forEach((w, i) => {
      if (!w.down) return;
      const much = (1 - 0.8 * w.deep) * (wind + 0.12 * Math.min(w.slide, 12));
      // Front wheels cover the side behind them, rear wheels mostly the tail.
      thrown[i % 2 ? LEFT : RIGHT]! += much * (i < 2 ? 0.75 : 0.25);
      thrown[TAIL]! += much * (i < 2 ? 0.1 : 0.55);
      scrub += w.deep * smooth(4, 14, v) * 0.25;
    });
    thrown[NOSE] = wind * 0.4;
    for (let i = 0; i < 4; i++) {
      const x = this.on[i]!;
      this.on[i] = clamp(x + dt * (thrown[i]! * PACE * (1 - x) - scrub * 0.02 * Math.max(0, x - 0.3)), 0, 1);
    }
    this.glass = clamp(this.glass + dt * (wind * PACE * 0.6 * (1 - this.glass) - snowing * 0.004 * this.glass), 0, 1);
  }

  /** Under the hose: gone in about a second, so that it can be watched. */
  wash(): void {
    this.goal = 0;
  }
  /** As after a week of winter roads. */
  soil(): void {
    this.goal = 1;
  }

  private head(dt: number, goal: number): void {
    const go = (x: number) => x + clamp(goal - x, -dt * 1.1, dt * 1.1);
    this.on.forEach((x, i) => (this.on[i] = go(x)));
    this.glass = go(this.glass);
    if (this.glass === goal && this.on.every((x) => x === goal)) this.goal = null;
  }
}
