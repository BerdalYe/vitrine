import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import { about } from './cabin';
import { under, walk } from './gait';
import { carry, turned, type Finger, type Grasp, type Pose, type Side } from './skeleton';

/**
 * Short pieces of acting for the driver: pulling the belts tight, pressing the start button, a fist in the air. Each is a
 * list of moments. Everything flows through a moment that lies on its way, rests where it turns round, and can hit something
 * at full speed. Metres and radians; right, up, back.
 */

/**
 * How a hand is held: where the middle of its grip is, where the fingers point and which way the palm looks. With `tip` it is
 * the pad of that finger which gets to `at`, however the hand is closed.
 */
export interface Hold { at: Vec3; along: Vec3; palm: Vec3; tip?: Finger }
/** Whether a hold is counted from the figure as it was made, from its chest wherever that leans, or from the car. */
export type Frame = 'figure' | 'chest' | 'car';
/** One moment of a hand. Without `hold` it does what it would do anyway: hold the wheel, or pull at the glove; `off` moves it from there. */
export interface HandKey {
  t: number;
  hold?: Hold;
  in?: Frame;
  off?: Vec3;
  /** How it is closed; without it the way it was made, round a rim or a cuff. */
  grasp?: Grasp;
  /** How far the elbow is lifted out to its own side. */
  out?: number;
  /** It strikes something here: it gets faster and faster, and is stopped by that. */
  hit?: true;
}
type Key<N extends number[]> = [t: number, ...N];
export interface Act {
  pose: Pose;
  L?: HandKey[];
  R?: HandKey[];
  /** Where the head looks, right and up. */
  look?: Key<[number, number]>[];
  /** How far the trunk leans, right and forwards. */
  lean?: Key<[number, number]>[];
  shrug?: Key<[number]>[];
  /** How firmly the right hand has hold of its shoulder belt, 0..1; the left one does the same a moment later. */
  belts?: Key<[number]>[];
  /** For somebody who leans on the car: how far they have straightened up, 0..1; turned to the right; gone to their right and back. */
  rise?: Key<[number]>[];
  turn?: Key<[number]>[];
  move?: Key<[number, number]>[];
  /** How far the hips have turned to the right, while the shoulders turn as far the other way. */
  twist?: Key<[number]>[];
  /** Whether the knees point ahead as they do in walking, 0..1, and not out to the side as in leaning. */
  stride?: Key<[number]>[];
  /** How much lower the hips are than with straight legs, metres; and how much the arms swing, 0..1. */
  sink?: Key<[number]>[];
  swing?: Key<[number]>[];
  /**
   * Feet that are lifted, and put down again where the body will be at a later time; `by` so far to its right and back from there,
   * and turned to the right, `high` at the most. With `roll` they leave the ground over the toes and land on the heel, 0..1.
   * One that is `held` stays so high in the air until its next step, and with `hit` it gets faster and faster on its way.
   */
  steps?: { side: Side; up: number; down: number; at: number; by?: [right: number, back: number, turn?: number]; high?: number; roll?: number; held?: number; hit?: boolean }[];
  /** What the right hand moves along: parts of the car, by their names in the cabin, and how far they have turned, radians. */
  parts?: Record<string, Key<[number]>[]>;
  /** What is heard, and seen as snow that flies, at which moment. */
  cues?: [t: number, cue: Cue][];
}
/** Things that make a sound. */
export type Cue = 'step' | 'handle' | 'door' | 'belt' | 'switch' | 'button' | 'lever' | 'pat' | 'scuff' | 'cloth';

/**
 * A curve through all moments, for every number by itself. It never goes further than the moments say. `last` and `next` are
 * the slopes on both sides of a moment.
 */
function through(times: number[], values: number[][], t: number, hits?: boolean[]): number[] {
  const i = times.findIndex((x) => x > t);
  if (i === 0) return values[0]!;
  if (i < 0) return values.at(-1)!;
  const h = times[i]! - times[i - 1]!;
  const x = (t - times[i - 1]!) / h;
  const slope = (j: number, k: number) => (values[j + 1]![k]! - values[j]![k]!) / (times[j + 1]! - times[j]!);
  const speed = (j: number, k: number) => {
    if (j === 0 || j === times.length - 1 || hits?.[j]) return 0;
    const [last, next] = [slope(j - 1, k), slope(j, k)];
    if (last * next <= 0) return 0;
    const [a, b] = [times[j]! - times[j - 1]!, times[j + 1]! - times[j]!];
    return (3 * (a + b)) / ((2 * b + a) / last + (b + 2 * a) / next);
  };
  return values[i]!.map((to, k) => {
    const from = values[i - 1]![k]!;
    const end = hits?.[i] ? 2 * slope(i - 1, k) : speed(i, k);
    return from + (to - from) * x * x * (3 - 2 * x) + h * x * (1 - x) * (speed(i - 1, k) * (1 - x) - end * x);
  });
}

/** The numbers of a track at a time. */
export function trackAt(keys: readonly (readonly number[])[] | undefined, t: number, usual: number[]): number[] {
  if (!keys?.length) return usual;
  return through(keys.map((k) => k[0]!), keys.map((k) => k.slice(1)), t);
}

/** What a hand needs from the figure: how it was made, what it would do anyway, and where the frames are now. */
export interface HandWorld {
  made: Hold;
  grasp: Grasp;
  own: Mat4;
  chest: Mat4;
  /** From the car into the figure. */
  car: Mat4;
  /** Where the pad of a finger is while the hand is as made, but closed like this. */
  tip(finger: Finger, grasp: Grasp): Vec3;
}
/** Where a hand is at a time: how it has moved from the way it was made, how it is closed, and how far the elbow is out. */
export function handAt(keys: HandKey[], t: number, w: HandWorld): { goal: Mat4; grasp: Grasp; out: number } {
  // The curve between two moments depends on one more on either side.
  const i = keys.findIndex((k) => k.t > t);
  const some = i < 0 ? keys.slice(-1) : keys.slice(Math.max(0, i - 2), i + 2);
  const all = some.map((k) => {
    const [h, g] = [holdOf(k, w), k.grasp ?? w.grasp];
    return [...h.at, ...v3.norm(h.along), ...v3.norm(h.palm), ...g.knuckles, ...g.joints, ...g.thumb, k.out ?? 0, g.last ?? 0];
  });
  const n = through(some.map((k) => k.t), all, t, some.map((k) => !!k.hit));
  const four = (j: number) => n.slice(j, j + 4) as Grasp['joints'];
  const three = (j: number) => n.slice(j, j + 3) as Vec3;
  return { goal: carry(w.made.at, w.made.along, w.made.palm, three(0), three(3), three(6)), grasp: { knuckles: four(9), joints: four(13), thumb: [n[17]!, n[18]!], last: n[20]! }, out: n[19]! };
}
function holdOf(k: HandKey, w: HandWorld): Hold {
  const seen = (m: Mat4, h: Hold): Hold => ({ at: mat4.point(m, h.at), along: turned(m, h.along), palm: turned(m, h.palm) });
  if (!k.hold) {
    const h = seen(w.own, w.made);
    return k.off ? { ...h, at: v3.add(h.at, k.off) } : h;
  }
  const h = k.in === 'chest' ? seen(w.chest, k.hold) : k.in === 'car' ? seen(w.car, k.hold) : k.hold;
  if (!k.hold.tip) return h;
  const { made } = w;
  const turn = carry([0, 0, 0], made.along, made.palm, [0, 0, 0], h.along, h.palm);
  return { ...h, at: v3.sub(h.at, turned(turn, v3.sub(w.tip(k.hold.tip, k.grasp ?? w.grasp), made.at))) };
}

/** Seconds before a foot leaves the ground that its heel comes up, and after it has landed until it lies flat. */
const [HEEL, FLATS] = [0.27, 0.11];
/** How far it is tipped over its toes at the most, and up at the toes when it lands: radians. */
const [TIPPED, LANDS] = [0.86, 0.32];
/** From the ankle to where it turns: under the ball of the foot, and under the heel. */
const [BALL, HEELS]: [Vec3, Vec3] = [[0, -0.080, -0.155], [0, -0.080, 0.055]];

/**
 * Where a foot is while the body moves over it: how it has moved from the way it was made, with its ankle at `ankle`. `body` is
 * where the body has got to at a time.
 */
export function footAt(steps: NonNullable<Act['steps']>, side: Side, t: number, body: (t: number) => Mat4, spot: (at: [number, number, number]) => Mat4, gone: (t: number) => [number, number, number], ankle: Vec3 = [0, 0, 0]): Mat4 {
  let on: [number, number, number] = gone(0);
  let lift = 0;
  let held = 0;
  let tip = 0;
  const even = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  for (const s of steps) {
    if (s.side !== side) continue;
    if (s.roll && t > s.up - HEEL) tip = s.roll * (t < s.up ? TIPPED * even((t - s.up + HEEL) / HEEL) ** 1.4 : t < s.down ? TIPPED - (TIPPED + LANDS) * even((t - s.up) / (s.down - s.up)) : -LANDS * (1 - even((t - s.down) / FLATS)));
    if (t <= s.up) continue;
    const to = gone(s.at);
    if (s.by) {
      const [c, n] = [Math.cos(to[0]), Math.sin(to[0])];
      to[1] += c * s.by[0] - n * s.by[1];
      to[2] += n * s.by[0] + c * s.by[1];
      to[0] += s.by[2] ?? 0;
    }
    const x = Math.min(1, (t - s.up) / (s.down - s.up));
    const e = s.hit ? x * x : even(x);
    on = on.map((v, i) => v + (to[i]! - v) * e) as typeof on;
    held += ((s.held ?? 0) - held) * e;
    lift = held + (s.high ?? 0.075) * Math.sin(Math.PI * x) ** 2;
  }
  const m = spot(on);
  m[13]! += lift;
  const rolled = tip ? mat4.mul(m, about(v3.add(ankle, tip > 0 ? BALL : HEELS), [1, 0, 0], -tip)) : m;
  return mat4.mul(mat4.invert(body(t)), rolled);
}

/** The same for the other hand. */
const mirrored = (keys: HandKey[]): HandKey[] => {
  const m = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];
  return keys.map((k) => ({ ...k, ...(k.off && { off: m(k.off) }), ...(k.hold && { hold: { ...k.hold, at: m(k.hold.at), along: m(k.hold.along), palm: m(k.hold.palm) } }) }));
};
/** Nobody does the same thing with both hands at exactly the same time: seconds. */
export const LATE = 0.05;
const later = (keys: HandKey[], by: number): HandKey[] => keys.map((k) => ({ ...k, t: k.t + by }));
/** The same place, held until later. */
const until = (t: number, k: HandKey): HandKey[] => [k, { ...k, t, hit: undefined }];

/** Ways to close a hand. */
export const LOOSE: Grasp = { knuckles: [0.28, 0.36, 0.44, 0.54], joints: [0.42, 0.50, 0.58, 0.66], thumb: [0.05, 0.05] };
const FLAT: Grasp = { knuckles: [0.12, 0.10, 0.12, 0.18], joints: [0.16, 0.16, 0.20, 0.26], thumb: [-0.05, 0.05] };
const FIST: Grasp = { knuckles: [1.28, 1.34, 1.38, 1.42], joints: [1.70, 1.74, 1.74, 1.70], thumb: [0.35, 0.60] };
/** One finger out, as straight as a finger gets. */
const POINT: Grasp = { knuckles: [0.05, 1.05, 1.18, 1.25], joints: [0.04, 1.55, 1.62, 1.62], thumb: [0.25, 0.45], last: 0.62 };
/** On its way there. */
const POINTS: Grasp = { ...POINT, knuckles: [0.12, 0.80, 0.90, 1.0], joints: [0.14, 1.40, 1.50, 1.55], last: 0.5 };
const THUMB: Grasp = { ...FIST, thumb: [-0.85, 0] };
const HOOK: Grasp = { knuckles: [0.02, 0.04, 0.06, 0.10], joints: [0.85, 0.87, 0.89, 0.91], thumb: [-0.10, 0.05] };
/** Round the rim of the wheel, as the hands were made; the thumb lies along it. */
export const ROUND_RIM: Grasp = { knuckles: [0.45, 0.69, 0.73, 0.60], joints: [0.59, 0.86, 0.66, 0.50], thumb: [-0.83, -0.185] };
/** All the way round a grip as thick as a broom handle, and round the knob of a gear lever. */
export const ROUND_GRIP: Grasp = { knuckles: [1.20, 1.40, 1.25, 0.90], joints: [0.90, 0.95, 0.90, 1.00], thumb: [0.30, 0.35] };
export const ROUND_KNOB: Grasp = { knuckles: [0.85, 1.15, 1.05, 0.65], joints: [0.80, 0.60, 0.50, 0.65], thumb: [0.05, 0.20] };
/** Lifted from the rim, with the thumb out. */
const WIDE: Grasp = { knuckles: [-0.04, 0.02, 0.06, 0.06], joints: [0.22, 0.26, 0.26, 0.24], thumb: [-1.0, -0.45] };
/** Laid over the rim. */
const OVER: Grasp = { ...LOOSE, thumb: [-0.75, -0.40] };
/** Round something as thin as a belt. */
const ROUND: Grasp = { knuckles: [1.05, 1.10, 1.14, 1.20], joints: [1.55, 1.58, 1.58, 1.55], thumb: [0.30, 0.45] };

/** The right hand lets go of the rim: it opens first, and goes out to its side, for the rim is between fingers and thumb. */
const letGo = (t: number): HandKey[] => [{ t }, { t: t + 0.09, off: [0.008, 0, -0.004], grasp: WIDE }, { t: t + 0.17, off: [0.042, 0.012, 0.012], grasp: WIDE }];
/** It takes hold again the same way, and has it at `t`. */
const takeHold = (t: number): HandKey[] => [{ t: t - 0.26, off: [0.046, 0.014, 0.026], grasp: WIDE }, { t: t - 0.11, off: [0.008, 0, -0.004], grasp: WIDE }, { t }];

/** A fist round the shoulder strap: high on the chest, and after a pull. The elbow is out, so that the forearm comes from the side. */
const strap = (down: number): Hold => {
  const between = (a: Vec3, b: Vec3) => v3.lerp(a, b, down);
  return { at: between([0.086, 1.046, -0.095], [0.091, 0.935, -0.140]), along: between([-0.872, 0.355, -0.337], [-0.715, 0.067, -0.695]), palm: between([-0.333, 0.074, 0.94], [-0.697, 0.008, 0.717]) };
};
const PULLS: HandKey[] = [
  ...letGo(0), { t: 0.25, off: [0.045, 0.03, 0.085], grasp: WIDE, out: 0.1 }, { t: 0.43, hold: { ...strap(0), at: [0.105, 1.050, -0.140] }, in: 'chest', grasp: LOOSE, out: 0.3 },
  { t: 0.55, hold: strap(0), in: 'chest', grasp: ROUND, out: 0.3 }, { t: 0.80, hold: strap(1), in: 'chest', grasp: ROUND, out: 0.36 }, { t: 1.03, hold: strap(0.30), in: 'chest', grasp: ROUND, out: 0.3 },
  { t: 1.28, hold: strap(1.06), in: 'chest', grasp: ROUND, out: 0.38 }, { t: 1.38, hold: strap(1.02), in: 'chest', grasp: ROUND, out: 0.36 },
  { t: 1.54, hold: { ...strap(1), at: [0.125, 0.950, -0.200] }, in: 'chest', grasp: LOOSE, out: 0.25 }, { t: 1.72, off: [0.050, 0.030, 0.095], grasp: WIDE }, ...takeHold(2.10),
];
/** Fingers lifted from the rim and laid round it again, one after the other from the little one on. */
const flexes = (t: number, made: Grasp): HandKey[] => {
  const half: Grasp = { knuckles: [0.04, 0.24, 0.55, made.knuckles[3]], joints: [0.28, 0.46, 0.54, made.joints[3]], thumb: [-0.98, -0.40] };
  const most: Grasp = { knuckles: [0.28, 0.58, made.knuckles[2], made.knuckles[3]], joints: [0.44, 0.74, made.joints[2], made.joints[3]], thumb: [-0.90, -0.28] };
  return [{ t }, { t: t + 0.20, grasp: WIDE }, { t: t + 0.26, grasp: WIDE }, { t: t + 0.34, grasp: half }, { t: t + 0.42, grasp: most }, { t: t + 0.52 }];
};

/** A fist in front of the shoulder, so high. */
const fist = (y: number, z: number): Hold => ({ at: [0.27, y, z], along: [-0.10, 0.90, -0.42], palm: [-0.74, 0.20, 0.64] });
/** A finger on the red button on the dashboard, in the car's own metres; so far before it. The arm goes between the wheel and the lever. */
export const BUTTON: Vec3 = [-0.084, 0.698, -0.556];
const button = (off: number): Hold => ({ at: v3.add(BUTTON, [off * 0.12, off * 0.40, off]), along: [0.19, -0.33, -0.92], palm: [-0.06, -0.94, 0.33], tip: 'index' });

/**
 * Fingers behind the handle of the driver's door, in the car's own metres; so far out of its pocket. That is open at the back,
 * so they come from there, with the palm towards the driver.
 */
export const HANDLE: Vec3 = [-0.764, 0.796, 0.168];
const handle = (off: number): Hold => ({ at: v3.add(HANDLE, [-0.55 * off, 0.35 * off, 0.75 * off]), along: [0.584, -0.731, -0.352], palm: [-0.532, -0.018, -0.846], tip: 'middle' });

/** The switch that feeds the whole car: where a finger lies on its lever while that points up, which is off. In the car's own metres. */
export const MASTER: Vec3 = [-0.082, 0.7605, -0.5545];
/** How far it has turned while everything is off, radians. */
export const OFF = -0.795;
const flick = (down: number, off: number): Hold => ({ at: v3.add(MASTER, [off * 0.20, off * 0.85 - 0.0125 * down, off * 0.5]), along: [0.487, -0.046, -0.872], palm: [0.03, -0.72, 0.69], tip: 'index' });
/** On the ball of the gear lever, in the car's own metres; `on` by how much the lever has turned, `off` so far above it. */
export const LEVER = { base: [0.010, 0.553, -0.330] as Vec3, ball: [-0.0142, 0.8145, -0.3761] as Vec3 };
const ball = (on: number, off = 0): Hold => {
  const { base, ball: b } = LEVER;
  const [y, z] = [b[1] - base[1], b[2] - base[2]];
  const palm = v3.norm([-0.10, -0.90, -0.42]);
  // The ball lies in the hollow of the hand.
  return { at: v3.mad([b[0] + off * 0.25, base[1] + y * Math.cos(on) - z * Math.sin(on) + off, base[2] + y * Math.sin(on) + z * Math.cos(on) + off * 0.5], palm, -0.0497), along: [0.30, 0.37, -0.88], palm };
};
/** The lever in the first gear. */
const FIRST = -0.13;
/** Closed over the ball of the lever. */
const CUP: Grasp = { knuckles: [1.02, 0.60, 0.84, 0.85], joints: [0.15, 0.27, 0.13, 0.12], thumb: [-0.12, 0.36] };
/** A hand over the roof: fingers across the car, little finger ahead. In the car's own metres. */
const sweeps = (x: number, y: number, z: number, tilt = 0): Hold => ({ at: [x, y, z], along: [0.80, -0.12 + tilt, -0.45 + 1.35 * z], palm: [-0.10, -0.95, -0.20] });
/** Flat on the roof, or so far above it. */
const pats = (off: number): Hold => ({ at: [-0.48, 1.328 + off, 0.22], along: [0.97, 0.02, 0.10], palm: [0.02, -1, 0] });
/** An arm that hangs beside somebody who stands. */
const HANGS: Hold = { at: [0.25, 0.83, -0.03], along: [-0.04, -0.99, -0.12], palm: [-0.98, 0.04, 0.05] };
const HANGING: HandKey[] = [{ t: 0, hold: HANGS, in: 'chest', grasp: LOOSE }];
/** A fist over the head, so high. */
const up = (y: number, x = 0.30): Hold => ({ at: [x, y, -0.10], along: [-0.10, 0.98, -0.16], palm: [-0.35, -0.18, -0.92] });

/** The same while they lean on the car: clear of the door behind them. */
const RESTING: HandKey[] = [{ t: 0, hold: { at: [0.27, 0.84, -0.11], along: [-0.05, -0.98, -0.20], palm: [-0.97, 0.03, -0.20] }, in: 'chest', grasp: LOOSE }];
/** Hands on the hips. */
const HIPS: Hold = { at: [0.215, 1.025, -0.02], along: [-0.52, -0.42, -0.74], palm: [-0.80, 0.10, 0.50] };
/** Over from the house: see `come`. */
const COMES = walk({ from: [-3.35, -3.15], to: [-0.22, -0.62], start: 0, foot: 'R', count: 7, pace: 0.54 });
export const ACTS = {
  /** From the house over to the car, and a look at what the night has done to it. */
  come: {
    pose: 'standing',
    ...COMES,
    // The last foot comes round when they have turned to the car.
    steps: [...COMES.steps, { ...under('L', COMES.end - 0.16, COMES.end + 0.24, COMES.end + 1, 0.04), roll: 0.5 }],
    R: [...COMES.R, { t: COMES.end + 0.10, hold: HANGS, in: 'chest', grasp: LOOSE }, { t: COMES.end + 0.55, hold: { ...HIPS, at: [0.31, 1.00, -0.12] }, in: 'chest', grasp: LOOSE, out: 0.3 }, ...until(COMES.end + 3, { t: COMES.end + 0.85, hold: HIPS, in: 'chest', grasp: LOOSE, out: 0.25 })],
    L: [...COMES.L, { t: COMES.end + 0.02, hold: mirrored([{ t: 0, hold: HANGS }])[0]!.hold!, in: 'chest', grasp: LOOSE }],
    rise: [[0, 1]],
    // They walk past the back of the car's flank and turn to it with the last steps.
    turn: [[0, 2.25], [COMES.end - 1.0, 2.25], [COMES.end + 0.05, 3.243]],
    look: [[0, 0.05, -0.10], [1.2, 0.10, 0.02], [2.4, 0.22, -0.02], [3.3, 0.30, -0.06], [COMES.end + 0.3, 0, -0.12], [COMES.end + 0.8, 0.24, -0.16], [COMES.end + 1.3, -0.24, -0.16], [COMES.end + 1.8, 0.0, -0.14], [COMES.end + 2.4, 0, -0.10]],
    lean: [[0, 0, -0.10], [COMES.end - 0.6, 0, -0.10], [COMES.end + 0.4, 0, -0.06], [COMES.end + 0.9, 0, -0.05]],
  },
  /** Stands by the car, half turned to it, arms down: a look along it, a step closer, a look down the road. */
  stand: {
    pose: 'standing',
    R: HANGING,
    L: mirrored(HANGING),
    rise: [[0, 1]],
    turn: [[0, 2.05], [3.7, 2.05], [4.7, 2.40]],
    move: [[0, -0.22, -0.62], [3.7, -0.22, -0.62], [4.7, -0.16, -0.56]],
    stride: [[0, 1]],
    steps: [under('R', -0.5, -0.31, 0), under('L', -0.5, -0.3, 0), { ...under('L', 3.75, 4.10, 5, 0.035), roll: 0.25 }, { ...under('R', 4.25, 4.62, 5, 0.035), roll: 0.25 }],
    look: [[0, 0.38, -0.20], [1.9, 0.38, -0.20], [2.7, 0.70, -0.14], [4.3, 0.70, -0.14], [5.2, -0.45, 0.02], [8, -0.50, 0.02]],
    lean: [[0, 0, 0.01], [3.6, 0, 0.01], [4.4, 0, 0.03], [5.2, 0, 0]],
    cues: [[4.10, 'step'], [4.62, 'step']],
  },
  /** What they do anyway: lean on the car with their arms down, and look about. */
  wait: { pose: 'standing', R: RESTING, L: mirrored(RESTING) },
  /** Before a stage: both belts pulled tight, a hand at a time opened and closed round the wheel, then only the road. */
  ready: {
    pose: 'sitting',
    R: [...PULLS, ...flexes(2.85, ROUND_RIM)],
    // The door is close to the left elbow.
    L: [...later(mirrored(PULLS), LATE).map((k) => ({ ...k, out: Math.max(0, (k.out ?? 0) - 0.08) })), ...flexes(2.50, ROUND_RIM)],
    look: [[0, 0, -0.10], [0.4, 0.03, -0.42], [1.4, -0.02, -0.42], [1.8, 0, 0.0], [2.2, 0, 0.0], [2.38, 0, -0.17], [2.6, 0, 0.03], [4, 0, 0.0]],
    lean: [[0, 0, 0], [0.5, 0, 0.05], [0.8, 0, -0.015], [1.05, 0, 0.03], [1.28, 0, -0.02], [1.9, 0, 0]],
    shrug: [[0, 0], [0.5, 0.012], [0.8, -0.006], [1.05, 0.008], [1.28, -0.006], [1.8, 0]],
    belts: [[0.47, 0], [0.63, 1], [1.36, 1], [1.50, 0]],
    cues: [[0.62, 'belt'], [1.10, 'belt']],
  },
  /** Reaches for the button that turns the motor over, and keeps it down. */
  press: {
    pose: 'sitting',
    R: [
      { t: 0, hold: button(0.10), in: 'car', grasp: POINTS }, { t: 0.38, hold: button(0.014), in: 'car', grasp: POINT }, { t: 0.50, hold: button(0.011), in: 'car', grasp: POINT },
      { t: 0.60, hold: button(-0.004), in: 'car', grasp: { ...POINT, knuckles: [0.09, 1.05, 1.18, 1.25] } },
    ],
    look: [[0, 0.30, -0.34], [0.7, 0.30, -0.34], [1.2, 0, -0.16]],
    lean: [[0, 0, 0.30], [0.5, 0, 0.40]],
    cues: [[0.58, 'button']],
  },
  /** The best time so far. */
  joy: {
    pose: 'sitting',
    R: [
      ...letGo(0), { t: 0.34, hold: fist(1.00, -0.28), grasp: FIST }, { t: 0.53, hold: fist(1.27, -0.36), grasp: FIST, out: 0.1 }, { t: 0.72, hold: fist(1.10, -0.26), grasp: FIST }, { t: 0.92, hold: fist(1.28, -0.37), grasp: FIST, out: 0.1 },
      { t: 1.14, hold: fist(1.12, -0.27), grasp: FIST }, { t: 1.36, hold: fist(1.28, -0.36), grasp: FIST, out: 0.1 }, { t: 1.95, hold: fist(1.24, -0.35), grasp: FIST, out: 0.05 }, ...takeHold(2.56),
    ],
    L: [{ t: 0 }, ...mirrored(letGo(0.85)), { t: 1.12, off: [-0.02, 0.09, 0.08], grasp: WIDE }, { t: 1.21, off: [-0.003, 0.004, 0.006], grasp: WIDE, hit: true }, { t: 1.36, off: [-0.02, 0.09, 0.08], grasp: WIDE }, { t: 1.47, off: [-0.003, 0.004, 0.006], grasp: WIDE, hit: true }, { t: 1.72 }],
    look: [[0, 0, 0], [0.35, 0, -0.18], [0.55, 0.05, 0.22], [1.4, 0.1, 0.20], [1.9, 0.62, 0.02], [2.05, 0.62, -0.13], [2.25, 0.62, 0.05], [2.7, 0.5, 0.0], [3.4, 0, -0.05]],
    lean: [[0, 0, 0], [0.3, 0, 0.05], [0.5, 0, -0.05], [0.72, 0, 0.02], [0.92, 0, -0.05], [1.14, 0, 0.01], [1.36, 0, -0.04], [2, 0, 0]],
    shrug: [[0, 0], [0.5, 0.02], [0.72, 0], [0.92, 0.02], [1.14, 0], [1.36, 0.02], [2, 0]],
  },
  /** A run that was all right. */
  fine: {
    pose: 'sitting',
    R: [
      { t: 0 }, ...letGo(0.20), { t: 0.72, hold: { at: [0.27, 1.13, -0.42], along: [-0.35, 0.04, -0.93], palm: [-0.93, -0.05, 0.35] }, grasp: THUMB }, ...until(1.9, { t: 0.88, hold: { at: [0.28, 1.155, -0.44], along: [-0.33, 0.06, -0.94], palm: [-0.94, -0.05, 0.33] }, grasp: THUMB }),
      ...takeHold(2.46),
    ],
    look: [[0, 0, -0.05], [0.35, 0, -0.05], [0.75, 0.66, 0.02], [1.05, 0.66, -0.14], [1.3, 0.66, 0.04], [1.9, 0.6, 0.0], [2.5, 0, -0.04]],
    lean: [[0, 0, 0], [0.7, 0.03, 0.01], [1.9, 0.03, 0.01], [2.5, 0, 0]],
  },
  /** Not today. */
  gutted: {
    pose: 'sitting',
    R: [
      { t: 0 }, ...letGo(0.40), { t: 0.80, hold: { at: [0.13, 1.33, -0.47], along: [-0.25, 0.25, -0.94], palm: [-0.05, -1, -0.25] }, grasp: { ...FLAT, thumb: OVER.thumb }, out: 0.2 }, { t: 0.93, hold: { at: [0.10, 1.216, -0.57], along: [-0.25, -0.25, -0.94], palm: [-0.05, -1, 0.2] }, grasp: { ...FLAT, thumb: OVER.thumb }, out: 0.2, hit: true },
      ...until(2.6, { t: 1.5, hold: { at: [0.10, 1.211, -0.57], along: [-0.25, -0.25, -0.94], palm: [-0.05, -1, 0.2] }, grasp: OVER, out: 0.1 }), { t: 2.80, hold: { at: [0.15, 1.25, -0.52], along: [-0.25, -0.1, -0.96], palm: [-0.3, -0.95, 0.1] }, grasp: WIDE, out: 0.1 }, ...takeHold(3.24),
    ],
    look: [[0, 0, -0.05], [0.6, 0, 0.06], [0.95, 0, -0.20], [1.5, 0, -0.62], [1.75, 0.14, -0.62], [2.05, -0.14, -0.62], [2.35, 0.10, -0.62], [2.6, 0, -0.62], [3.4, 0, -0.40]],
    lean: [[0, 0, 0], [0.6, 0, -0.03], [0.95, 0, 0.09], [1.6, 0, 0.20], [2.8, 0, 0.19], [3.5, 0, 0.07]],
    shrug: [[0, 0], [0.7, 0.02], [1.0, -0.01], [1.5, 0.004], [2, 0]],
  },
  /** Before the cold start: off the car, round to the door, and the fingers behind its handle. */
  leave: {
    pose: 'standing',
    R: [
      { t: 0, hold: RESTING[0]!.hold!, in: 'chest', grasp: LOOSE }, { t: 0.30, hold: { at: [0.23, 0.97, -0.21], along: [-0.1, -0.65, -0.75], palm: [-0.95, -0.1, 0.2] }, in: 'chest', grasp: LOOSE }, { t: 0.85, hold: { at: [0.24, 0.85, -0.15], along: [0, -0.90, -0.42], palm: [-0.98, 0, 0.1] }, in: 'chest', grasp: LOOSE },
      { t: 1.52, hold: handle(0.07), in: 'car', grasp: LOOSE }, { t: 1.74, hold: handle(0.004), in: 'car', grasp: { ...HOOK, knuckles: [0.28, 0.31, 0.33, 0.37], joints: [0.58, 0.60, 0.62, 0.64] } }, { t: 1.90, hold: handle(0), in: 'car', grasp: HOOK }, { t: 2.12, hold: handle(0), in: 'car', grasp: HOOK, out: 0.12 },
    ],
    L: [
      { t: 0, hold: mirrored(RESTING)[0]!.hold!, in: 'chest', grasp: LOOSE }, { t: 0.55, hold: { at: [-0.24, 0.83, -0.10], along: [0.03, -0.96, -0.28], palm: [0.98, 0.03, 0.1] }, in: 'chest', grasp: LOOSE },
      { t: 1.10, hold: { at: [-0.25, 0.82, 0.03], along: [0.04, -0.99, -0.10], palm: [0.98, 0.04, 0.05] }, in: 'chest', grasp: LOOSE },
    ],
    look: [[0, 0.0, 0.0], [0.45, -0.30, 0.0], [1.0, -0.55, -0.12], [1.6, -0.10, -0.38], [2.1, 0, -0.36]],
    rise: [[0, 0], [0.60, 1]],
    turn: [[0, 0], [0.12, 0], [0.80, -1.35], [1.5, -3.04]],
    move: [[0, 0, 0], [0.12, 0, 0], [0.80, -0.07, -0.19], [1.45, -0.117, -0.237]],
    lean: [[0, 0, 0], [0.05, 0, 0], [0.35, 0, 0.10], [0.9, 0, 0.04], [1.65, 0, 0.25], [1.88, 0, 0.26], [2.12, 0, 0.20]],
    steps: [{ side: 'L', up: 0.22, down: 0.55, at: 0.75 }, { side: 'R', up: 0.52, down: 0.92, at: 1.12 }, { side: 'L', up: 0.90, down: 1.24, at: 1.5 }, { side: 'R', up: 1.22, down: 1.48, at: 1.5 }],
    cues: [[0.55, 'step'], [0.92, 'step'], [1.24, 'step'], [1.86, 'handle']],
  },
  /** In the cold car: both belts, a look at a windscreen that is all white, and the switch that feeds everything. */
  settle: {
    pose: 'sitting',
    R: [
      { t: 0, hold: strap(0.10), in: 'chest', grasp: ROUND, out: 0.3 }, { t: 0.30, hold: strap(1), in: 'chest', grasp: ROUND, out: 0.36 }, { t: 0.56, hold: strap(0.30), in: 'chest', grasp: ROUND, out: 0.3 },
      { t: 0.82, hold: strap(1.06), in: 'chest', grasp: ROUND, out: 0.38 }, { t: 0.96, hold: strap(1.02), in: 'chest', grasp: ROUND, out: 0.36 }, { t: 1.12, hold: { ...strap(1), at: [0.125, 0.950, -0.200] }, in: 'chest', grasp: LOOSE, out: 0.25 },
      { t: 1.38, hold: { at: [-0.135, 0.945, -0.320], along: [0.20, 0.12, -0.97], palm: [-0.20, -0.86, 0.40] }, in: 'car', grasp: LOOSE, out: 0.15 }, { t: 1.62, hold: flick(0, 0.075), in: 'car', grasp: POINTS, out: 0.1 }, { t: 1.92, hold: flick(0, 0.006), in: 'car', grasp: POINT, out: 0.1 }, { t: 2.02, hold: flick(0, 0.001), in: 'car', grasp: POINT, out: 0.1 },
      { t: 2.10, hold: flick(1, 0.0), in: 'car', grasp: POINT, out: 0.1 }, { t: 2.22, hold: flick(1, 0.002), in: 'car', grasp: POINT, out: 0.1 }, { t: 2.62, hold: flick(0.6, 0.075), in: 'car', grasp: POINT, out: 0.1 },
    ],
    L: [
      ...mirrored([{ t: 0, hold: strap(0.10), in: 'chest', grasp: ROUND, out: 0.15 }]),
      ...later(mirrored([
        { t: 0.30, hold: strap(1), in: 'chest', grasp: ROUND, out: 0.21 }, { t: 0.56, hold: strap(0.30), in: 'chest', grasp: ROUND, out: 0.15 }, { t: 0.82, hold: strap(1.06), in: 'chest', grasp: ROUND, out: 0.23 }, { t: 0.92, hold: strap(1.02), in: 'chest', grasp: ROUND, out: 0.21 },
        { t: 1.08, hold: { ...strap(1), at: [0.125, 0.950, -0.200] }, in: 'chest', grasp: LOOSE, out: 0.10 }, { t: 1.26, off: [0.050, 0.030, 0.095], grasp: WIDE }, ...takeHold(1.64),
      ]), LATE),
    ],
    look: [[0, 0.02, -0.44], [0.8, -0.02, -0.42], [1.10, 0.0, 0.02], [1.38, 0.0, 0.04], [1.66, 0.30, -0.30], [2.12, 0.30, -0.32], [2.5, 0.05, -0.26]],
    lean: [[0, 0, 0.05], [0.30, 0, -0.015], [0.56, 0, 0.03], [0.82, 0, -0.02], [1.2, 0, 0.03], [1.9, 0, 0.268], [2.2, 0, 0.268], [2.7, 0, 0.21]],
    shrug: [[0, 0.012], [0.30, -0.006], [0.56, 0.008], [0.82, -0.006], [1.2, 0]],
    belts: [[0, 1], [0.94, 1], [1.08, 0]],
    parts: { master: [[0, OFF], [2.02, OFF], [2.10, 0]] },
    cues: [[0.02, 'door'], [0.10, 'belt'], [0.62, 'belt'], [2.08, 'switch']],
  },
  /** At the line: the first gear goes in. */
  gear: {
    pose: 'sitting',
    R: [
      ...letGo(0), { t: 0.40, hold: ball(0, 0.045), in: 'car', grasp: WIDE }, { t: 0.56, hold: ball(0), in: 'car', grasp: CUP }, { t: 0.74, hold: ball(0), in: 'car', grasp: CUP }, { t: 0.90, hold: ball(FIRST), in: 'car', grasp: CUP },
      { t: 1.12, hold: ball(FIRST), in: 'car', grasp: CUP }, { t: 1.30, hold: ball(FIRST, 0.045), in: 'car', grasp: WIDE }, ...takeHold(1.78),
    ],
    look: [[0, 0, -0.02], [0.30, 0.22, -0.32], [0.62, 0.22, -0.32], [0.95, 0, 0.0], [2, 0, 0]],
    lean: [[0, 0, 0], [0.5, 0.02, 0.02], [0.9, 0.02, 0.03], [1.6, 0, 0]],
    parts: { gear: [[0, 0], [0.74, 0], [0.90, FIRST]] },
    cues: [[0.84, 'lever']],
  },
  /** One deep breath, and from then on only the road. */
  focus: {
    pose: 'sitting',
    look: [[0, 0, -0.26], [0.5, 0, -0.28], [1.05, 0, 0.05], [1.5, 0, 0.02], [3, 0, 0.02]],
    lean: [[0, 0, 0.02], [0.55, 0, -0.035], [1.1, 0, 0.015], [2, 0, 0.01]],
    shrug: [[0, 0], [0.55, 0.020], [1.15, -0.008], [1.9, 0]],
    cues: [[0.35, 'cloth']],
  },
  /** Out of the car after the best time so far: both fists over the head. */
  cheer: {
    pose: 'standing',
    ...(() => {
      const pumps: HandKey[] = [
        { t: 0, hold: { at: [0.25, 1.25, -0.33], along: [-0.40, 0.45, -0.80], palm: [-0.70, 0.35, 0.50] }, grasp: FIST, out: -0.55 }, { t: 0.12, hold: { at: [0.25, 1.21, -0.32], along: [-0.40, 0.42, -0.82], palm: [-0.70, 0.35, 0.50] }, grasp: FIST, out: -0.55 },
        { t: 0.42, hold: up(1.95), grasp: FIST, out: 0.1 }, { t: 0.68, hold: up(1.72, 0.34), grasp: FIST, out: 0.1 }, { t: 0.92, hold: up(1.97), grasp: FIST, out: 0.1 }, { t: 1.18, hold: up(1.74, 0.34), grasp: FIST, out: 0.1 }, { t: 1.42, hold: up(1.98), grasp: FIST, out: 0.1 },
        { t: 1.80, hold: up(1.92, 0.33), grasp: FIST, out: 0.1 }, { t: 2.20, hold: { at: [0.29, 1.36, -0.36], along: [-0.35, 0.35, -0.86], palm: [-0.80, 0.25, 0.40] }, grasp: LOOSE, out: 0.08 },
        { t: 2.50, hold: { at: [0.29, 1.03, -0.30], along: [-0.25, -0.50, -0.80], palm: [-0.92, 0.10, 0.25] }, grasp: LOOSE, out: 0.04 }, { t: 2.90, hold: HANGS, in: 'chest', grasp: LOOSE },
      ];
      return { R: pumps, L: later(mirrored(pumps), LATE).map((k, i) => (i ? k : { ...k, t: 0 })) };
    })(),
    look: [[0, 0, -0.10], [0.42, 0, 0.24], [0.68, 0.05, 0.12], [0.92, 0.05, 0.26], [1.18, 0, 0.14], [1.42, -0.05, 0.28], [2.0, -0.1, 0.16], [2.8, 0, 0]],
    rise: [[0, 1]],
    move: [[0, 0, -0.24]],
    lean: [[0, 0, 0.10], [0.42, 0, -0.07], [0.68, 0, 0.02], [0.92, 0, -0.08], [1.18, 0, 0.01], [1.42, 0, -0.08], [2.0, 0, -0.04], [2.8, 0, 0]],
    shrug: [[0, 0], [0.42, 0.03], [0.68, 0.012], [0.92, 0.03], [1.18, 0.012], [1.42, 0.03], [2, 0.02], [2.8, 0]],
    cues: [[0.30, 'cloth'], [0.84, 'cloth'], [1.34, 'cloth']],
  },
  /** Out of the car after a run that was all right: a nod to the car, and two pats on its roof. */
  nod: {
    pose: 'standing',
    R: [
      { t: 0, hold: sweeps(-0.60, 1.38, 0.20, 0.05), in: 'car', grasp: LOOSE, out: 0.1 }, { t: 0.55, hold: sweeps(-0.50, 1.42, 0.22, 0.20), in: 'car', grasp: FLAT, out: 0.1 }, { t: 0.74, hold: pats(0), in: 'car', grasp: FLAT, out: 0.1, hit: true },
      { t: 0.94, hold: sweeps(-0.50, 1.41, 0.22, 0.20), in: 'car', grasp: FLAT, out: 0.1 }, { t: 1.10, hold: pats(0), in: 'car', grasp: FLAT, out: 0.1, hit: true }, { t: 3, hold: pats(0), in: 'car', grasp: FLAT, out: 0.1 },
    ],
    L: mirrored(HANGING),
    look: [[0, 0, -0.12], [0.5, 0.05, -0.30], [1.1, 0.05, -0.32], [1.45, 0, -0.08], [1.72, 0, -0.26], [1.98, 0, -0.06], [2.22, 0, -0.18], [2.6, -0.25, -0.02], [3.2, -0.45, 0]],
    rise: [[0, 1]],
    turn: [[0, -3.04]],
    move: [[0, -0.10, -0.13]],
    lean: [[0, 0, 0.10], [0.74, 0.01, 0.15], [1.2, 0.01, 0.13], [3, 0.01, 0.10]],
    cues: [[0.74, 'pat'], [1.10, 'pat']],
  },
  /** Out of the car after a run to forget: the head goes down, and a boot into the snow. */
  slump: {
    pose: 'standing',
    ...(() => {
      // Both hands were on the helmet a moment ago; now they fall.
      const drop: HandKey[] = [{ t: 0, hold: { at: [0.20, 1.24, -0.34], along: [-0.45, 0.20, -0.85], palm: [-0.55, 0.45, 0.60] }, grasp: LOOSE }, { t: 0.42, hold: { at: [0.20, 1.14, -0.33], along: [-0.42, -0.15, -0.85], palm: [-0.60, 0.30, 0.50] }, grasp: LOOSE }, { t: 0.72, hold: { at: [0.25, 0.94, -0.24], along: [-0.10, -0.75, -0.60], palm: [-0.95, 0.05, 0.10] }, grasp: LOOSE }, { t: 1.10, hold: { ...HANGS, at: [0.27, 0.84, -0.06] }, grasp: LOOSE }];
      return { R: drop, L: later(mirrored(drop), LATE).map((k, i) => (i ? k : { ...k, t: 0 })) };
    })(),
    look: [[0, 0, -0.10], [0.45, 0, 0.26], [0.80, 0, 0.24], [1.25, 0, -0.52], [1.5, 0.15, -0.54], [1.78, -0.13, -0.54], [2.02, 0.05, -0.54], [2.5, 0.12, -0.58], [3.4, 0.05, -0.55]],
    lean: [[0, 0, 0], [0.5, 0, -0.03], [1.25, 0, 0.09], [3.4, 0, 0.09]],
    shrug: [[0, 0], [0.5, 0.025], [1.2, -0.012], [3.4, -0.01]],
    steps: [{ side: 'R', up: 1.92, down: 2.20, at: 2.2, by: [0.02, 0.10], high: 0.05 }, { side: 'R', up: 2.24, down: 2.50, at: 2.5, by: [0.03, -0.24], high: 0.035 }, { side: 'R', up: 2.75, down: 3.15, at: 3.2, high: 0.03 }],
    cues: [[0.62, 'cloth'], [2.36, 'scuff']],
  },
} satisfies Record<string, Act>;
export type ActName = keyof typeof ACTS;
