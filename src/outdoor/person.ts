import { Uniform, type Raster } from '../core/pass';
import { mat4, type Mat4 } from '../math/mat';
import { clamp, lerp, smooth, v3, type Vec3 } from '../math/vec';
import { ACTS, footAt, handAt, LATE, LOOSE, ROUND_GRIP, ROUND_KNOB, ROUND_RIM, trackAt, type Act, type ActName, type Cue, type Hold } from './acts';
import { about } from './cabin';
import personWgsl from './shaders/person.wgsl?raw';
import { Idle } from './idle';
import { Versions, type Version } from './lighter';
import { carry, fingertip, Hands, madeGrasp, posed, turned, type Bones, type Doing, type Grasp, type Pose, type Side, type Ways } from './skeleton';

/** The packed driver, standing and sitting, with the light that reaches each corner already worked out. */
export interface PersonModel extends Bones {
  /** The box around each pose. */
  lo: [Vec3, Vec3];
  size: [Vec3, Vec3];
  /** Number of corners. */
  count: number;
  /** Number of indices: body, seat belts, and what a lens in the driver's eyes must not see. */
  groups: [number, number, number];
  /** Which way the fingers point and the palm looks: standing, then sitting. */
  ways: Record<Side, [Ways, Ways]>;
  /** Whether indices have 16 bits. */
  short: boolean;
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
}

export async function unpackPerson(packed: ArrayBuffer): Promise<PersonModel> {
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  const n = new DataView(raw).getUint32(0, true);
  const { bytes, ...head } = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, n))) as Omit<PersonModel, 'vertices' | 'indices'> & { bytes: [number, number] };
  const at = 4 + n;
  const second = at + bytes[0] + (-bytes[0] & 3);
  // Index buffers are filled four bytes at a time.
  const indices = raw.slice(second, second + bytes[1] + (-bytes[1] & 3));
  return { ...head, vertices: new Uint32Array(raw.slice(at, at + bytes[0])), indices: head.short ? new Uint16Array(indices) : new Uint32Array(indices) };
}

/** Where the seat is across the car, and how much smaller than life the car's inside is: whoever sits in it is, too. */
const SEAT = -0.33;
const SMALL = 0.86;
/** The car as a whole is nearly full size. */
const TALL = 0.95;
const inSeat = (p: Vec3): Vec3 => [(p[0] - SEAT) / SMALL, p[1] / SMALL, p[2] / SMALL];
const SITS: Mat4 = new Float32Array([SMALL, 0, 0, 0, 0, SMALL, 0, 0, 0, 0, SMALL, 0, SEAT, 0, 0, 1]);

/**
 * The right hand reaches for these, in the car: the middle of the knob and of the rubber grip, which way the knuckles are
 * stacked there, which way the palm faces, and how far the middle of what it holds is from the palm, in
 * metres of the figure: out of it, and back towards the wrist. On the knob it lies from above.
 */
export const LEVERS = {
  gear: { at: [-0.0138, 0.8117, -0.3754], up: [-0.55, 0.80, -0.17], palm: [-0.70, -0.55, -0.30], deep: 0.042, back: 0.020, grasp: ROUND_KNOB },
  handbrake: { at: [0.07, 0.785, -0.371], up: [0, 0.9645, 0.264], palm: [-0.90, 0, -0.42], deep: 0.031, back: 0.020, grasp: ROUND_GRIP },
} satisfies Record<string, { at: Vec3; up: Vec3; palm: Vec3; deep: number; back: number; grasp: Grasp }>;
/** From the palm to the middle of a fist, metres. */
const FIST = 0.026;
/** How far the head is bowed in the pose they stand in, radians. */
const BOWED = 0.17;
/** How far their boots point to the right as they stand, radians. */
const POINTED: Record<Side, number> = { L: -0.12, R: 0.42 };
/** From the clutch to the brake, for the left foot. */
const TO_BRAKE = 0.098;

/** What the driver has to do with, for one frame. Names as in the cabin. */
export interface Task {
  /** Radians the wheel, the levers and the pedals have turned. */
  turns: Record<string, number>;
  /** They want the handbrake pulled. */
  pulls?: boolean;
  /** The steering column pulled up or pushed down, metres. */
  column: number;
  gear: number;
  /** m/s. */
  speed: number;
  /** Forces on the body: to the right and ahead, m/s2. */
  side: number;
  ahead: number;
  /** Where to look: to the right and up, radians. For somebody who stands: where whoever watches is, `null` if out of sight. */
  look: [number, number] | null;
  /** 0 for those who asked for calm. */
  life: number;
  /** The car's body in the world. */
  car: Mat4;
  /** How high the ground is under a place in the world, for those who walk about. */
  ground?: (x: number, z: number) => number;
}

/** Somebody who has turned to the right, and gone to their right and back. */
function gonePlace([turn, right, back]: [number, number, number]): Mat4 {
  const m = about([0, 0, 0], [0, 1, 0], -turn);
  m.set([right, 0, back], 12);
  return m;
}

/** Where the shoulder belts run before the chest of somebody who sits: a point every other centimetre or so. */
function strapsOf(m: PersonModel): Record<Side, Vec3[]> {
  const out: Record<Side, Vec3[]> = { L: [], R: [] };
  const corner = (id: number): Vec3 => {
    const [a, b] = [m.vertices[2 * m.count + id]!, m.vertices[3 * m.count + id]!];
    return [a & 0xffff, a >>> 16, b & 0xffff].map((x, i) => m.lo[1]![i]! + (x / 65535) * m.size[1]![i]!) as Vec3;
  };
  const sums = new Map<string, [Vec3, number]>();
  for (let id = 0; id < m.count; id++) {
    if (((m.vertices[m.count + id]! >>> 16) & 0xff) !== BELT) continue;
    const p = corner(id);
    if (p[1] < 0.84 || p[1] > 1.16 || p[2] > 0.05) continue;
    const key = `${p[0] < 0 ? 'L' : 'R'}${Math.floor(p[1] / 0.025)}`;
    const [sum, n] = sums.get(key) ?? [[0, 0, 0], 0];
    sums.set(key, [v3.add(sum, p), n + 1]);
  }
  for (const [key, [sum, n]] of sums) out[key[0] as Side].push(v3.scale(sum, 1 / n));
  for (const s of ['L', 'R'] as const) out[s].sort((a, b) => a[1] - b[1]);
  return out;
}

/** The driver as the engine draws them. */
export class Person {
  /** Standing by the car, sitting in it, or not there at all. */
  pose: Pose | null = null;
  /** Where they stand: feet, and radians turned to the right from north. */
  spot: Vec3 = [0, 0, 0];
  facing = 0;
  /** Colour of the piping and the stripe on the helmet. */
  accent: Vec3 = [0.32, 0.008, 0.010];
  /** Snow that has settled on them, 0..1. */
  snow = 0;

  /** How strongly they breathe out just now, 0..1. */
  breath = 0;
  /** What their acting has set off since the last step. */
  readonly cues: Cue[] = [];
  /** How far they have turned parts of the car, by name; empty while they leave them alone. */
  readonly moved: Record<string, number> = {};
  /** Where boots have come down since the last step: heel and toe, in the world. */
  readonly prints: { heel: Vec3; toe: Vec3 }[] = [];

  private readonly hands = new Hands();
  private idle = new Idle();
  /** What they act just now, and for how many seconds they have. */
  private part: { act: Act; time: number } | null = null;
  private readonly waits: { act: Act; time: number } = { act: ACTS.wait, time: 0 };
  /** Where acting has taken somebody who stands: turned to the right, gone to their right and back. */
  private gone: [number, number, number] = [0, 0, 0];
  private ground: Task['ground'];
  private time = 0;
  private gear = 0;
  /** Seconds since the last change of gear. */
  private changed = 9;
  /** How far the right hand is over at the lever and at the handbrake, 0..1. */
  private lever = 0;
  private brake = 0;
  private foot = 0;
  private readonly lean: [number, number] = [0, 0];
  private readonly look: [number, number] = [0, 0];
  bones: Mat4[];
  /** The middle of each shoulder belt, from low to high, and where a hand has hold of it: see person.wgsl. */
  private readonly straps: Record<Side, Vec3[]>;
  private held = new Array<number>(16).fill(0);
  private before: Mat4[] | null = null;
  private last: Pose | null = null;
  private readonly buffers: { verts: GPUBuffer };
  private readonly shape: Versions;
  private readonly uniform: Uniform;

  constructor(device: GPUDevice, readonly model: PersonModel, lighter?: Version[]) {
    const make = (label: string, data: Uint32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>, usage: number) => {
      const b = device.createBuffer({ label, size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    this.buffers = { verts: make('driver', model.vertices, GPUBufferUsage.STORAGE) };
    this.shape = new Versions(device, 'driver', { index: make('driver index', model.indices, GPUBufferUsage.INDEX), format: model.short ? 'uint16' : 'uint32', groups: model.groups }, lighter);
    this.uniform = new Uniform(device, 'driver', 16 + MOST_BONES * 32 + 16 + 24 + 16);
    this.straps = strapsOf(model);
    this.bones = model.bones.map(() => mat4.identity());
  }

  static compile(make: (label: string, code: string) => Raster): Raster {
    return make('driver', personWgsl);
  }

  /** How firmly the right hand has hold of the handbrake, 0..1. */
  get pulling(): number {
    return smooth(0.88, 0.985, this.brake);
  }

  /** Forgets where things were a frame ago. */
  cut(): void {
    this.before = null;
  }

  /** Acts something, from `time` on. With `null` they go back to what they usually do. */
  act(name: ActName | null, time = 0): void {
    this.part = name && { act: ACTS[name], time };
  }

  /** Moves everything on by `dt`. */
  step(dt: number, task: Task): void {
    const { hands, look, lean } = this;
    this.time += dt;
    if (this.pose !== this.last) {
      this.last = this.pose;
      this.before = null;
      this.gear = task.gear;
      this.changed = 9;
      look.fill(0);
      this.idle = new Idle();
    }
    this.breath = 0;
    this.cues.length = this.prints.length = 0;
    this.ground = task.ground;
    for (const name in this.moved) delete this.moved[name];
    if (!this.pose) return;
    if (this.pose === 'standing') {
      const near: [number, number] | null = task.look && [clamp(task.look[0], -1.15, 1.15), clamp(task.look[1], -0.4, 0.4)];
      // Those who asked for calm get somebody who just looks at them.
      const w = this.idle.step(task.life > 0 ? dt : 0, near);
      const to = task.life > 0 ? w.look : (near ?? [0, 0]);
      this.breath = w.breath * task.life;
      const doing: Doing = { time: this.time, look: [to[0], to[1]], lean: [0, 0], life: task.life, weight: w.weight, shrug: w.shrug };
      this.finish(dt, 'standing', doing, (chest) => ({ L: chest, R: chest }), task.car);
      return;
    }
    const slow = (rate: number) => 1 - Math.exp(-dt * rate);
    const [aside, up] = task.look ?? [0, 0];
    look[0] += (clamp(aside, -1.15, 1.15) - look[0]) * slow(3.2);
    look[1] += (clamp(up, -0.5, 0.45) - look[1]) * slow(3.2);
    // The belts hold the body; what is left is a lean of a few degrees.
    lean[0] += (clamp(-task.side * 0.0055, -0.06, 0.06) - lean[0]) * slow(6);
    lean[1] += (clamp(-task.ahead * 0.004, -0.045, 0.045) - lean[1]) * slow(6);

    const { turns } = task;
    if (task.gear !== this.gear) this.changed = 0;
    this.gear = task.gear;
    this.changed += dt;
    // Parked, the lever stays where it is by itself.
    const pulls = !!task.pulls && Math.abs(task.speed) > 1.5;
    this.brake += ((pulls ? 1 : 0) - this.brake) * slow(pulls ? 18 : 9);
    this.lever += ((this.changed < 0.27 && !pulls ? 1 : 0) - this.lever) * slow(this.changed < 0.27 ? 24 : 11);
    const busy = Math.max(this.lever, this.brake) > 0.04;
    // The handbrake stands at the end of their arm: the shoulder goes along.
    const after = smooth(0, 1, this.brake);
    // The cabin counts the wheel's turns against the clock.
    const wheel = -(turns['wheel'] ?? 0);
    hands.step(dt, wheel, busy);
    const press = turns['brake'] ?? 0;
    this.foot += ((press > 0.012 ? 1 : 0) - this.foot) * slow(press > 0.012 ? 24 : 7);
    this.finish(dt, 'sitting', {
      time: this.time, look: [look[0], look[1]], lean: [lean[0] + 0.05 * after, lean[1] + 0.06 * after], life: task.life * 0.7,
      feet: { L: this.pedal('L', this.foot * TO_BRAKE, Math.max(press, (turns['clutch'] ?? 0) * (1 - this.foot))), R: this.pedal('R', 0, turns['throttle'] ?? 0) },
    }, () => ({ L: this.grip('L', task), R: this.reach(this.grip('R', task), task) }), task.car);
  }

  /** Puts the acting on top of what they would do anyway, and works out all bones. */
  private finish(dt: number, pose: Pose, doing: Doing, own: (chest: Mat4) => Record<Side, Mat4>, car: Mat4): void {
    const { model } = this;
    const which = pose === 'sitting' ? 1 : 0;
    const part = this.part?.act.pose === pose ? this.part : pose === 'standing' ? this.waits : null;
    if (part) {
      const { act, time: since } = part;
      const t = (part.time += dt);
      for (const [when, cue] of act.cues ?? []) if (when > since && when <= t) this.cues.push(cue);
      for (const name in act.parts) this.moved[name] = trackAt(act.parts[name], t, [0])[0]!;
      const at = (keys: readonly (readonly number[])[] | undefined, usual: number[]) => trackAt(keys, t, usual);
      doing.look = at(act.look, doing.look) as [number, number];
      const [aside, ahead] = at(act.lean, [0, 0]) as [number, number];
      doing.lean = [doing.lean[0] + aside, doing.lean[1] + ahead];
      doing.shrug = at(act.shrug, [doing.shrug ?? 0])[0]!;
      doing.rise = at(act.rise, [0])[0]!;
      doing.twist = at(act.twist, [0])[0]!;
      doing.stride = at(act.stride, [0])[0]!;
      doing.sink = at(act.sink, [0])[0]!;
      const swing = at(act.swing, [0])[0]!;
      doing.swings = { L: swing, R: swing };
      const gone = (when: number): [number, number, number] => [trackAt(act.turn, when, [0])[0]!, ...(trackAt(act.move, when, [0, 0]) as [number, number])];
      this.gone = gone(t);
      if (act.steps) {
        const { steps } = act;
        const over = (s: Side) => footAt(steps, s, t, (when) => this.stood(gone(when)), (on) => this.stood(on), gone, model.pivots[`foot${s}`]![which]);
        doing.feet = { L: over('L'), R: over('R') };
        // The weight is over the foot that stays on the ground, and the hips are lowest while both are.
        const off = (s: Side) => steps.reduce((m, k) => (k.side === s && t > k.up && t < k.down ? Math.sin((Math.PI * (t - k.up)) / (k.down - k.up)) : m), 0);
        doing.weight = (doing.weight ?? 0) + 0.035 * (off('L') - off('R'));
      }
    } else this.gone = [0, 0, 0];
    if (pose === 'standing') doing.look = [doing.look[0], doing.look[1] + BOWED];
    doing.ways = { L: model.ways.L[which]!, R: model.ways.R[which]! };
    const chest = posed(model, pose, doing)[model.bones.findIndex(([n]) => n === 'chest')]!;
    const hands = own(chest);
    this.held.fill(0);
    if (pose === 'sitting') doing.fingers = { L: this.closed('L'), R: this.closed('R') };
    if (part) {
      const inCar = mat4.mul(mat4.invert(this.place(car)), car);
      doing.fingers ??= {};
      doing.elbows = {};
      for (const s of ['L', 'R'] as const) {
        const keys = part.act[s];
        if (!keys) continue;
        const ways = model.ways[s][which]!;
        const made = { at: model.pivots[`palm${s}`]![which]!, along: ways[0], palm: ways[1] };
        const h = handAt(keys, part.time, { made, grasp: doing.fingers[s] ?? madeGrasp(model, pose, s, ways), own: hands[s], chest, car: inCar, tip: (f, g) => fingertip(model, pose, s, ways, f, g) });
        hands[s] = h.goal;
        doing.fingers[s] = h.grasp;
        doing.elbows[s] = h.out;
        const firm = trackAt(part.act.belts, part.time - (s === 'L' ? LATE : 0), [0])[0]!;
        if (firm > 0) {
          // The middle of the fist, before the chest moved; the belt has come there from the same height.
          const fist = mat4.point(mat4.mul(mat4.invert(chest), h.goal), v3.mad(made.at, made.palm, FIST));
          const strap = this.straps[s];
          const k = strap.findIndex((q) => q[1] > fist[1]);
          const [a, b] = [strap[Math.max(0, k - 1)]!, strap.at(k)!];
          const on = v3.lerp(a, b, clamp((fist[1] - a[1]) / Math.max(b[1] - a[1], 1e-3), 0, 1));
          this.held.splice(s === 'L' ? 0 : 8, 8, ...on, firm, ...v3.sub(fist, on), 0);
        }
      }
    }
    this.bones = posed(model, pose, { ...doing, hands });
    if (!part || dt <= 0) return;
    for (const { side, down, held } of part.act.steps ?? []) if (!held && down <= part.time && down > part.time - dt) {
      const m = mat4.mul(this.place(car), this.bones[model.bones.findIndex(([n]) => n === `foot${side}`)]!);
      const [x, , z] = model.pivots[`foot${side}`]![which]!;
      const [s, c] = [Math.sin(POINTED[side]), Math.cos(POINTED[side])];
      this.prints.push({ heel: mat4.point(m, [x - s * 0.05, 0, z + c * 0.05]), toe: mat4.point(m, [x + s * 0.20, 0, z - c * 0.20]) });
    }
  }

  /** The tip of the right boot, in the world. */
  boot(car: Mat4): Vec3 {
    const at = this.model.pivots['footR']![this.pose === 'sitting' ? 1 : 0];
    return mat4.point(mat4.mul(this.place(car), this.bones[this.model.bones.findIndex(([n]) => n === 'footR')]!), v3.add(at, [0, -0.05, -0.18]));
  }
  /** Where breath leaves the closed helmet, under its chin, and which way: in the world. */
  mouth(car: Mat4): { at: Vec3; way: Vec3 } {
    const m = mat4.mul(this.place(car), this.bones[this.model.bones.findIndex(([n]) => n === 'head')]!);
    const head = this.model.pivots['head']![this.pose === 'sitting' ? 1 : 0];
    return { at: mat4.point(m, v3.add(head, [0, -0.075, -0.15])), way: v3.norm(turned(m, [0, -0.55, -1])) };
  }

  /** How a hand is closed that works: open while it is off the rim, or on its way to a lever. */
  private closed(side: Side): Grasp {
    const way = side === 'R' ? Math.max(this.lever, this.brake) : 0;
    // It opens as it leaves and closes only when it is there.
    const open = Math.max(this.hands.off[side], smooth(0.02, 0.2, way) * smooth(0.97, 0.8, way) * 1.25);
    const mix = (a: readonly number[], b: readonly number[], t: number) => a.map((x, i) => x + (b[i]! - x) * t) as never;
    const between = (a: Grasp, b: Grasp, t: number): Grasp => ({ knuckles: mix(a.knuckles, b.knuckles, t), joints: mix(a.joints, b.joints, t), thumb: mix(a.thumb, b.thumb, t) });
    const there = between(LEVERS.gear.grasp, LEVERS.handbrake.grasp, this.brake / Math.max(this.lever + this.brake, 1e-6));
    return between(between(ROUND_RIM, there, smooth(0.3, 0.7, way)), { ...LOOSE, thumb: [-0.9, -0.4] }, open);
  }
  /** The hand as it goes round with the rim; lifted a little towards the driver while it lets go. */
  private grip(side: Side, task: Task): Mat4 {
    const [hub, axis] = this.wheel;
    const m = about(hub, axis, -this.hands.round[side]);
    const off = this.hands.off[side];
    const from = v3.sub(this.model.pivots[`palm${side}`]![1], hub);
    const out = turned(m, v3.norm(v3.mad(from, axis, -v3.dot(from, axis))));
    const by = v3.add(v3.scale(out, off * 0.035), v3.scale(axis, off * 0.03));
    m[12]! += by[0];
    m[13]! += by[1] + task.column / SMALL;
    m[14]! += by[2];
    return m;
  }
  /** Where the right hand is that has hold of a lever, which has turned with it. */
  private onLever(name: keyof typeof LEVERS, turn: number): Hold {
    const { at, up, palm, deep, back } = LEVERS[name];
    const pivot = this.pivots[name];
    const lever = pivot ? about(pivot[0], pivot[1], turn) : mat4.identity();
    const over = turned(lever, v3.norm(up));
    const faces = turned(lever, palm);
    const into = v3.norm(v3.mad(faces, over, -v3.dot(faces, over)));
    const along = v3.cross(into, over);
    return { at: v3.mad(v3.mad(inSeat(mat4.point(lever, at)), into, -deep), along, back), along, palm: into };
  }
  private made(side: Side): Hold {
    const [along, palm] = this.model.ways[side][1];
    return { at: this.model.pivots[`palm${side}`]![1], along, palm };
  }
  /** The right hand on its way from the rim to a lever: back towards the driver first, then round the grip from the right. */
  private reach(held: Mat4, task: Task): Mat4 {
    const { lever, brake } = this;
    const share = Math.max(lever, brake);
    if (share < 0.002) return held;
    const made = this.made('R');
    const [a, b] = [this.onLever('gear', task.turns['gear'] ?? 0), this.onLever('handbrake', task.turns['handbrake'] ?? 0)];
    const over = brake / (lever + brake);
    const s = smooth(0, 1, share);
    const mix = (from: Vec3, k: 'at' | 'along' | 'palm') => v3.lerp(from, v3.lerp(a[k], b[k], over), s);
    const at = mix(mat4.point(held, made.at), 'at');
    const bow = Math.sin(Math.PI * s);
    // Wide of the grip, with the fingers open, and only then forwards and in.
    at[0] += 0.11 * smooth(0.2, 0.6, s) * smooth(1, 0.7, s);
    at[1] += 0.03 * bow;
    at[2] += 0.085 * bow;
    return carry(made.at, made.along, made.palm, at, mix(turned(held, made.along), 'along'), mix(turned(held, made.palm), 'palm'));
  }
  private pedal(side: Side, across: number, press: number): Mat4 {
    const ankle = this.model.pivots[`foot${side}`]![1];
    // The heel stays where it is while the toes go down.
    const heel = v3.add(ankle, [0, -0.07, 0.035]);
    const m = about(heel, [1, 0, 0], -press * 1.1);
    m[12]! += across / SMALL;
    return m;
  }

  /** Where the car's own levers turn, and the hub of the wheel with the way it faces, as the figure sees it. */
  private pivots: Record<string, [Vec3, Vec3]> = {};
  private wheel: [Vec3, Vec3] = [inSeat([-0.325, 0.86, -0.425]), [0, Math.sin(0.3665), Math.cos(0.3665)]];
  fit(pivots: Record<string, [Vec3, Vec3]>): void {
    this.pivots = pivots;
    const w = pivots['wheel'];
    if (w) this.wheel = [inSeat(w[0]), v3.norm(w[1])];
  }

  /** From the figure into the world. */
  place(car: Mat4): Mat4 {
    return this.pose === 'sitting' ? mat4.mul(car, SITS) : mat4.mul(this.stand(), this.stood(this.gone));
  }
  /** Where somebody who has not gone anywhere stands. */
  private stand(): Mat4 {
    const m = about([0, 0, 0], [0, 1, 0], -this.facing);
    for (let i = 0; i < 12; i++) m[i]! *= TALL;
    m.set(this.spot, 12);
    return m;
  }
  /** Turned and gone from there, on the ground as it is at that place. */
  private stood(gone: [number, number, number]): Mat4 {
    const m = gonePlace(gone);
    if (!this.ground || (!gone[1] && !gone[2])) return m;
    const [x, , z] = mat4.point(this.stand(), [m[12]!, 0, m[14]!]);
    m[13]! += (this.ground(x, z) - this.spot[1]) / TALL;
    return m;
  }

  /** `around` gives the light from all sides for a figure that stands like this matrix; `reading` is the lamp in the roof of the car. */
  write(car: Mat4, around: (m: Mat4) => [Vec3, Vec3, Vec3, Vec3], inside: number, adapted: number, reading = 0, dials = 0): void {
    if (!this.pose) return;
    const { model } = this;
    const m = this.place(car);
    const now = this.bones.map((b) => mat4.mul(m, b));
    const then = this.before ?? now;
    this.before = now;
    const size = this.pose === 'sitting' ? SMALL : TALL;
    const straight = m.map((x, i) => (i < 12 ? x / size : x));
    const light = around(straight);
    const spare = new Array<number>((MOST_BONES - model.bones.length) * 16).fill(0);
    this.uniform.set([
      ...model.lo.flatMap((p) => [...p, 0]), ...model.size.flatMap((p) => [...p, 0]),
      ...now.flatMap((b) => [...b]), ...spare, ...then.flatMap((b) => [...b]), ...spare, ...mat4.invert(car),
      ...light[0], inside, ...light[1], reading, ...light[2], dials, ...light[3], 0,
      this.pose === 'sitting' ? 1 : 0, model.count, adapted, this.pose === 'sitting' ? 0 : this.snow, ...this.accent, 0, ...this.held,
    ]);
  }

  /**
   * `whole` adds helmet and neck brace, which a lens in the driver's eyes would sit in. The picture may stray from the real
   * shape by as many metres as `allowed` says.
   */
  draw(pass: GPURenderPassEncoder, how: Raster, stuff: GPUTexture | null, whole: boolean, allowed: number): void {
    if (!this.pose) return;
    const { index, format, groups } = this.shape.within(allowed);
    const [body, belts, top] = groups as [number, number, number];
    how.begin(pass, { person: this.uniform.buffer, verts: this.buffers.verts, ...(stuff ? { stuffTex: stuff } : {}) });
    pass.setIndexBuffer(index, format);
    pass.drawIndexed(this.pose === 'sitting' ? body + belts : body);
    if (whole) pass.drawIndexed(top, 1, body + belts);
  }
}

/** As many as person.wgsl has room for. */
export const MOST_BONES = 44;
/** What the belts are called in the packed figure: see wardrobe.py. */
const BELT = 14;

/** Piping in the colour of the car, or red with a car that has none. */
export function accentFor(paint: Vec3): Vec3 {
  const most = Math.max(...paint);
  const least = Math.min(...paint);
  const red: Vec3 = [0.32, 0.008, 0.01];
  if (most <= 0 || (most - least) / most < 0.55) return red;
  // Cloth never shines as deep as lacquer: lift the dark ones.
  const k = lerp(1, 0.3 / most, 0.75);
  return [paint[0] * k, paint[1] * k, paint[2] * k];
}
