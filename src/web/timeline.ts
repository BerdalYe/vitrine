import { clamp } from '../math/vec';

type Value = number | readonly number[];

/** A value that changes with progress: `[at, value]` pairs, eased so it rests at every key. */
export function track<T extends Value>(keys: readonly (readonly [at: number, value: T])[]): (p: number) => T {
  if (!keys.length) throw new Error('A track needs at least one key');
  for (let i = 1; i < keys.length; i++) if (keys[i]![0] <= keys[i - 1]![0]) throw new Error('Track keys must be in ascending order');
  return (p) => {
    let i = 0;
    while (i < keys.length - 1 && keys[i + 1]![0] <= p) i++;
    const [a, from] = keys[i]!;
    const next = keys[i + 1];
    if (!next || p <= a) return from;
    const t = clamp((p - a) / (next[0] - a));
    const e = t * t * (3 - 2 * t);
    const to = next[1];
    if (typeof from === 'number') return (from + ((to as number) - from) * e) as T;
    return from.map((x, k) => x + ((to as readonly number[])[k]! - x) * e) as unknown as T;
  };
}

/**
 * Scroll offset to progress. Section k rests at progress k while its first `hold` share scrolls by,
 * then the rest of its height carries the story on to k + 1.
 */
export function progressAt(y: number, tops: readonly number[], hold = 0.35): number {
  if (tops.length < 2) return 0;
  let k = 0;
  while (k < tops.length - 2 && y >= tops[k + 1]!) k++;
  const u = clamp((y - tops[k]!) / Math.max(1, tops[k + 1]! - tops[k]!));
  return k + clamp((u - hold / 2) / (1 - hold));
}

/** Follows a target smoothly at any frame rate and settles exactly on it. */
export class Follow {
  private speed = 0;
  constructor(
    public value = 0,
    /** Seconds to cover most of the distance. */
    private readonly time = 0.3,
  ) {}

  update(target: number, dt: number): number {
    // Critically damped spring, stepped exactly.
    const w = 2 / this.time;
    const x = this.value - target;
    const e = Math.exp(-w * dt);
    const j = (this.speed + w * x) * dt;
    this.value = target + (x + j) * e;
    this.speed = (this.speed - w * j) * e;
    if (Math.abs(this.value - target) < 1e-5 && Math.abs(this.speed) < 1e-4) this.jump(target);
    return this.value;
  }

  jump(value: number): void {
    this.value = value;
    this.speed = 0;
  }
}
