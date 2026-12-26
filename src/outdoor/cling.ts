import { clamp, smooth, type Vec3 } from '../math/vec';
import type { Piece } from './blanket';

/** Places where snow clings, each in its own way. */
export const NOSE = 0, RIGHT = 1, LEFT = 2, TAIL = 3, WHEELS = 4;

export interface Shaking {
  /** Forward, m/s. */
  speed: number;
  /** Hardest knock, m/s. */
  knock: number;
  /** 0..1 */
  snowing: number;
  /** How warm the motor is, 0..1. */
  heat: number;
  /** Powder that the car stirs up and drags along behind it, 0..1. */
  stirred?: number;
}

/** What a night of snow leaves on each: the wind blew from behind, on the left. */
const NIGHT = [0.78, 0.7, 0.95, 0.92, 1] as const;
/** How much of the wind along the car reaches each of them. */
const WIND = [1, 0.5, 0.5, 0.18, 0.3] as const;
/** How fast stirred up powder grows on each, a second: the air turns round behind the tail and lays it down there. */
const TRAILS = [0.001, 0.009, 0.009, 0.024, 0] as const;
/** The same for snow that falls while the car drives into it. */
const MEETS = [0.016, 0.004, 0.004, 0.006, 0] as const;
/** Metres that a wheel rolls until most of its snow has dropped out. */
const ROLL = 2.6;
/** So much of what clings to one place comes off as a piece one can see. */
const PIECE = 0.035;

/**
 * Snow that clings where none can lie: plastered on doors, windows, nose and tail, on every ledge, and in the wheels.
 * It holds in the frost. Speed, knocks and the warmth of the motor take it, piece by piece.
 */
export class Cling {
  /** Nose, right side, left side, tail, wheels, each 0 (bare) to 1. */
  readonly on: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  /** How far the motor has thawed the front wings beside it, 0..1. */
  thaw = 0;
  /** What broke off in the last step. */
  readonly pieces: Piece[] = [];
  private readonly owed = [0, 0, 0, 0, 0];

  constructor(private readonly random: () => number = Math.random) {}

  /** As it looks in the morning. `share` 0..1 is how much of the night's snow has fallen. */
  cover(share = 1): void {
    NIGHT.forEach((x, i) => (this.on[i] = x * share));
    this.thaw = 0;
    this.owed.fill(0);
  }
  clear(): void {
    this.on.fill(0);
    this.owed.fill(0);
  }

  step(dt: number, w: Shaking): void {
    this.pieces.length = 0;
    if (dt <= 0) return;
    const v = Math.abs(w.speed);
    const wind = 0.024 * smooth(10, 34, v);
    const blow = clamp((w.knock - 1.2) * 0.17, 0, 0.92);
    this.thaw += (smooth(0.12, 0.6, w.heat) - this.thaw) * (1 - Math.exp(-dt / 40));
    for (let i = 0; i < 5; i++) {
      const x = this.on[i]!;
      if (x > 0) {
        // The radiator stands right behind the nose.
        let rate = wind * WIND[i]! + (i === NOSE ? 0.018 * smooth(0.2, 0.7, w.heat) : 0);
        if (i === WHEELS) rate += v / ROLL;
        const lost = x * (1 - Math.exp(-dt * rate) * (1 - blow * (i === NOSE ? 1 : 0.8)));
        if (lost > 0) this.on[i] = x - lost < 0.004 && !w.snowing && !w.stirred ? 0 : x - lost;
        // What melts runs off as water, the rest falls.
        const melts = i === NOSE && rate > 0 ? clamp((rate - wind) / rate, 0, 1) : 0;
        this.owed[i]! += lost * (1 - melts);
        for (; this.owed[i]! >= PIECE; this.owed[i]! -= PIECE) if (this.pieces.length < 24) this.pieces.push(this.piece(i, v));
      }
      // Falling snow sticks while the car stands or creeps along.
      const room = 0.85 * NIGHT[i]! - this.on[i]!;
      if (w.snowing > 0 && room > 0) this.on[i]! += room * (1 - Math.exp(-dt * 0.0075 * w.snowing * (1 - smooth(4, 14, v))));
      // What flies about while it drives is plastered on: from ahead by the wind of the drive, from behind by its own cloud.
      const more = NIGHT[i]! - this.on[i]!;
      const grows = TRAILS[i]! * (w.stirred ?? 0) + MEETS[i]! * w.snowing * smooth(4, 14, v);
      if (more > 0 && grows > 0) this.on[i]! += more * (1 - Math.exp(-dt * grows));
    }
  }

  /** A crumb of the crust, from somewhere on that side. */
  private piece(i: number, v: number): Piece {
    const r = this.random;
    const [u, h, side] = [r() * 2 - 1, r(), 0.035 + 0.06 * r()];
    const out = 0.15 + 0.5 * r();
    let [at, way]: [Vec3, Vec3] = [[u * 0.7, 0.35 + 0.35 * h, -2.03], [0, 0, -out]];
    if (i === RIGHT || i === LEFT) {
      const s = i === RIGHT ? 1 : -1;
      [at, way] = [[s * 0.86, 0.35 + 0.5 * h, u * 1.3 + 0.1], [s * out, 0, 0.1 * v * r()]];
    } else if (i === TAIL) [at, way] = [[u * 0.7, 0.4 + 0.45 * h, 1.9], [0, 0, out]];
    else if (i === WHEELS) [at, way] = [[(u > 0 ? 1 : -1) * 0.8, 0.12 + 0.2 * h, r() < 0.5 ? -1.24 : 1.24], [(u > 0 ? 1 : -1) * out, 0, 0]];
    return { at, way, size: [side, 0.008 + 0.012 * r(), side * (0.6 + 0.4 * r())], spin: 2 + 5 * r() };
  }
}
