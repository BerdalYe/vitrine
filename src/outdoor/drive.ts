import type { Hit, Stuff } from './damage';
import { mat4, quat, type Mat4, type Quat } from '../math/mat';
import { clamp, lerp, smooth, v3, type Vec3 } from '../math/vec';
import type { Road } from './road';
import { HOUSES } from './town';
import type { Bar } from './props';
import type { Footing, Terrain, Trunk } from './terrain';
import { ROAD, sound, type Harm, type Tune } from './tune';

export interface Controls {
  /** 0..1 */
  throttle: number;
  /** 0..1. Held at a standstill it reverses. */
  brake: number;
  /** -1 left, 1 right. */
  steer: number;
  handbrake: number;
  /** 1 parts the motor from the wheels, as for waiting at a start line with the revs up. */
  clutch?: number;
  /** How far a real steering wheel has been turned, radians. `steer` is then a place of that wheel and no wish. */
  rim?: number;
  /** Where a real gear lever stands: 1 is first gear, −1 reverse, 0 none of them. */
  gate?: number;
}

export interface Wheel {
  /** Middle of the wheel on the car at rest: right, up, back. */
  hub: Vec3;
  /** Radians per second, positive rolling forwards. */
  spin: number;
  /** Angle turned so far, for drawing. */
  roll: number;
  /** Radians, positive to the right. */
  turn: number;
  /** How far the spring is pressed together, metres. */
  squeeze: number;
  /** Newtons on the ground. */
  load: number;
  /** Where it touches the snow. */
  contact: Vec3;
  footing: Footing;
  /** Speed of the tread over the snow: forwards (positive when spinning) and sideways, m/s. */
  slip: [number, number];
  /** Which way the ground faces under it. */
  normal: Vec3;
}

const G = 9.81;
const MASS = 1280;
/** Middle of mass on the car: nose-heavy, like the real one. */
const MIDDLE: Vec3 = [0, 0.47, -0.1];
/** Resistance to turning about the car's own right, up and back axes, kg m2. */
const INERTIA: Vec3 = [1900, 2050, 620];
const SPRING = 36000;
const DAMPING = { press: 2300, release: 3400 };
const ROLL_BAR = 9000;
/** The most that deep snow bears under one wheel, N: about one and a half times what the car puts there at rest. */
const YIELD = 5000;
const WHEEL_INERTIA = 1.1;
const IDLE = 950;
const AIR = 0.5 * 1.32 * 0.66;
const MAX_STEP = 1 / 240;
/** Largest angle of the front wheels. */
const LOCK = 0.62;
const WHEELBASE = 2.478;
/** From the middle of mass to the front axle. */
const NOSE = 1.13;
/** How a tyre answers: grip rises to its best at about ten degrees of slip and hardly drops after. */
/** Share of the grip that a whole car can use in a bend before it runs wide. */
const CORNER = 0.92;
const TYRE = { stiff: 12.5, shape: 1.36 };
/** Slip at which a tyre gives this share of its best grip. */
const slipFor = (share: number): number => Math.tan(Math.asin(clamp(share, -1, 1)) / TYRE.shape) / TYRE.stiff;
/** What share of the grip a tyre gives at an angle: the other way round. */
const shareAt = (angle: number): number => Math.sign(angle) * Math.sin(Math.min(TYRE.shape * Math.atan(TYRE.stiff * Math.abs(angle)), Math.PI / 2));
/**
 * The angle of the front wheels for a place of a real steering wheel, −1 to 1. Around the middle it takes a dozen degrees of
 * the wheel for one of theirs, as in a rally car; further out it gets quicker, so that nobody has to turn it round and round.
 */
export const rackFor = (at: number): number => LOCK * at * (0.62 + 0.38 * at * at);
/** Half width, half length; bottom and top of the body. */
export const BODY = { x: 0.86, front: -1.98, back: 1.92, low: 0.2, high: 1.3 };
/** What touches the snow of a car on its wheels: bumpers and sills, and the corners above them in a high bank. */
const SILLS: readonly Vec3[] = [
  [BODY.x, BODY.low, BODY.front], [-BODY.x, BODY.low, BODY.front], [BODY.x, BODY.low, BODY.back], [-BODY.x, BODY.low, BODY.back], [BODY.x, BODY.low, 0], [-BODY.x, BODY.low, 0],
  [0, BODY.low, BODY.front], [0, BODY.low, BODY.back], [BODY.x, 0.8, BODY.front], [-BODY.x, 0.8, BODY.front], [BODY.x, 0.85, BODY.back], [-BODY.x, 0.85, BODY.back],
];
/** And of one that goes over: the bulge of the wheel arches, the shoulder under the windows, the edges of the roof. */
const SHELL: readonly Vec3[] = [1, -1].flatMap((s): Vec3[] => [
  [0.84 * s, 0.6, -1.2], [0.83 * s, 0.6, 1.3], [0.78 * s, 0.84, -0.6], [0.77 * s, 0.86, 0.4], [0.62 * s, 1.12, -0.6], [0.55 * s, 1.31, -0.4], [0.56 * s, 1.33, 0.5], [0.55 * s, 1.34, 1.35], [0.68 * s, 1.0, 1.7],
]);
/** Steel on packed snow. */
const SLIDES = 0.24;
/** Leaning farther than this it is on its way over: the upward part of its own up. */
const TIPS = 0.62;

/**
 * How much of its torque the motor gives with the pedal part of the way down. A throttle that is half shut lets only so much
 * air through: enough to pull well at low revs, too little at high ones. So the car settles at a speed of its own for every
 * position of the pedal, instead of creeping up to its top speed.
 */
export function shareOf(pedal: number, rpm: number, redline = ROAD.redline): number {
  if (pedal >= 1) return 1;
  if (pedal <= 0) return 0;
  const pull = pedal ** 0.4;
  // The smaller of the two, without a corner between them.
  return Math.min(1, (pull ** -4 + airFor(pedal, rpm, redline) ** -4) ** -0.25);
}
/** Air that gets past the throttle, as a share of what the motor would like to breathe. */
const airFor = (pedal: number, rpm: number, redline: number): number => (Math.max(pedal, 0) ** 1.5 * 1.05 * redline) / Math.max(rpm, IDLE);

/** A four-wheel-drive car on snow. Forward is -z on the car, right is +x. */
export class Drive {
  readonly position: Vec3 = [0, 0, 0];
  velocity: Vec3 = [0, 0, 0];
  rotation: Quat = [0, 0, 0, 1];
  /** Turning speed, in the world's axes. */
  turning: Vec3 = [0, 0, 0];
  readonly wheels: Wheel[];
  rpm = IDLE;
  /** The speed a motor out of gear keeps by itself. */
  idle = IDLE;
  /** Set while something else decides how fast the motor turns: a starter, or nothing at all. It then drives no wheel. */
  turned: number | null = null;
  /** The body nods this far from the shaking of the motor, radians. */
  nod = 0;
  /** -1 reverse, 0.. forward gears. */
  gear = 0;
  /** Turbo pressure, 0..1. */
  boost = 0;
  /** What the engine is asked for, after gear changes and limits. */
  load = 0;
  /** Speed of the hardest knock since `takeKnock`, m/s. */
  private knock = 0;
  /** The road below the car, metres along it and to the right of its middle. */
  road: Road;
  along = 0;
  aside = 0;
  /** Moving air at the car, m/s. */
  wind: Vec3 = [0, 0, 0];
  /** 1 leaves catching slides to the car's quiet helper, 0 turns it off. */
  help = 1;
  /** The driver changes gear with `shift` instead of the gearbox by itself. */
  manual = false;
  /** A real gear lever stands between the gears. */
  neutral = false;
  /** Keeps braked wheels turning whatever the setup says. */
  antilock = false;
  /** What has broken, for whoever lets things break. */
  harm: Harm = sound();
  /** Turns a minute above what the motor bears, from changing down too early. */
  over = 0;
  private setup: Tune = ROAD;
  /** How far the springs are pressed together at rest, and at most, metres. */
  private rest = 0;
  private travel = 0;
  /** Grip under the wheels, averaged: share of the weight. */
  hold = 0.5;
  private shifting = 0;
  /** A change asked for while another one was still going on. */
  private wish = 0;
  /** Seconds since it last changed up. */
  private held = 0;
  /** How hard the driver has been asking of late. The gearbox goes by it: it believes a push at once, and calm only after a while. */
  private keen = 1;
  /** The stick, smoothed, and the angle of the front wheels. */
  private steer = 0;
  /** Where the hands have the front wheels, radians. */
  private rack = 0;
  private turn = 0;
  private reversing = false;
  /** Standing still with nothing asked of it. */
  private parked = false;
  /** Seconds the brake has been held at a standstill. */
  private waited = 0;
  private trunks: Trunk[] = [];
  private bars: Bar[] = [];
  /** Where trunks and posts touched the body since `takeHits`, in the car's own metres. */
  private hits: Hit[] = [];
  /** The last blow a side or the roof took from the ground, seconds ago, and the time since the last scratch. */
  /** Where a side or the roof lies on the snow in this frame: which spot of the car, its place and speed in the world, how deep it is in. */
  readonly rubs: { k: number; p: Vec3; v: Vec3; deep: number }[] = [];
  private landed: { t: number; at: Vec3; into: number } = { t: 9, at: [0, 0, 0], into: 0 };
  private scraped = 0;
  /** The bank that bumpers and sills went into since `takeBank`: how fast into it and how fast along it, m/s. */
  private bank = { into: 0, along: 0 };
  private trunksAt: [number, number] = [1e9, 1e9];
  up: Vec3 = [0, 1, 0];
  private right: Vec3 = [1, 0, 0];
  private back: Vec3 = [0, 0, 1];
  private readonly force: Vec3 = [0, 0, 0];
  private readonly moment: Vec3 = [0, 0, 0];

  constructor(readonly terrain: Terrain, hubs: Vec3[], readonly radius: number) {
    this.road = terrain.road;
    this.tune = ROAD;
    this.wheels = hubs.map((hub) => ({
      hub, spin: 0, roll: 0, turn: 0, squeeze: this.rest, load: 0, contact: [0, 0, 0], footing: terrain.at(0, 0), slip: [0, 0], normal: [0, 1, 0],
    }));
  }

  /** What is under the skin. Best changed while the car stands. */
  get tune(): Tune {
    return this.setup;
  }
  set tune(t: Tune) {
    this.setup = t;
    this.rest = (MASS * G) / 4 / (SPRING * t.springs);
    this.travel = this.rest + t.travel;
    this.gear = Math.min(this.gear, t.gears.length - 1);
  }
  /** Changes gear by hand, one up or down. Below first gear lies reverse, for a car that hardly moves. */
  shift(by: 1 | -1): boolean {
    const next = this.gear + by;
    if (!this.manual || next >= this.setup.gears.length || next < -1) return false;
    if (this.shifting > 0) {
      this.wish = clamp(this.wish + by, -4, 4);
      return true;
    }
    if ((next < 0 && this.speed > 1.5) || (this.gear < 0 && this.speed < -1.5)) return false;
    this.gear = next;
    this.shifting = by > 0 ? this.setup.up : this.setup.down;
    this.held = 0;
    return true;
  }

  /** Metres per second along the nose; negative in reverse. */
  get speed(): number {
    return -v3.dot(this.velocity, this.back);
  }
  /** Angle between where the car points and where it goes, positive when the tail hangs out to the right. */
  get drift(): number {
    const [f, r] = [this.speed, v3.dot(this.velocity, this.right)];
    return Math.hypot(f, r) > 1 ? Math.atan2(r, Math.abs(f)) : 0;
  }
  get heading(): Vec3 {
    return v3.scale(this.back, -1);
  }
  takeHits(): Hit[] {
    return this.hits.splice(0);
  }
  takeBank(): { into: number; along: number } {
    const b = this.bank;
    this.bank = { into: 0, along: 0 };
    return b;
  }
  /** How hard each wheel is pressed onto the road, 1 for a car that stands. */
  get pressed(): number[] {
    return this.wheels.map((w) => (w.load * 4) / (MASS * G));
  }
  /** Hardest knock since the last call. */
  takeKnock(): number {
    const k = this.knock;
    this.knock = 0;
    return k;
  }

  /** Puts the car on a road, `aside` metres right of the middle as it faces, moving along it; `way` -1: against the direction of the road. */
  place(along: number, aside = 0, speed = 0, road = this.road, way = 1): void {
    const q = road.at(along);
    const p = { x: q.x, z: q.z, tx: q.tx * way, tz: q.tz * way };
    const [x, z] = [p.x - p.tz * aside, p.z + p.tx * aside];
    const rise = (way * (road.sample(road.y, along + 1.5) - road.sample(road.y, along - 1.5))) / 3;
    this.rotation = quat.mul(quat.axisAngle([0, 1, 0], Math.atan2(-p.tx, -p.tz)), quat.axisAngle([1, 0, 0], Math.atan(rise)));
    this.axes();
    const y = this.terrain.at(x, z).support;
    this.position.splice(0, 3, ...v3.add([x, y, z], this.out([0, MIDDLE[1], MIDDLE[2]])));
    this.velocity = v3.scale(this.back, -speed);
    this.turning = [0, 0, 0];
    for (const w of this.wheels) {
      w.spin = speed / this.radius;
      w.squeeze = this.rest;
    }
    this.gear = 0;
    while (this.gear < this.setup.gears.length - 1 && this.revsAt(speed, this.gear) > 4800) this.gear++;
    this.over = 0;
    this.steer = this.rack = 0;
    this.turn = 0;
    this.neutral = false;
    this.shifting = this.wish = 0;
    this.held = 0;
    this.reversing = false;
    this.road = this.terrain.road = road;
    this.along = along;
    this.aside = aside * way;
    // What stood round the last place does not stand here.
    this.trunksAt = [1e9, 1e9];
  }

  update(dt: number, c: Controls): void {
    const n = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-6));
    if (dt <= 0) return;
    const here = this.terrain.follow(this.position[0], this.position[2]);
    this.road = here.road;
    this.along = here.s;
    this.aside = here.d;
    const moved = Math.hypot(this.position[0] - this.trunksAt[0], this.position[2] - this.trunksAt[1]);
    if (moved > 4) {
      this.trunksAt = [this.position[0], this.position[2]];
      this.trunks = this.terrain.trunks(this.position[0], this.position[2], 9);
      this.bars = this.terrain.rails(this.position[0], this.position[2], 12);
    }
    for (let i = 0; i < n; i++) {
      this.rubs.length = 0;
      this.step(dt / n, c);
    }
    // Numbers must never run away, whatever happens to the car.
    if (![...this.position, ...this.velocity, ...this.rotation, ...this.turning].every(Number.isFinite)) this.place(here.s);
  }

  // ---- One small step -------------------------------------------------------------------------------

  private step(h: number, c: Controls): void {
    this.axes();
    const { force, moment, wheels } = this;
    force.splice(0, 3, 0, -MASS * G, 0);
    moment.fill(0);
    const speed = this.speed;
    this.steering(h, c, speed);
    const drive = this.engine(h, c, speed);
    this.suspension();
    this.tyres(h, c, drive);
    this.helper(c, speed);
    this.landed.t += h;
    this.body(h);
    // Wind from the side meets twice as much car as wind from the front.
    const breeze = v3.mad(this.wind, this.right, v3.dot(this.wind, this.right));
    const through = v3.sub(this.velocity, breeze);
    this.push(v3.scale(through, -AIR * v3.len(through)), v3.add(this.position, this.out([0, 0.1, 0.25])));

    this.velocity = v3.mad(this.velocity, force, h / MASS);
    const m = this.in(moment);
    const t = this.in(this.turning);
    const spin: Vec3 = [t[0] + (m[0] / INERTIA[0]) * h, t[1] + (m[1] / INERTIA[1]) * h, t[2] + (m[2] / INERTIA[2]) * h];
    // Snow piles up against tyres that slide far sideways and slows the spin.
    spin[1] *= Math.exp(-1.9 * smooth(0.55, 1.1, Math.abs(this.drift)) * this.help * h);
    this.turning = v3.scale(this.out(spin), Math.exp(-0.25 * h));
    this.trees();
    this.houses();
    if (this.bars.length) this.rails();
    if (this.parked) {
      // Tyres that stand still stick; the slip formula above only knows rolling and sliding.
      const calm = Math.exp(-40 * h);
      this.velocity = [this.velocity[0] * calm, this.velocity[1], this.velocity[2] * calm];
      this.turning[1] *= calm;
    }
    this.position.splice(0, 3, ...v3.mad(this.position, this.velocity, h));
    const [x, y, z] = this.turning;
    const angle = Math.hypot(x, y, z) * h;
    if (angle > 1e-9) this.rotation = quat.mul(quat.axisAngle([x, y, z], angle), this.rotation);
    const l = Math.hypot(...this.rotation);
    this.rotation = this.rotation.map((q) => q / l) as Quat;
    for (const w of wheels) w.roll = (w.roll + w.spin * h) % (Math.PI * 2);
  }

  /** A real lever was moved. Reverse does not go in while the car rolls forwards, nor a gear for going forwards while it rolls back. */
  private change(gate: number): void {
    const to = gate < 0 ? -1 : Math.min(gate, this.setup.gears.length) - 1;
    this.wish = 0;
    this.neutral = gate === 0 || (to !== this.gear && (to < 0 ? this.speed > 1.5 : this.speed < -1.5));
    if (this.neutral || to === this.gear) return;
    this.gear = to;
    // The hand has taken its time already.
    this.shifting = 0.04;
    this.held = 0;
  }

  /**
   * The stick asks for a share of the grip there is, not for an angle: half of it turns half as hard at any speed.
   * The wheels are then set to the angle that gives it, measured from where the front of the car is going, so a
   * tail that hangs out is caught by itself. A real steering wheel asks for an angle, as in a real car.
   */
  private steering(h: number, c: Controls, speed: number): void {
    const v = Math.abs(speed);
    const aim = clamp(c.steer, -1, 1);
    const yaw = -v3.dot(this.turning, this.up);
    const fast = speed > 0 ? smooth(4, 9, v) : 0;
    const real = c.rim !== undefined;
    let slow = 0;
    if (real) {
      this.rack += clamp(rackFor(aim) - this.rack, -h * 9, h * 9);
      slow = this.rack;
      this.steer = lerp(slow / LOCK, shareAt(slow), fast);
    } else {
      this.steer += clamp(aim - this.steer, -h * 9, h * 9);
      slow = this.rack = this.steer * LOCK;
    }
    let turn = slow;
    if (fast > 0) {
      const going = Math.atan2(v3.dot(this.velocity, this.right) + yaw * NOSE, Math.max(v, 1));
      const { caster } = this.setup;
      // Without help the wheels are let run through the hands, so far as the caster turns them; beyond their best the tyres only scrub.
      const angle = real ? going * (this.help > 0 ? this.help : caster) + slow
        : this.help > 0 ? going * this.help + slipFor(this.steer)
        : caster > 0 ? going * caster + 0.1 * this.steer + 0.27 * this.steer * Math.abs(this.steer) * Math.abs(this.steer)
          : Math.atan(WHEELBASE * this.bendFor(this.steer, v)) + slipFor(this.steer);
      turn += (angle - slow) * fast;
    }
    this.turn += (clamp(turn, -LOCK, LOCK) - this.turn) * Math.min(1, h * 45);
    const [r, l] = [this.wheels[0]!, this.wheels[1]!];
    // The inner wheel turns a little more than the outer one.
    const { pull } = this.harm;
    r.turn = this.turn + 0.12 * this.turn * this.turn + pull;
    l.turn = this.turn - 0.12 * this.turn * this.turn + pull;
  }

  /** How tightly the car goes round with the stick here: one over the radius, right positive. */
  bendFor(steer: number, speed: number): number {
    return steer * Math.min(Math.tan(LOCK) / WHEELBASE, (CORNER * this.hold * G) / Math.max(speed * speed, 1));
  }
  /** Where the stick has to be for a bend at this speed. */
  stickFor(bend: number, speed: number): number {
    return clamp(bend / this.bendFor(1, speed), -1, 1);
  }

  /** Clever couplings, like those of a rally car, that push the nose round when the driver asks and hold it when they do not. */
  private helper(c: Controls, speed: number): void {
    const touching = this.wheels.filter((w) => w.load > 0).length / 4;
    const share = this.help * touching * smooth(3, 8, speed);
    if (share <= 0) return;
    const hand = clamp(c.handbrake);
    const x = this.steer;
    const yaw = -v3.dot(this.turning, this.up);
    // Gas in a bend lets the tail out, the handbrake lets it out far.
    const out = x * (0.1 + 0.27 * clamp(c.throttle) * x * x + 0.75 * hand);
    const want = this.bendFor(x, speed) * speed * (1 + 0.9 * hand) + (this.drift + out) * (1.9 - 0.9 * hand);
    const most = 1.25 * this.hold * MASS * G * 0.5;
    const m = clamp((want - yaw) * INERTIA[1] * 8, -most, most) * share;
    for (let i = 0; i < 3; i++) this.moment[i]! -= this.up[i]! * m;
  }

  private revsAt(speed: number, gear: number): number {
    return (speed / this.radius) * this.ratio(gear) * (60 / (2 * Math.PI));
  }
  /** Turns of the motor for one of the wheels. */
  private ratio(gear: number): number {
    const { gears, final } = this.setup;
    return (gear < 0 ? -gears[0]! : gears[gear]!) * final;
  }

  /** Torque for the four wheels together, Nm. */
  private engine(h: number, c: Controls, speed: number): number {
    const { setup: t, manual, harm } = this;
    // Brake at a standstill means backwards; throttle means forwards again.
    this.waited = !manual && speed < 0.6 && c.brake > 0.12 && c.throttle < 0.1 ? this.waited + h : 0;
    if (this.waited > 0.35) this.reversing = true;
    if (this.reversing && (manual || c.throttle > 0.1 || (c.brake < 0.05 && speed > -0.3))) this.reversing = false;
    const dead = harm.power <= 0;
    if (this.turned !== null || dead) {
      this.rpm = this.turned ?? Math.max(0, this.rpm - 1800 * h);
      if (dead) this.load = 0;
      this.boost *= 1 - Math.min(1, h * 7);
      this.gear = 0;
      return 0;
    }
    if (manual && c.gate !== undefined) this.change(c.gate);
    else this.neutral = false;
    const pedal = this.reversing ? c.brake : c.throttle;
    const spin = this.wheels.reduce((s, w) => s + w.spin, 0) / 4;
    if (!manual) this.gear = this.reversing ? -1 : Math.max(this.gear, 0);
    const ratio = this.ratio(this.gear);
    const parted = (c.clutch ?? 0) > 0.5 || this.neutral;
    const locked = parted ? 0 : (spin * ratio * 60) / (2 * Math.PI);
    // Below walking pace the clutch slips and the engine keeps its own speed.
    // Held on the handbrake it spins up as far as it likes, ready to go.
    const free = this.idle + (this.neutral ? t.redline - this.idle : 2700 + (t === ROAD ? 0 : 2300 * clamp(c.handbrake))) * pedal;
    const target = Math.max(locked, Math.min(free, t.redline));
    this.rpm += clamp(target - this.rpm, -9000 * h, 16000 * h) + (target - this.rpm) * Math.min(1, h * 9) * 0.5;
    this.over = manual ? Math.max(0, locked - t.redline - 300) : 0;
    this.rpm = clamp(this.rpm, IDLE * 0.9, t.redline + 150 + Math.min(this.over, 1500));

    this.shifting = Math.max(0, this.shifting - h);
    if (this.wish && this.shifting <= 0) {
      const by = this.wish > 0 ? 1 : -1;
      this.wish -= by;
      this.shift(by);
    }
    this.held += h;
    // Off the pedal altogether it waits in the gear it is in.
    if (pedal > 0.04) this.keen += (pedal - this.keen) * Math.min(1, h * (pedal > this.keen ? 12 : 0.9));
    const up = 2500 + (t.redline - 2950) * smooth(0.12, 0.72, this.keen);
    if (!manual && !this.reversing && this.shifting <= 0) {
      // Going by the road speed as well keeps a spinning wheel from rushing through the gears.
      const real = this.revsAt(Math.max(speed, 0), this.gear);
      const lower = this.gear > 0 ? this.revsAt(Math.max(speed, 0), this.gear - 1) : Infinity;
      // In a slide the wheels spin faster than the car goes: the next gear would leave the motor without breath as soon as they grip.
      const bent = Math.max(Math.abs(this.steer) ** 2, smooth(0.1, 0.25, Math.abs(this.drift))) * smooth(6, 11, speed);
      const sure = lerp(Math.min(3300, up * 0.9), up * 0.8, bent);
      // Braking for a bend, and on the gas in one, it takes the gear that pulls out of it, even if the foot asks for little.
      const eager = c.throttle > 0.7 || (c.brake > 0.3 && this.keen > 0.4) ? 1 : c.throttle > 0.15 ? smooth(0.1, 0.45, bent) : 0;
      // Once it has changed up it stays there for a while, unless the brakes are on or the motor would labour.
      const settled = this.held > 1.6 || c.brake > 0.2 || real < 1700;
      if (this.rpm > up && this.gear < t.gears.length - 1 && real > sure && c.throttle > 0.04) {
        this.gear++;
        this.shifting = t.up;
        this.held = 0;
      } else if (settled && lower < Math.min(up * 0.69, lerp(3200, 4300, eager))) {
        this.gear--;
        this.shifting = t.down;
      }
    }
    // In a hard bend the tyres need their grip for turning, so the engine holds some of its force back.
    const spare = 1 - 0.78 * this.help * this.steer * this.steer * smooth(7, 15, speed);
    const on = this.shifting > 0 ? 0.05 : Math.min(1, Math.max(pedal, airFor(pedal, this.rpm, t.redline))) * spare;
    const share = this.shifting > 0 ? 0.05 : shareOf(pedal, this.rpm, t.redline) * spare;
    const limiter = 1 - smooth(t.redline - 150, t.redline + 50, this.rpm);
    this.load = share * limiter;
    const blown = Math.max(this.load, t.antilag * smooth(2600, 3800, this.rpm)) * smooth(1500, t.blows, this.rpm);
    this.boost += (blown - this.boost) * Math.min(1, h * (blown > this.boost ? t.spool : 7));
    const pull = t.torque(this.rpm) * this.load * (t.lazy + (1 - t.lazy) * this.boost) * harm.power;
    // Lifting off lets the engine brake, more so at high revs; easing off does so in part.
    const drag = smooth(IDLE, 2400, locked) * (1 - on) * (10 + 45 * (this.rpm / t.redline));
    return parted ? 0 : (pull - drag) * ratio * 0.9;
  }

  private suspension(): void {
    const { wheels, up, setup, harm, travel } = this;
    const heave: number[] = [];
    wheels.forEach((w, i) => {
      // The wheel at full droop, then pressed up until it rests on the snow.
      const low = v3.add(this.position, this.out([w.hub[0], w.hub[1] - this.rest - MIDDLE[1], w.hub[2] - MIDDLE[2]]));
      w.footing = this.terrain.at(low[0], low[2]);
      // A round wheel rolls up a step before its middle reaches it.
      const ahead = v3.scale(this.back, -Math.sign(w.spin || 1) * 0.17);
      const step = this.terrain.at(low[0] + ahead[0], low[2] + ahead[2]).support - 0.053;
      const rest = Math.max(w.footing.support, step);
      w.squeeze = clamp((rest + this.radius - 0.05 * harm.flat[i]! - low[1]) / Math.max(up[1], 0.3), 0, travel + 0.12);
      w.contact = [low[0], rest, low[2]];
      heave.push(w.squeeze);
    });
    this.hold = wheels.reduce((n, w) => n + w.footing.grip, 0) / 4;
    wheels.forEach((w, i) => {
      if (w.squeeze <= 0 || up[1] < 0.2) {
        w.load = 0;
        return;
      }
      const e = 0.3;
      const [x, , z] = w.contact;
      const n = v3.norm([
        this.terrain.at(x - e, z).support - this.terrain.at(x + e, z).support, 2 * e, this.terrain.at(x, z - e).support - this.terrain.at(x, z + e).support,
      ]);
      const rate = -v3.dot(this.speedAt(w.contact), n);
      const twin = heave[i ^ 1]!;
      const damping = (rate > 0 ? DAMPING.press : DAMPING.release) * setup.dampers * (1 - 0.85 * harm.soft[i]!);
      let f = SPRING * setup.springs * (1 - 0.2 * harm.soft[i]!) * w.squeeze + damping * rate + ROLL_BAR * setup.springs * (w.squeeze - twin);
      if (w.squeeze > travel) f += 160000 * (w.squeeze - travel);
      // Snow that has been pressed down stays down: little of a landing comes back out of it.
      f *= 1 - 0.5 * w.footing.deep * smooth(0, 0.5, -rate);
      // Loose snow carries a wheel, but not one that is rammed into it: then it gives way.
      w.load = clamp(f, 0, lerp(26000, YIELD, clamp((w.footing.support - w.footing.base) / 0.1)));
      this.push(v3.scale(n, w.load), w.contact);
      w.normal = n;
    });
  }

  private tyres(h: number, c: Controls, drive: number): void {
    const { wheels, radius: r } = this;
    const [fr, fl, rr, rl] = wheels as [Wheel, Wheel, Wheel, Wheel];
    const hand = clamp(c.handbrake);
    const front = (fr.spin + fl.spin) / 2;
    const rear = (rr.spin + rl.spin) / 2;
    // Three limited-slip couplings hold the wheels together; the handbrake lets go of the middle one.
    const { couplings: [f, m, b], front: share } = this.setup;
    const antilock = this.antilock || this.setup.antilock;
    const centre = clamp((rear - front) * 42 * m, -800 * m, 800 * m) * (1 - hand);
    const split = [share * drive * (1 - hand * 0.5) + centre, (1 - share) * drive * (1 - hand) - centre];
    const across = [clamp((fl.spin - fr.spin) * 26 * f, -350 * f, 350 * f), clamp((rl.spin - rr.spin) * 60 * b, -700 * b, 700 * b)];
    // Left alone at walking pace, the car holds itself.
    const still = c.throttle < 0.02 && Math.abs(this.speed) < 0.8 && !this.reversing ? 0.4 : 0;
    this.parked = still > 0 && Math.hypot(this.velocity[0], this.velocity[2]) < 0.25 && wheels.every((w) => w.load > 0);
    const pedal = Math.max(this.reversing ? c.throttle : c.brake, still);
    wheels.forEach((w, i) => {
      const axle = i >> 1;
      const push = split[axle]! / 2 + (i & 1 ? -1 : 1) * across[axle]!;
      let brake = pedal * (axle ? 900 : 1500) + (axle ? hand * 2600 : 0) + 6;
      const f = w.footing;
      if (w.load <= 0) {
        w.spin += (push / WHEEL_INERTIA) * h;
        w.spin = Math.sign(w.spin) * Math.max(0, Math.abs(w.spin) - (brake / WHEEL_INERTIA) * h);
        w.slip = [0, 0];
        return;
      }
      const n = w.normal;
      const nose = this.out([Math.sin(w.turn), 0, -Math.cos(w.turn)]);
      const ahead = v3.norm(v3.mad(nose, n, -v3.dot(nose, n)));
      const side = v3.cross(ahead, n);
      const v = this.speedAt(w.contact);
      const vx = v3.dot(v, ahead);
      const vy = v3.dot(v, side);
      // Anti-lock: ease the brake of a wheel that is about to stop turning, unless the handbrake holds it.
      if (antilock && (axle === 0 || hand < 0.2)) brake *= smooth(0.55, 0.85, Math.abs((w.spin * r) / Math.max(Math.abs(vx), 1.2))) * 0.92 + 0.08 + (Math.abs(vx) < 1.5 ? 1 : 0);
      const pace = Math.max(Math.abs(vx), Math.abs(w.spin * r), 1.6);
      const sx = (w.spin * r - vx) / pace;
      const sy = -vy / pace;
      const slip = Math.max(Math.hypot(sx, sy), 1e-5);
      // Snow gives way gradually: the best grip comes with a good deal of slip and hardly drops after it.
      const flat = this.harm.flat[i]!;
      const best = f.grip * (1 - 0.45 * flat);
      const grip = best * w.load * (1.06 - w.load / 50000) * Math.sin(TYRE.shape * Math.atan(TYRE.stiff * slip));
      // Force per m/s of slip. Solving for the wheel's next speed with it stays calm at any step size.
      const k = grip / (slip * pace);
      const heavy = WHEEL_INERTIA + (Math.abs(this.load) > 0.02 && !hand ? 0.5 : 0.2);
      let spin = (heavy * w.spin + h * (push + k * r * vx)) / (heavy + h * k * r * r);
      const stop = (h * brake) / (heavy + h * k * r * r);
      spin = Math.abs(spin) <= stop ? 0 : spin - Math.sign(spin) * stop;
      w.spin = spin;
      const fx = k * (spin * r - vx);
      const fy = -k * vy;
      const total = Math.hypot(fx, fy);
      const most = best * w.load * 1.05;
      const cap = total > most ? most / total : 1;
      w.slip = [spin * r - vx, vy];
      // Ploughing through deep snow takes force, more the faster it goes.
      const plough = f.deep * (230 + 62 * Math.abs(vx)) + (0.02 + 0.1 * flat) * w.load;
      const slow = clamp(vx * 900, -plough, plough);
      const wade = clamp(vy * 700, -1, 1) * f.deep * (300 + 90 * Math.abs(vy));
      const p = v3.mad(w.contact, this.up, 0.13);
      this.push(v3.add(v3.scale(ahead, fx * cap - slow), v3.scale(side, fy * cap - wade)), p);
    });
  }

  /** Bumpers and sills in the snow, and sides and roof if it comes to that. */
  private body(h: number): void {
    // Only a car that leans hard gets there with its sides.
    const over = this.up[1] < 0.85;
    const lies = this.up[1] < TIPS;
    this.scraped += h;
    for (const [k, [px, py, pz]] of (over ? [...SILLS, ...SHELL] : SILLS).entries()) {
      const p = v3.add(this.position, this.out([px, py - MIDDLE[1], pz - MIDDLE[2]]));
      const f = this.terrain.at(p[0], p[2]);
      const deep = f.surface - p[1];
      if (deep <= 0) continue;
      const v = this.speedAt(p);
      // Loose snow gives way; the packed ground below it does not.
      const hard = Math.max(0, f.base - 0.02 - p[1]);
      const lift = Math.min(9000 * deep * (1 - 0.8 * smooth(0, 0.4, v[1])) + 90000 * hard, 30000) + clamp(-v[1] * (900 + 9000 * Math.min(hard * 8, 1)), 0, 12000);
      const e = 0.35;
      const slope: Vec3 = [
        this.terrain.at(p[0] - e, p[2]).surface - this.terrain.at(p[0] + e, p[2]).surface, 2 * e,
        this.terrain.at(p[0], p[2] - e).surface - this.terrain.at(p[0], p[2] + e).surface,
      ];
      const n = v3.norm(slope);
      this.push(v3.scale(n, lift), p);
      const pace = Math.hypot(v[0], v[2]);
      if (lies) this.rubs.push({ k, p, v, deep });
      if (lies && hard > 0) this.lands([px, py, pz], v, n, pace);
      if (pace > 0.05) {
        // A bank is a soft wall: it takes the speed into it and leaves most of the speed along it.
        const steep = Math.hypot(n[0], n[2]);
        if (steep > 0.1) {
          const [wx, wz] = [n[0] / steep, n[2] / steep];
          const into = -(v[0] * wx + v[2] * wz);
          // For the ear: snow a hand deep on a bank that is steep enough to be one.
          const full = smooth(0.02, 0.22, deep) * smooth(0.1, 0.45, steep);
          this.bank.into = Math.max(this.bank.into, into * full);
          this.bank.along = Math.max(this.bank.along, Math.abs(v[0] * wz - v[2] * wx) * full);
          if (into > 0) {
            const wall = Math.min(Math.min(deep, 0.5) * 16000 * into * smooth(0.1, 0.45, steep), 30000, (into * MASS) / 4 / h);
            this.push([wx * wall, 0, wz * wall], p);
          }
        }
        const drag = Math.min(deep, 0.5) * (420 + 300 * pace) + (lies ? SLIDES * (0.35 + f.grip) * lift : 0.09 * 90000 * hard);
        const most = (pace * MASS) / 8 / h;
        const slower = -Math.min(drag, most) / pace;
        this.push([v[0] * slower, 0, v[2] * slower], p);
        if (pace > 3) this.knock = Math.max(this.knock, Math.min(deep * 0.6, 0.35) * pace * 0.4);
      }
    }
  }

  /** A side or the roof comes down on the ground, or is dragged over it: dents and scratches where it touches. */
  private lands(at: Vec3, v: Vec3, n: Vec3, pace: number): void {
    const into = -v3.dot(v, n);
    if (into < 1.6 && (pace < 1.5 || this.scraped < 0.3)) return;
    const last = this.landed;
    // One corner that goes on sinking in is one blow.
    if (into >= 1.6 && last.t < 0.12 && v3.dist(last.at, at) < 0.7 && into < last.into * 1.3) return;
    this.landed = { t: 0, at, into };
    this.scraped = 0;
    if (this.hits.length < 16) this.hits.push({ at, way: v3.norm(this.in(n)), speed: Math.max(into, 0), rub: pace, width: 0.3, flat: true, of: 'snow', heard: Math.max(into, 0) });
    this.knock = Math.max(this.knock, into);
  }

  /** On its side or on its roof, and not about to fall back onto its wheels. */
  get lying(): boolean {
    return this.up[1] < TIPS;
  }

  private trees(): void {
    const { x, front, back } = BODY;
    for (const t of this.trunks) {
      if (t.part?.post.down) continue;
      const d: Vec3 = [t.x - this.position[0], 0, t.z - this.position[2]];
      const q: [number, number] = [v3.dot(d, this.right), v3.dot(d, this.back) + MIDDLE[2]];
      const near: [number, number] = [clamp(q[0], -x, x), clamp(q[1], front, back)];
      let gap: [number, number] = [q[0] - near[0], q[1] - near[1]];
      let l = Math.hypot(...gap);
      if (l >= t.r) continue;
      let deep = t.r - l;
      if (l < 1e-6) {
        // The trunk is inside the outline: leave by the nearest side.
        const outs: [number, [number, number]][] = [[x - q[0], [1, 0]], [x + q[0], [-1, 0]], [q[1] - front, [0, -1]], [back - q[1], [0, 1]]];
        const [far, way] = outs.sort((a, b) => a[0] - b[0])[0]!;
        gap = way;
        l = 1;
        deep = far + t.r;
      }
      // From the car towards the trunk, on the ground.
      const n = v3.norm(v3.add(v3.scale(this.right, gap[0] / l), v3.scale(this.back, gap[1] / l)));
      n[1] = 0;
      const p = v3.add(this.position, v3.add(v3.scale(this.right, near[0]), v3.scale(this.back, near[1] - MIDDLE[2])));
      this.against(p, n, deep, near, gap, l, t.r, !t.bare, t.of ?? (t.bare ? 'metal' : 'wood'), t.give);
      if (t.part) t.part.set.topple(t.part.post.of, this.velocity[0], this.velocity[2]);
    }
  }

  /** Rails lead along: corners and bumpers of the car are kept on the side its middle is on. */
  private rails(): void {
    const { x, front, back } = BODY;
    for (const b of this.bars) {
      const [ux, uz] = [b.bx - b.ax, b.bz - b.az];
      const long = Math.hypot(ux, uz);
      const [tx, tz] = [ux / long, uz / long];
      const off = (px: number, pz: number) => (px - b.ax) * -tz + (pz - b.az) * tx;
      const side = Math.sign(off(this.position[0], this.position[2])) || 1;
      for (const [px, pz] of [[-x, front], [0, front], [x, front], [x, 0], [x, back], [0, back], [-x, back], [-x, 0]] as const) {
        const p = v3.add(this.position, this.out([px, 0, pz - MIDDLE[2]]));
        const s = (p[0] - b.ax) * tx + (p[2] - b.az) * tz;
        const deep = 0.05 - off(p[0], p[2]) * side;
        if (s < -0.02 || s > long || deep <= 0 || deep > 2) continue;
        const n: Vec3 = [tz * side, 0, -tx * side];
        const local: [number, number] = [v3.dot(n, this.right), v3.dot(n, this.back)];
        this.against(p, n, deep, [px, pz], local, 1, 1, false, b.of ?? 'metal');
      }
    }
  }

  /** Walls are flat: here it is the corners and bumpers of the car that touch them. */
  private houses(): void {
    const { x, front, back } = BODY;
    for (const h of this.terrain.walls(this.position[0], this.position[2])) {
      const [hx, hz] = [HOUSES[h.kind][0] / 2, HOUSES[h.kind][1] / 2];
      // No part of the car is farther than this from its middle.
      if (Math.hypot(this.position[0] - h.x, this.position[2] - h.z) > Math.hypot(hx, hz) + 2.4) continue;
      const [c, s] = [Math.cos(h.turn), Math.sin(h.turn)];
      for (const [px, pz] of [[-x, front], [0, front], [x, front], [x, 0], [x, back], [0, back], [-x, back], [-x, 0]] as const) {
        const p = v3.add(this.position, this.out([px, 0, pz - MIDDLE[2]]));
        const [dx, dz] = [p[0] - h.x, p[2] - h.z];
        const q = [dx * c - dz * s, dx * s + dz * c] as const;
        const [gx, gz] = [hx - Math.abs(q[0]), hz - Math.abs(q[1])];
        if (gx <= 0 || gz <= 0) continue;
        // Into the wall it came through.
        const [ax, az] = gx < gz ? [-Math.sign(q[0]), 0] : [0, -Math.sign(q[1])];
        const n: Vec3 = [ax * c + az * s, 0, az * c - ax * s];
        const local: [number, number] = [v3.dot(n, this.right), v3.dot(n, this.back)];
        this.against(p, n, Math.min(gx, gz), [px, pz], local, 1, 1, false, 'wood');
      }
    }
  }

  /** Something solid at `p`: takes the speed towards it, along `n`, and turns the car round it. */
  private against(p: Vec3, n: Vec3, deep: number, near: [number, number], gap: [number, number], l: number, width: number, tree: boolean, of: Stuff, give = 1): void {
    const arm = v3.sub(p, this.position);
    const v = this.speedAt(p);
    const into = v3.dot(v, n);
    if (give === 1) {
      this.position[0] -= n[0] * Math.min(deep, 0.05);
      this.position[2] -= n[2] * Math.min(deep, 0.05);
    }
    if (into <= 0) return;
    const lever = arm[2] * n[0] - arm[0] * n[2];
    // What gives way takes its share of the speed once, and lies on the ground from then on.
    const j = (-1.12 * into * give) / (1 / MASS + (lever * lever) / INERTIA[1]);
    const slide = v3.mad(v, n, -into);
    if (this.hits.length < 16) this.hits.push({ at: [near[0], 0.5, near[1]], way: [-gap[0] / l, 0, -gap[1] / l], speed: into * give, rub: Math.hypot(slide[0], slide[2]), width, tree, of, heard: into * Math.sqrt(give) });
    const rub = v3.len(slide) > 0.1 ? v3.scale(v3.norm(slide), Math.max(j * 0.3, -v3.len(slide) * MASS * 0.3)) : ([0, 0, 0] as Vec3);
    const hit = v3.add(v3.scale(n, j), rub);
    hit[1] = 0;
    this.velocity = v3.mad(this.velocity, hit, 1 / MASS);
    this.turning[1] += (arm[2] * hit[0] - arm[0] * hit[2]) / INERTIA[1];
    this.knock = Math.max(this.knock, into * Math.sqrt(give));
  }

  // ---- Helpers ---------------------------------------------------------------------------------------

  private axes(): void {
    const m = mat4.compose([0, 0, 0], this.rotation);
    this.right = [m[0]!, m[1]!, m[2]!];
    this.up = [m[4]!, m[5]!, m[6]!];
    this.back = [m[8]!, m[9]!, m[10]!];
  }
  /** From the car's directions to the world's. */
  private out(v: Vec3): Vec3 {
    const { right: r, up: u, back: b } = this;
    return [r[0] * v[0] + u[0] * v[1] + b[0] * v[2], r[1] * v[0] + u[1] * v[1] + b[1] * v[2], r[2] * v[0] + u[2] * v[1] + b[2] * v[2]];
  }
  private in(v: Vec3): Vec3 {
    return [v3.dot(v, this.right), v3.dot(v, this.up), v3.dot(v, this.back)];
  }
  private speedAt(p: Vec3): Vec3 {
    return v3.add(this.velocity, v3.cross(this.turning, v3.sub(p, this.position)));
  }
  private push(f: Vec3, at: Vec3): void {
    const t = v3.cross(v3.sub(at, this.position), f);
    for (let i = 0; i < 3; i++) {
      this.force[i]! += f[i]!;
      this.moment[i]! += t[i]!;
    }
  }

  /** Where the body is, without the shaking of its motor: for whoever looks from the car and holds the head still. */
  steady(): Mat4 {
    this.axes();
    return mat4.compose(v3.sub(this.position, this.out(MIDDLE)), this.rotation);
  }
  /** Body, then the four wheels, ready for drawing. */
  matrices(): Mat4[] {
    const body = this.steady();
    // The motor twists on its mounts, and the body answers by turning about its own middle.
    const [y, z, c, s] = [MIDDLE[1], MIDDLE[2], Math.cos(this.nod), Math.sin(this.nod)];
    const shaken = this.nod ? mat4.mul(body, mat4.compose([0, y - c * y + s * z, z - s * y - c * z], quat.axisAngle([1, 0, 0], this.nod))) : body;
    return [shaken, ...this.wheels.map((w) => {
      const up = clamp(w.squeeze - this.rest, -0.09, 0.1);
      const q = quat.mul(quat.axisAngle([0, 1, 0], -w.turn), quat.axisAngle([1, 0, 0], -w.roll));
      return mat4.mul(body, mat4.compose([w.hub[0], w.hub[1] + up, w.hub[2]], q));
    })];
  }
}
