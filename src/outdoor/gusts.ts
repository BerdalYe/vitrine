import { clamp, lerp, smooth } from '../math/vec';
import type { Weather } from './weather';

const dice = (n: number, seed: number): number => {
  const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Wanders between 0 and 1, about one turn for each unit of `t`. */
export function wander(t: number, seed: number): number {
  const i = Math.floor(t);
  const f = t - i;
  return lerp(dice(i, seed), dice(i + 1, seed), f * f * (3 - 2 * f));
}

const EVERY = 7;
/** How hard a blow has hold of things, 0..1: it rises within a second and dies away over several. */
export function blow(t: number): number {
  let most = 0;
  for (let k = 0; k < 3; k++) {
    const i = Math.floor(t / EVERY) - k;
    const age = t - (i + 0.6 * dice(i, 3)) * EVERY;
    if (age > 0) most = Math.max(most, (0.25 + 0.75 * dice(i, 5)) * smooth(0, 0.9, age) * Math.exp(-Math.max(age - 0.9, 0) / 2.4));
  }
  return most;
}
/** Strength of the wind right now, as a share of its average. */
export const gust = (t: number): number => 0.5 + 0.35 * wander(t / 2.6, 1) + 0.95 * blow(t);
/**
 * How much snow creeps over the ground, 0..1, a moment after it was `was`. Grains in their millions do not start and stop with
 * every blow: they get going over many seconds and die down as slowly. What one sees of a gust is the front that comes over
 * the field, and that is in the picture of it. `wind` is the average, m/s; below five or so nothing moves.
 */
export function creep(was: number, wind: number, t: number, dt: number): number {
  const goal = smooth(4.2, 16, wind) * (0.8 + 0.35 * wander(t / 19, 12));
  return was + (goal - was) * (1 - Math.exp(-dt / 6));
}
/** How far it has swung round, radians. */
export const veer = (t: number): number => (wander(t / 6, 2) - 0.5) * 0.55 + (wander(t / 1.7, 9) - 0.5) * 0.16;
/** Snow comes in showers: how much of it falls right now, as a share of the average. */
export const shower = (t: number): number => 0.4 + 1.2 * smooth(0.15, 0.85, wander(t / 34, 7)) + 0.16 * (wander(t / 7, 8) - 0.5);

/** The weather as it is at this moment, round about what was asked for. */
export function felt(w: Weather, t: number): Weather {
  if (w.snow <= 0 && w.fog <= 0.05) return w;
  const s = shower(t);
  // In a storm the thickest showers hide everything.
  const white = smooth(8, 17, w.wind) * smooth(0.4, 0.9, w.snow) * smooth(1.05, 1.55, s);
  const banks = w.fog > 0.05 ? w.fog * (0.86 + 0.28 * wander(t / 23, 6)) : w.fog;
  return { ...w, snow: clamp(w.snow * s, 0, 1), fog: clamp(banks + 0.34 * white, 0, 1) };
}

/** Tiny crystals that hang in clear, cold, quiet air and flash as they turn, 0..1. */
export const diamonds = (w: Weather): number =>
  smooth(0.12, 0.02, w.snow) * smooth(9, 3, w.wind) * (0.45 * smooth(0.7, 0.35, w.clouds) + 0.55 * smooth(0.15, 0.5, w.fog));
