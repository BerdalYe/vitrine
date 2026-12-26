import { rng } from '../math/rng';

/** What somebody does who waits by a car in the cold. Angles in radians, lengths in metres of the figure. */
export interface Waiting {
  /** Where the head looks: to the right, up. */
  look: [number, number];
  /** How far the hips have gone over to the right. */
  weight: number;
  /** How far the shoulders are drawn up. */
  shrug: number;
  /** How strongly breath comes out just now, 0..1. */
  breath: number;
}

/** Looks last this long, seconds. */
const LONG = { ahead: [2.8, 5.0], near: [2.2, 4.5], far: [1.8, 3.6] } as const;
type Aim = keyof typeof LONG;
/** Straight on, a little down. */
const AHEAD: [number, number] = [0.05, -0.13];

/**
 * Waiting. Nobody does it evenly: they look ahead, at whoever is there, down the road, and go over to the other foot. The head
 * turns and then stays; everything else follows late.
 */
export class Idle {
  readonly now: Waiting = { look: [0, 0], weight: 0, shrug: 0, breath: 0 };
  /** Seconds between two breaths. */
  readonly pace = 3.7;
  private readonly random = rng(11);
  private aim: Aim = 'ahead';
  private left = 2.4;
  private far: [number, number] = [0.6, 0];
  private readonly speed: [number, number] = [0, 0];
  private time = 0;
  private leans = 0;
  private stands = 5;
  private cold = 9;

  private between(least: number, most: number): number {
    return least + (most - least) * this.random();
  }

  /** `near` is where whoever watches is, to the right and up of straight ahead; `null` if they cannot be seen from here. */
  step(dt: number, near: [number, number] | null): Waiting {
    const { now, speed } = this;
    this.time += dt;
    this.left -= dt;
    if (this.left <= 0) {
      const x = this.random();
      // After a look round the head mostly goes back to where it was.
      this.aim = this.aim === 'ahead' ? (near && x < 0.68 ? 'near' : 'far') : x < 0.62 ? 'ahead' : this.aim === 'near' || !near ? 'far' : 'near';
      const [least, most] = LONG[this.aim];
      this.left = this.between(least, most);
      this.far = [this.between(0.35, 1.0) * (this.random() < 0.6 ? 1 : -1), this.between(-0.06, 0.10)];
    }
    if (this.aim === 'near' && !near) this.aim = 'far';
    const to = this.aim === 'ahead' ? AHEAD : this.aim === 'near' ? near! : this.far;
    // A spring that does not swing over.
    const w = 5.5;
    for (const i of [0, 1] as const) {
      speed[i] += ((to[i] - now.look[i]) * w * w - 2 * w * speed[i]) * Math.min(dt, 0.03);
      now.look[i] += speed[i] * Math.min(dt, 0.03);
    }

    const slow = (rate: number) => 1 - Math.exp(-dt * rate);
    this.stands -= dt;
    if (this.stands <= 0) {
      this.leans = this.between(-0.016, 0.016);
      this.stands = this.between(5, 10);
    }
    now.weight += (this.leans - now.weight) * slow(1.7);
    // Now and then the shoulders go up against the cold.
    this.cold -= dt;
    if (this.cold < -1.5) this.cold = this.between(9, 17);
    now.shrug += ((this.cold < 0 ? 0.016 : 0) - now.shrug) * slow(5);

    const p = (this.time / this.pace) % 1;
    now.breath = p > 0.5 && p < 0.86 ? Math.sin((Math.PI * (p - 0.5)) / 0.36) : 0;
    return now;
  }
}
