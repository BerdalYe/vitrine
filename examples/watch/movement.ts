import { BALANCE, FORK, TRAIN } from './parts';

/** How far every moving part has turned, clockwise as the wearer sees it, in radians. */
export type Angles = Record<'hour' | 'minute' | 'second' | 'barrel' | 'center' | 'third' | 'fourth' | 'escape' | 'fork' | 'balance', number>;

const TAU = Math.PI * 2;
/** Beats per second: 21,600 an hour. */
export const BEATS = 6;

type Wheel = { teeth: number; at: readonly number[] };
type Driven = { pinion: number; at: readonly number[] };
/** Turn of a pinion whose gap meets the tooth that drives it. */
function mesh(from: Wheel, angle: number, to: Driven): number {
  const line = Math.atan2(to.at[1]! - from.at[1]!, to.at[0]! - from.at[0]!);
  return line + Math.PI - Math.PI / to.pinion + ((line - angle) * from.teeth) / to.pinion;
}

/** The whole movement at one moment, given as seconds since midnight. */
export function anglesAt(seconds: number): Angles {
  const { barrel, center, third, fourth, escape } = TRAIN;
  // The escapement lets the train go in steps: a quick turn, then rest until the balance comes back.
  const b = seconds * BEATS;
  const beat = Math.floor(b);
  const u = Math.min(1, (b - beat) / 0.32);
  const t = (beat + u * u * (3 - 2 * u)) / BEATS;
  const minute = (t / 3600) * TAU;
  const thirdTurn = mesh(center, minute, third);
  const fourthTurn = mesh(third, thirdTurn, fourth);
  const line = Math.atan2(center.at[1] - barrel.at[1], center.at[0] - barrel.at[0]);
  return {
    second: (t / 60) * TAU,
    minute,
    hour: (t / 43200) * TAU,
    barrel: line - ((minute - line - Math.PI + Math.PI / center.pinion) * center.pinion) / barrel.teeth,
    center: minute,
    third: thirdTurn,
    fourth: fourthTurn,
    escape: mesh(fourth, fourthTurn, escape),
    fork: Math.atan2(BALANCE[1] - FORK[1], BALANCE[0] - FORK[0]) + (beat % 2 ? 1 : -1) * 0.09 * (2 * u - 1),
    balance: 2.3 * Math.sin(Math.PI * b),
  };
}
