import { mat4, type Mat4 } from '../math/mat';
import { clamp, v3, type Vec3 } from '../math/vec';
import { about } from './cabin';

/**
 * How the driver moves. Every matrix here says how a bone has moved away from the pose the figure was made in, so a figure at
 * rest is all identities. Metres; right, up, back of the figure.
 */

export type Side = 'L' | 'R';
export interface Bones {
  /** Name and number of the parent, -1 for none. Parents come first. */
  bones: [string, number][];
  /** Where each bone turns: standing, then sitting. */
  pivots: Record<string, [Vec3, Vec3]>;
}
export const POSES = ['standing', 'sitting'] as const;
export type Pose = (typeof POSES)[number];

const col = (m: Mat4, i: number): Vec3 => [m[i * 4]!, m[i * 4 + 1]!, m[i * 4 + 2]!];
/** A direction, turned with the matrix. */
export const turned = (m: Mat4, d: Vec3): Vec3 => [
  m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2], m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2], m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
];
/** The part of `a` that is square to `n`, one metre long. */
const square = (a: Vec3, n: Vec3): Vec3 => v3.norm(v3.mad(a, n, -v3.dot(a, n)));

/** Carries point `p` to `q`, direction `a` to `b`, and the side `m` to `n` as well as that allows. */
export function carry(p: Vec3, a: Vec3, m: Vec3, q: Vec3, b: Vec3, n: Vec3): Mat4 {
  const [x0, x1] = [v3.norm(a), v3.norm(b)];
  const [y0, y1] = [square(m, x0), square(n, x1)];
  const [z0, z1] = [v3.cross(x0, y0), v3.cross(x1, y1)];
  const o = new Float32Array(16);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 4 + r] = x1[r]! * x0[c]! + y1[r]! * y0[c]! + z1[r]! * z0[c]!;
  const t = v3.sub(q, turned(o, p));
  o.set([...t, 1], 12);
  return o;
}

/**
 * An arm or a leg, bent so that its end gets where it should. `made` are its three joints as built, `root` how the bone it
 * hangs on has moved. Out of reach it is stretched almost straight towards the place. `swivel` turns the elbow about the line
 * from shoulder to wrist. Returns the upper and the lower half.
 */
export function limb(made: [Vec3, Vec3, Vec3], root: Mat4, end: Vec3, swivel = 0): [Mat4, Mat4] {
  const [s0, e0, w0] = made;
  const s1 = mat4.point(root, s0);
  const [l1, l2] = [v3.dist(s0, e0), v3.dist(e0, w0)];
  const to = v3.sub(end, s1);
  const d = clamp(v3.len(to), Math.abs(l1 - l2) + 1e-3, (l1 + l2) * 0.998);
  const [u0, u1] = [v3.norm(v3.sub(w0, s0)), v3.norm(to)];
  // The elbow keeps to the side it was on, seen along the arm.
  const b0 = square(v3.sub(e0, s0), u0);
  const n0 = v3.cross(u0, b0);
  const own = carry([0, 0, 0], u0, b0, [0, 0, 0], u1, swung(u0, u1, b0));
  const swing = swivel ? mat4.mul(about([0, 0, 0], u1, swivel), own) : own;
  const [b1, n1] = [turned(swing, b0), turned(swing, n0)];
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const e1 = v3.mad(v3.mad(s1, u1, along), b1, Math.sqrt(Math.max(l1 * l1 - along * along, 0)));
  const w1 = v3.mad(s1, u1, d);
  return [carry(s0, v3.sub(e0, s0), n0, s1, v3.sub(e1, s1), n1), carry(e0, v3.sub(w0, e0), n0, e1, v3.sub(w1, e1), n1)];
}
/** `m` after the shortest turn that takes `a` to `b`. */
function swung(a: Vec3, b: Vec3, m: Vec3): Vec3 {
  const axis = v3.cross(a, b);
  const l = v3.len(axis);
  return l < 1e-6 ? m : turned(about([0, 0, 0], axis, Math.atan2(l, v3.dot(a, b))), m);
}

/** How far `hand` has turned about the line `along` more than `arm` has, radians. */
export function twistOf(arm: Mat4, hand: Mat4, along0: Vec3): number {
  const axis = v3.norm(turned(arm, along0));
  const side = square(Math.abs(along0[1]) < 0.8 * v3.len(along0) ? [0, 1, 0] : [1, 0, 0], v3.norm(along0));
  const [a, b] = [square(turned(arm, side), axis), square(turned(hand, side), axis)];
  return Math.atan2(v3.dot(v3.cross(a, b), axis), v3.dot(a, b));
}

const FINGERS = ['index', 'middle', 'ring', 'small'] as const;
export type Finger = (typeof FINGERS)[number];
/** From the last joint of a finger to its pad, in a glove. */
const PAD = 0.011;
/** How much longer the glove is than a stretched finger. */
const GLOVE = 0.003;
type Four = [number, number, number, number];
/** How a hand is closed, radians. */
export interface Grasp {
  /** Bend of the fingers, from the index on, at the knuckles and at the joints in their middle; 0 is straight. */
  knuckles: Four;
  joints: Four;
  /** The thumb laid towards the fingers, and folded over the palm, from the way it was made. */
  thumb: [number, number];
  /** How far the last joint of the index is stretched from the way it was made. */
  last?: number;
}
/** Which way the fingers of a hand point and its palm looks. */
export type Ways = [along: Vec3, palm: Vec3];
/** The hand as it was made. */
export function madeGrasp(model: Bones, pose: Pose, side: Side, [along, palm]: Ways): Grasp {
  const which = POSES.indexOf(pose);
  const bend = (from: string, to: string) => {
    const d = v3.sub(model.pivots[to]![which]!, model.pivots[from]![which]!);
    return Math.atan2(v3.dot(d, palm), v3.dot(d, along));
  };
  const knuckles = FINGERS.map((f) => bend(f + side, `${f}Tip${side}`)) as Four;
  return { knuckles, joints: FINGERS.map((f, i) => bend(`${f}Tip${side}`, `${f}End${side}`) - knuckles[i]!) as Four, thumb: [0, 0] };
}

/** Where the pad of a finger is on a hand that has not moved, but is closed in some other way. */
export function fingertip(model: Bones, pose: Pose, side: Side, ways: Ways, finger: Finger, grasp: Grasp): Vec3 {
  const at = (name: string) => model.pivots[name + side]![POSES.indexOf(pose)]!;
  const i = FINGERS.indexOf(finger);
  const made = madeGrasp(model, pose, side, ways);
  const over = v3.cross(...ways);
  const [knuckle, joint, end] = [at(finger), at(`${finger}Tip`), at(`${finger}End`)];
  const bent = mat4.mul(about(knuckle, over, grasp.knuckles[i]! - made.knuckles[i]!), about(joint, over, grasp.joints[i]! - made.joints[i]!));
  if (finger === 'index' && grasp.last) return mat4.point(mat4.mul(bent, about(end, over, -grasp.last)), v3.mad(at('indexPad'), v3.norm(v3.sub(at('indexPad'), end)), GLOVE));
  return mat4.point(bent, v3.mad(end, v3.norm(v3.sub(end, joint)), PAD));
}

/** What the figure is doing. Angles in radians, lengths in metres of the figure. */
export interface Doing {
  /** Seconds, for breath and sway. */
  time: number;
  /** Where the head looks: to the right, up. */
  look: [number, number];
  /** How far the trunk leans: to the right, forwards. */
  lean: [number, number];
  /** 0 leaves out breath and sway. */
  life: number;
  /** Metres that the hips have gone over to the right, and that the shoulders are drawn up. */
  weight?: number;
  shrug?: number;
  /** Where the wrists are to be, and how the hands have turned. Without them the arms go with the body. */
  hands?: Partial<Record<Side, Mat4>>;
  /** How far the elbows are lifted out to their own side, radians. */
  elbows?: Partial<Record<Side, number>>;
  /** Whether the elbows point back, as those of arms that swing do, 0..1. */
  swings?: Partial<Record<Side, number>>;
  /** How the hands are closed, for those that are not as they were made. */
  fingers?: Partial<Record<Side, Grasp>>;
  ways?: Record<Side, Ways>;
  /** For somebody who leans on something: how far they have straightened up, 0..1. */
  rise?: number;
  /** The same for the ankles. */
  feet?: Partial<Record<Side, Mat4>>;
  /** For somebody who walks: how far the hips have turned to the right and the shoulders back again, and how straight ahead the knees point, 0..1. */
  twist?: number;
  stride?: number;
  /** How much lower the hips are than with straight legs: metres. */
  sink?: number;
}

/** Which way the knees and the elbows of somebody who walks point, for the right side. */
const KNEE: Vec3 = [0.10, 0, -1];
const ELBOW: Vec3 = [0.42, 0, 1];
/** How far the middle joint of a limb between two places has to come round, from the side it was made on, to point towards `to`. */
function round(made: [Vec3, Vec3, Vec3], root: Mat4, end: Vec3, to: Vec3): number {
  const [u0, u1] = [v3.norm(v3.sub(made[2], made[0])), v3.norm(v3.sub(end, mat4.point(root, made[0])))];
  const own = square(swung(u0, u1, square(v3.sub(made[1], made[0]), u0)), u1);
  const goal = square(to, u1);
  return Math.atan2(v3.dot(v3.cross(own, goal), u1), v3.dot(own, goal));
}

/** The matrices of all bones, in the order of the model. */
export function posed(model: Bones, pose: Pose, doing: Doing): Mat4[] {
  const which = POSES.indexOf(pose);
  const at = (name: string) => model.pivots[name]![which]!;
  const number = new Map(model.bones.map(([name], i) => [name, i]));
  const out = model.bones.map(() => mat4.identity());
  const get = (name: string) => out[number.get(name)!]!;
  const set = (name: string, m: Mat4) => (out[number.get(name)!] = m);
  const { time: t, life, look, lean } = doing;
  const X: Vec3 = [1, 0, 0];
  const Y: Vec3 = [0, 1, 0];
  const Z: Vec3 = [0, 0, 1];
  const turn = (name: string, ...turns: [Vec3, number][]) => {
    const p = at(name);
    return turns.reduce((m, [axis, a]) => mat4.mul(m, about(p, axis, a)), mat4.identity());
  };
  const hang = (name: string, own: Mat4) => {
    const parent = model.bones[number.get(name)!]![1];
    set(name, parent < 0 ? own : mat4.mul(out[parent]!, own));
  };

  // Nobody stands still, not even between two shifts of their weight.
  const standing = pose === 'standing' ? life : 0;
  const shift = (doing.weight ?? 0) + standing * (0.003 * Math.sin(t * 0.52) + 0.0015 * Math.sin(t * 1.13 + 1));
  const rock = standing * (0.002 * Math.sin(t * 0.37 + 2) + 0.0015 * Math.sin(t * 0.91));
  const breath = life * Math.sin(t * 1.55);
  const twist = doing.twist ?? 0;
  const hips = mat4.identity();
  // Off the car: the hips come forward over the feet and the back straightens.
  const up = doing.rise ?? 0;
  // Whoever walks stands taller still, for the legs are nearly straight under them.
  hips.set([shift, -Math.abs(shift) * 0.15 + 0.030 * up + 0.022 * (doing.stride ?? 0), rock - 0.13 * up], 12);
  hips[13]! -= doing.sink ?? 0;
  hang('hips', mat4.mul(hips, turn('hips', [Y, -twist], [Z, -shift * 0.9], [X, -0.17 * up])));
  // Hips go down as far as the legs need to reach the ground.
  if (doing.feet && pose === 'standing') {
    const low = Math.max(0, ...(['L', 'R'] as const).map((s) => {
      const [hip, foot] = [mat4.point(get('hips'), at(`thigh${s}`)), mat4.point(doing.feet![s] ?? mat4.identity(), at(`foot${s}`))];
      const long = (v3.dist(at(`thigh${s}`), at(`shin${s}`)) + v3.dist(at(`shin${s}`), at(`foot${s}`))) * 0.993;
      return hip[1] - foot[1] - Math.sqrt(Math.max(long * long - (hip[0] - foot[0]) ** 2 - (hip[2] - foot[2]) ** 2, 0.01));
    }));
    get('hips')[13]! -= low;
  }
  hang('belly', turn('belly', [Y, twist * 0.9], [Z, shift * 0.7 - lean[0] * 0.45], [X, -lean[1] * 0.45 + 0.10 * up]));
  hang('chest', turn('chest', [Y, twist * 0.9], [Z, shift * 0.6 - lean[0] * 0.55], [X, -lean[1] * 0.55 + breath * 0.0045], [Y, -look[0] * 0.14 + standing * 0.012 * Math.sin(t * 0.43)]));
  // The head stays level when the trunk leans.
  hang('neck', turn('neck', [Y, -twist * 0.8], [Z, lean[0] * 0.4], [Y, -look[0] * 0.34], [X, look[1] * 0.35 + lean[1] * 0.4 - breath * 0.003]));
  hang('head', turn('head', [Z, lean[0] * 0.4], [Y, -look[0] * 0.52 + life * 0.012 * Math.sin(t * 0.71 + 0.4)], [X, look[1] * 0.65 + lean[1] * 0.4 + life * 0.008 * Math.sin(t * 0.97)]));

  for (const side of ['L', 'R'] as const) {
    const q = side === 'L' ? -1 : 1;
    const lift = mat4.identity();
    lift[13] = 0.0022 * breath + (doing.shrug ?? 0);
    hang(`shoulder${side}`, mat4.mul(lift, turn(`shoulder${side}`, [Z, q * 0.006 * breath])));
    const arm: [Vec3, Vec3, Vec3] = [at(`arm${side}`), at(`fore${side}`), at(`hand${side}`)];
    const goal = doing.hands?.[side];
    if (goal) {
      const wrist = mat4.point(goal, arm[2]);
      const back = doing.swings?.[side] ?? 0;
      const [upper, lower] = limb(arm, get(`shoulder${side}`), wrist, (doing.elbows?.[side] ?? 0) * -q + (back && back * round(arm, get(`shoulder${side}`), wrist, turned(get('chest'), [q * ELBOW[0], ELBOW[1], ELBOW[2]]))));
      set(`arm${side}`, upper);
      set(`fore${side}`, lower);
      // The wrist ends where the arm does, even if that is short of the goal.
      const hand = goal.slice();
      const short = v3.sub(mat4.point(lower, arm[2]), mat4.point(goal, arm[2]));
      for (let i = 0; i < 3; i++) hand[12 + i]! += short[i]!;
      set(`hand${side}`, hand);
      const along = v3.sub(arm[2], arm[1]);
      set(`twist${side}`, mat4.mul(lower, about(arm[1], along, twistOf(lower, hand, along) * 0.55)));
    } else {
      // Hanging arms follow the sway a little late.
      const loose = standing * 0.012 * Math.sin(t * 0.52 - 0.5);
      hang(`arm${side}`, turn(`arm${side}`, [Z, loose - q * 0.004 * breath], [X, standing * 0.010 * Math.sin(t * 0.61 + q)]));
      hang(`fore${side}`, turn(`fore${side}`, [X, standing * 0.012 * Math.sin(t * 0.61 + q - 0.6)]));
      hang(`twist${side}`, mat4.identity());
      hang(`hand${side}`, turn(`hand${side}`, [X, standing * 0.02 * Math.sin(t * 0.8 + q)]));
    }
    if (number.has(`thumb${side}`)) {
      const ways = doing.ways?.[side];
      const grasp = ways && doing.fingers?.[side];
      const made = grasp && madeGrasp(model, pose, side, ways);
      FINGERS.forEach((f, i) => {
        const bend = (name: string, by: 'knuckles' | 'joints') => hang(name, grasp ? turn(name, [v3.cross(...ways), grasp[by][i]! - made![by][i]!]) : mat4.identity());
        bend(f + side, 'knuckles');
        bend(`${f}Tip${side}`, 'joints');
      });
      if (number.has(`indexLast${side}`)) hang(`indexLast${side}`, grasp?.last ? turn(`indexLast${side}`, [v3.cross(...ways!), -grasp.last]) : mat4.identity());
      // The thumb lies across the palm and goes out to its own side.
      hang(`thumb${side}`, grasp ? turn(`thumb${side}`, [ways[1], grasp.thumb[0] * q], [ways[0], -grasp.thumb[1] * q]) : mat4.identity());
    }
    const leg: [Vec3, Vec3, Vec3] = [at(`thigh${side}`), at(`shin${side}`), at(`foot${side}`)];
    const foot = doing.feet?.[side] ?? mat4.identity();
    const ankle = mat4.point(foot, leg[2]);
    const [thigh, shin] = limb(leg, get('hips'), ankle, doing.stride ? doing.stride * round(leg, get('hips'), ankle, turned(get('hips'), [q * KNEE[0], KNEE[1], KNEE[2]])) : 0);
    set(`thigh${side}`, thigh);
    set(`shin${side}`, shin);
    set(`foot${side}`, foot);
  }
  return out;
}

/** How far a hand goes round with the wheel before it lets go, radians, and how far it can go at all. */
const FAR = 1.25;
const MOST = 1.75;
/** Seconds to take hold somewhere else. */
const REGRIP = 0.2;

/**
 * Two hands on a steering wheel. They hold it at nine and three and go round with it; when one has gone as far as is
 * comfortable, it lets go, reaches back and takes hold again. Never both at once.
 */
export class Hands {
  /** How far each hand is round from its usual place, clockwise as the driver sees it, radians. */
  readonly round: Record<Side, number> = { L: 0, R: 0 };
  /** How far each hand is off the rim just now, 0..1. */
  readonly off: Record<Side, number> = { L: 0, R: 0 };
  private wheel = 0;
  private calm = 0;
  private moving: { side: Side; from: number; to: number; time: number } | null = null;

  /** `busy`: the right hand is somewhere else. */
  step(dt: number, wheel: number, busy = false): void {
    const by = wheel - this.wheel;
    this.wheel = wheel;
    this.calm = Math.abs(wheel) < 0.12 && Math.abs(by) < 0.6 * dt + 1e-6 ? this.calm + dt : 0;
    for (const s of ['L', 'R'] as const) {
      // Faster than hands can follow, the rim slips through them.
      if (this.moving?.side !== s) this.round[s] = clamp(this.round[s] + by, -MOST, MOST);
    }
    if (busy) {
      if (this.moving?.side === 'R') this.moving = null;
      this.round.R = clamp(wheel, -0.5, 0.5);
      this.off.R = 0;
    }
    if (!this.moving) {
      const far = (['L', 'R'] as const).filter((s) => !(busy && s === 'R')).sort((a, b) => Math.abs(this.round[b]) - Math.abs(this.round[a]))[0]!;
      const now = this.round[far];
      if (Math.abs(now) > FAR) this.moving = { side: far, from: now, to: -0.45 * Math.sign(now), time: 0 };
      else if (this.calm > 0.35 && Math.abs(now) > 0.2) this.moving = { side: far, from: now, to: 0, time: 0 };
    }
    const m = this.moving;
    if (!m) return;
    m.time += dt;
    const x = Math.min(1, m.time / REGRIP);
    const s = x * x * (3 - 2 * x);
    this.round[m.side] = m.from + (m.to - m.from) * s;
    this.off[m.side] = Math.sin(Math.PI * x);
    if (x >= 1) {
      this.off[m.side] = 0;
      this.moving = null;
    }
  }
}

export { col as column };
