import type { Vec3 } from '../math/vec';
import type { Act, HandKey, Hold } from './acts';
import type { Side } from './skeleton';

/** A walk in a straight line, as the pieces of an act. Metres and radians; right and back of where the figure was put. */
export interface Walk {
  from: [right: number, back: number];
  to: [right: number, back: number];
  /** When the first foot leaves the ground, and which one that is. */
  start: number;
  foot: Side;
  /** How many steps, and seconds for each. */
  count: number;
  pace: number;
}

/** The feet were made for somebody who leans on a car: one ahead and one turned out. To walk they go under the hips, and straight. */
const UNDER: Record<Side, [right: number, back: number, turn: number]> = { L: [0.025, 0.175, 0.07], R: [-0.055, 0.015, -0.36] };
/** Of each step a foot is in the air for so long. */
const SWING = 0.8;
/** The hips are lowest just after a foot has landed, when its knee gives a little, and highest over a foot that stands: metres below straight legs. */
const [LOW, HIGH] = [0.040, 0.003];
/** An arm that swings ahead, and back. */
const AHEAD: Hold = { at: [0.222, 0.862, -0.26], along: [-0.14, -0.77, -0.60], palm: [-0.95, 0.10, 0.28] };
const BEHIND: Hold = { at: [0.270, 0.795, 0.26], along: [0.02, -0.95, 0.30], palm: [-0.97, -0.02, 0.10] };
const HANGS: Hold = { at: [0.262, 0.790, -0.01], along: [-0.05, -0.98, -0.16], palm: [-0.98, 0.04, 0.05] };
const LOOSE = { knuckles: [0.28, 0.36, 0.44, 0.54], joints: [0.42, 0.50, 0.58, 0.66], thumb: [0.05, 0.05] } as const;
const mirror = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

/** Puts a foot down under the body, where that will be at a time. */
export const under = (side: Side, up: number, down: number, at: number, high?: number): NonNullable<Act['steps']>[number] => ({ side, up, down, at, by: UNDER[side], ...(high !== undefined && { high }) });

/**
 * Goes from one place to another. The body moves on evenly and comes to rest with the last step; each foot rolls off over its
 * toes, swings, and lands on its heel ahead of the body. The knee gives as it takes the weight, and the body rises over it
 * again. The arms go against the legs, and so do the shoulders.
 */
export function walk({ from, to, start, foot, count, pace }: Walk): Required<Pick<Act, 'move' | 'steps' | 'twist' | 'stride' | 'sink' | 'swing' | 'L' | 'R' | 'cues'>> & { end: number } {
  const other: Side = foot === 'L' ? 'R' : 'L';
  const sideOf = (k: number) => (k % 2 ? other : foot);
  const end = start + (count + 0.15) * pace;
  const place = (s: number): [number, number] => [from[0] + (to[0] - from[0]) * s, from[1] + (to[1] - from[1]) * s];
  const move: NonNullable<Act['move']> = [[start, ...place(0)]];
  // The first step is half a one, and so is the last.
  for (let k = 1; k < count; k++) move.push([start + k * pace, ...place((k - 0.4) / (count - 0.6))]);
  move.push([end, ...place(1)]);
  const steps: NonNullable<Act['steps']> = [];
  const twist: NonNullable<Act['twist']> = [[start, 0]];
  const sink: NonNullable<Act['sink']> = [[start, HIGH * 0.6]];
  const at = (s: Side, h: Hold): Hold => (s === 'R' ? h : { at: mirror(h.at), along: mirror(h.along), palm: mirror(h.palm) });
  const hands: Record<Side, HandKey[]> = { L: [], R: [] };
  for (const s of ['L', 'R'] as const) hands[s].push({ t: start - 0.1, in: 'chest', grasp: LOOSE as never, hold: at(s, HANGS) });
  const cues: NonNullable<Act['cues']> = [];
  for (let k = 0; k < count; k++) {
    const side = sideOf(k);
    const up = start + k * pace;
    const down = up + SWING * pace;
    steps.push({ ...under(side, up, down, down + 0.47 * pace), roll: k < count - 1 ? 1 : 0.4, high: k < count - 1 ? 0.045 : 0.03 });
    const last = k === count - 1;
    // The first step and the last are half ones.
    const whole = last ? 0.35 : k ? 1 : 0.6;
    sink.push([down + 0.03 * pace, HIGH + (LOW - HIGH) * whole], [down + 0.55 * pace, last ? HIGH * 0.6 : HIGH]);
    twist.push([down, last ? 0 : side === 'R' ? -0.11 : 0.11]);
    for (const s of ['L', 'R'] as const) {
      const h = s === side ? BEHIND : AHEAD;
      // On its way a hand passes the hip, low: an arm swings from the shoulder and does not fold.
      if (k) hands[s].push({ t: down - 0.5 * pace + (s === 'L' ? 0.03 : 0), in: 'chest', grasp: LOOSE as never, hold: at(s, HANGS) });
      if (!last) hands[s].push({ t: down + (s === 'L' ? 0.03 : 0), in: 'chest', grasp: LOOSE as never, hold: at(s, h) });
    }
    cues.push([down + 0.02, 'step']);
  }
  return { move, steps, twist, stride: [[0, 1]], sink, swing: [[end - 0.3, 1], [end + 0.5, 0]], cues, end, ...hands };
}
