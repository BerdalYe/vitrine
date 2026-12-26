import type { Quat } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import type { Body } from './body';
import { knock, soft, yielding, type Soft } from './contact';

/** Something that ties two bodies together. */
export abstract class Joint {
  /** Whether the two bodies it ties still bump into each other. */
  collide = false;
  constructor(readonly a: Body, readonly b: Body) {}
  prepare(_h: number): void {}
  abstract warmStart(): void;
  abstract solve(s: Soft, pull: boolean): void;
}

const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
/** An arm in the body's own space, as it points now. */
const arm = (b: Body, l: Vec3): Vec3 => [
  b.r00 * l[0] + b.r01 * l[1] + b.r02 * l[2],
  b.r10 * l[0] + b.r11 * l[1] + b.r12 * l[2],
  b.r20 * l[0] + b.r21 * l[1] + b.r22 * l[2],
];
/** World direction or offset in the body's own space. */
const own = (b: Body, w: Vec3): Vec3 => [
  b.r00 * w[0] + b.r10 * w[1] + b.r20 * w[2],
  b.r01 * w[0] + b.r11 * w[1] + b.r21 * w[2],
  b.r02 * w[0] + b.r12 * w[1] + b.r22 * w[2],
];
const armTo = (b: Body, p: Vec3): Vec3 => own(b, [p[0] - b.x, p[1] - b.y, p[2] - b.z]);

/** Solves K x = v for a symmetric K given as xx, yy, zz, xy, xz, yz. */
function solve3(k: number[], v: Vec3): Vec3 {
  const [a, b, c, d, e, f] = k as [number, number, number, number, number, number];
  const x = b * c - f * f, y = e * f - d * c, z = d * f - b * e;
  const m = a * x + d * y + e * z;
  if (Math.abs(m) < 1e-30) return [0, 0, 0];
  const n = 1 / m;
  return [
    n * (x * v[0] + y * v[1] + z * v[2]),
    n * (y * v[0] + (a * c - e * e) * v[1] + (d * e - a * f) * v[2]),
    n * (z * v[0] + (d * e - a * f) * v[1] + (a * b - d * d) * v[2]),
  ];
}
function addPoint(k: number[], b: Body, r: Vec3): void {
  if (b.im === 0) return;
  const [x, y, z] = r;
  // im - [r] I [r]
  const { i00: a, i01: d, i02: e, i11: g, i12: f, i22: c } = b;
  const m00 = -z * d + y * e, m01 = -z * g + y * f, m02 = -z * f + y * c;
  const m10 = z * a - x * e, m11 = z * d - x * f, m12 = z * e - x * c;
  const m20 = -y * a + x * d, m21 = -y * d + x * g;
  k[0]! += b.im - m01 * z + m02 * y;
  k[1]! += b.im + m10 * z - m12 * x;
  k[2]! += b.im - m20 * y + m21 * x;
  k[3]! += m00 * z - m02 * x;
  k[4]! += -m00 * y + m01 * x;
  k[5]! += -m10 * y + m11 * x;
}
const slip = (a: Body, ra: Vec3, b: Body, rb: Vec3): Vec3 => [
  b.vx + b.wy * rb[2] - b.wz * rb[1] - a.vx - a.wy * ra[2] + a.wz * ra[1],
  b.vy + b.wz * rb[0] - b.wx * rb[2] - a.vy - a.wz * ra[0] + a.wx * ra[2],
  b.vz + b.wx * rb[1] - b.wy * rb[0] - a.vz - a.wx * ra[1] + a.wy * ra[0],
];
const turned = (b: Body, v: Vec3): Vec3 => [
  b.i00 * v[0] + b.i01 * v[1] + b.i02 * v[2],
  b.i01 * v[0] + b.i11 * v[1] + b.i12 * v[2],
  b.i02 * v[0] + b.i12 * v[1] + b.i22 * v[2],
];

/** Holds a point of one body on a point of the other, and lets both turn freely. A ball in a socket, a link of chain. */
export class Pin extends Joint {
  protected readonly la: Vec3;
  protected readonly lb: Vec3;
  private j: Vec3 = [0, 0, 0];

  constructor(a: Body, b: Body, at: Vec3, atB: Vec3 = at) {
    super(a, b);
    this.la = armTo(a, at);
    this.lb = armTo(b, atB);
  }
  /** Where it is now. */
  get at(): Vec3 {
    return v3.add([this.a.x, this.a.y, this.a.z], arm(this.a, this.la));
  }
  protected put(j: Vec3): void {
    const { a, b } = this;
    knock(a, -j[0], -j[1], -j[2], ...arm(a, this.la));
    knock(b, j[0], j[1], j[2], ...arm(b, this.lb));
  }
  warmStart(): void {
    this.put(this.j);
  }
  solve(s: Soft, pull: boolean): void {
    const { a, b } = this;
    const ra = arm(a, this.la);
    const rb = arm(b, this.lb);
    const v = slip(a, ra, b, rb);
    const [rate, share, give] = pull ? [s.rate, s.mass, s.impulse] : [0, 1, 0];
    const k = [0, 0, 0, 0, 0, 0];
    addPoint(k, a, ra);
    addPoint(k, b, rb);
    const d = solve3(k, [
      v[0] + rate * (b.x + rb[0] - a.x - ra[0]),
      v[1] + rate * (b.y + rb[1] - a.y - ra[1]),
      v[2] + rate * (b.z + rb[2] - a.z - ra[2]),
    ]);
    const j: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      j[i] = -share * d[i]! - give * this.j[i]!;
      this.j[i]! += j[i]!;
    }
    this.put(j);
  }
}

export interface HingeOptions {
  /** Furthest it opens each way, in radians from where it was made. */
  limits?: [number, number];
  /** Turns by itself: radians per second, and the strongest it can push, in newton metres. */
  motor?: { speed: number; torque: number };
}

/** A door hinge or an axle: turns about one line only. */
export class Hinge extends Pin {
  private readonly da: Vec3;
  private readonly db: Vec3;
  private readonly rest: Quat;
  private j2: [number, number] = [0, 0];
  private jm = 0;
  private jl = 0;
  private torque = 0;
  private h = 1;
  readonly options: HingeOptions;

  constructor(a: Body, b: Body, at: Vec3, axis: Vec3, options: HingeOptions = {}) {
    super(a, b, at);
    const n = v3.norm(axis);
    this.da = own(a, n);
    this.db = own(b, n);
    this.rest = mul(conj(a.rotation), b.rotation);
    this.options = options;
  }
  /** Radians opened from where it was made. */
  get angle(): number {
    const q = mul(mul(conj(this.a.rotation), this.b.rotation), conj(this.rest));
    const along = v3.dot([q[0], q[1], q[2]], this.da);
    const x = 2 * Math.atan2(along, q[3]);
    return x > Math.PI ? x - 2 * Math.PI : x < -Math.PI ? x + 2 * Math.PI : x;
  }
  private frame(): [Vec3, Vec3, Vec3] {
    const n = arm(this.a, this.da);
    const u = v3.norm(v3.cross(n, Math.abs(n[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0]));
    return [n, u, v3.cross(n, u)];
  }
  private spin(t: Vec3): void {
    this.a.twist(-t[0], -t[1], -t[2]);
    this.b.twist(t[0], t[1], t[2]);
  }
  override prepare(h: number): void {
    this.h = h;
    this.torque = this.options.motor ? this.options.motor.torque * h : 0;
  }
  override warmStart(): void {
    super.warmStart();
    const [n, u, w] = this.frame();
    this.spin(v3.add(v3.scale(n, this.jm + this.jl), v3.add(v3.scale(u, this.j2[0]), v3.scale(w, this.j2[1]))));
  }
  override solve(s: Soft, pull: boolean): void {
    const { a, b } = this;
    const [n, u, w] = this.frame();
    const rel = (): Vec3 => [b.wx - a.wx, b.wy - a.wy, b.wz - a.wz];
    const both = (x: Vec3) => v3.add(turned(a, x), turned(b, x));
    const [rate, share, give] = pull ? [s.rate, s.mass, s.impulse] : [0, 1, 0];
    const along = v3.dot(n, both(n));
    const { motor, limits } = this.options;
    if (motor && along > 0) {
      const old = this.jm;
      this.jm = Math.max(-this.torque, Math.min(this.torque, old - (v3.dot(rel(), n) - motor.speed) / along));
      this.spin(v3.scale(n, this.jm - old));
    }
    if (limits && along > 0) {
      const angle = this.angle;
      for (const [side, room] of [[1, angle - limits[0]], [-1, limits[1] - angle]] as const) {
        if (side * this.jl < 0) continue;
        const old = Math.abs(this.jl);
        const v = v3.dot(rel(), n) * side;
        const bias = room > 0 ? room / this.h : rate * room;
        const [m, g] = room > 0 ? [1, 0] : [share, give];
        const next = Math.max(0, old - (m * (v + bias)) / along - g * old);
        this.jl = side * next;
        this.spin(v3.scale(n, side * (next - old)));
      }
    }
    // The two axles must stay in line.
    const off = v3.cross(n, arm(b, this.db));
    const r = rel();
    const [ku, kw] = [both(u), both(w)];
    const [k00, k01, k11] = [v3.dot(u, ku), v3.dot(u, kw), v3.dot(w, kw)];
    const det = k00 * k11 - k01 * k01;
    if (det > 0) {
      const x = v3.dot(r, u) + rate * v3.dot(off, u);
      const y = v3.dot(r, w) + rate * v3.dot(off, w);
      const p = (-share * (k11 * x - k01 * y)) / det - give * this.j2[0];
      const q = (-share * (k00 * y - k01 * x)) / det - give * this.j2[1];
      this.j2[0] += p;
      this.j2[1] += q;
      this.spin(v3.add(v3.scale(u, p), v3.scale(w, q)));
    }
    super.solve(s, pull);
  }
}

/** Glues two bodies together as they stand. */
export class Weld extends Pin {
  private readonly rest: Quat;
  private jr: Vec3 = [0, 0, 0];
  constructor(a: Body, b: Body, at: Vec3) {
    super(a, b, at);
    this.rest = mul(conj(a.rotation), b.rotation);
  }
  private spin(t: Vec3): void {
    this.a.twist(-t[0], -t[1], -t[2]);
    this.b.twist(t[0], t[1], t[2]);
  }
  override warmStart(): void {
    super.warmStart();
    this.spin(this.jr);
  }
  override solve(s: Soft, pull: boolean): void {
    const { a, b } = this;
    const e = mul(b.rotation, conj(mul(a.rotation, this.rest)));
    const f = e[3] < 0 ? -2 : 2;
    const [rate, share, give] = pull ? [s.rate, s.mass, s.impulse] : [0, 1, 0];
    const k = [a.i00 + b.i00, a.i11 + b.i11, a.i22 + b.i22, a.i01 + b.i01, a.i02 + b.i02, a.i12 + b.i12];
    const d = solve3(k, [b.wx - a.wx + rate * f * e[0], b.wy - a.wy + rate * f * e[1], b.wz - a.wz + rate * f * e[2]]);
    const j: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      j[i] = -share * d[i]! - give * this.jr[i]!;
      this.jr[i]! += j[i]!;
    }
    this.spin(j);
    super.solve(s, pull);
  }
}

export interface LinkOptions {
  /** Metres. Left out, the distance when it was made. */
  length?: number;
  /** A rope only pulls: it goes slack when the ends come closer. */
  slack?: boolean;
  /** Makes it a spring: swings per second, and damping (0 swings on, 1 stops at once). */
  spring?: { hertz: number; damping: number };
}

/** Keeps two points a set distance apart: a rod, a rope or a spring. */
export class Link extends Joint {
  override collide = true;
  private readonly la: Vec3;
  private readonly lb: Vec3;
  length: number;
  private j = 0;
  private readonly own: Soft | null;
  private h = 1;

  constructor(a: Body, b: Body, atA: Vec3, atB: Vec3, readonly options: LinkOptions = {}) {
    super(a, b);
    this.la = armTo(a, atA);
    this.lb = armTo(b, atB);
    this.length = options.length ?? v3.dist(atA, atB);
    this.own = options.spring ? { rate: 0, mass: 1, impulse: 0 } : null;
  }
  get ends(): [Vec3, Vec3] {
    const { a, b } = this;
    return [v3.add([a.x, a.y, a.z], arm(a, this.la)), v3.add([b.x, b.y, b.z], arm(b, this.lb))];
  }
  private line(): { ra: Vec3; rb: Vec3; n: Vec3; d: number } {
    const { a, b } = this;
    const ra = arm(a, this.la);
    const rb = arm(b, this.lb);
    const v: Vec3 = [b.x + rb[0] - a.x - ra[0], b.y + rb[1] - a.y - ra[1], b.z + rb[2] - a.z - ra[2]];
    const d = v3.len(v);
    return { ra, rb, n: d > 1e-9 ? v3.scale(v, 1 / d) : [0, 1, 0], d };
  }
  override prepare(h: number): void {
    this.h = h;
    const s = this.options.spring;
    if (s && this.own) soft(s.hertz, s.damping, h, this.own);
  }
  private put(j: number, ra: Vec3, rb: Vec3, n: Vec3): void {
    knock(this.a, -n[0] * j, -n[1] * j, -n[2] * j, ...ra);
    knock(this.b, n[0] * j, n[1] * j, n[2] * j, ...rb);
  }
  warmStart(): void {
    const { ra, rb, n } = this.line();
    this.put(this.j, ra, rb, n);
  }
  solve(s: Soft, pull: boolean): void {
    const { a, b } = this;
    const { ra, rb, n, d } = this.line();
    const over = d - this.length;
    const k = yielding(a, ...ra, ...n) + yielding(b, ...rb, ...n);
    if (k <= 0) return;
    let v = v3.dot(slip(a, ra, b, rb), n);
    let share = 1, give = 0;
    if (this.own) {
      // A real spring works all the time, not only while errors are being closed.
      if (!pull) return;
      v += this.own.rate * over;
      share = this.own.mass;
      give = this.own.impulse;
    } else if (this.options.slack && over < 0) v += over / this.h;
    else if (pull) {
      v += s.rate * over;
      share = s.mass;
      give = s.impulse;
    }
    let next = this.j - (share * v) / k - give * this.j;
    if (this.options.slack) next = Math.min(0, next);
    this.put(next - this.j, ra, rb, n);
    this.j = next;
  }
}

/** A hand that holds a body by one spot and pulls it along, no harder than it can. */
export class Grab extends Joint {
  override collide = true;
  private readonly lb: Vec3;
  private j: Vec3 = [0, 0, 0];
  private readonly own: Soft = { rate: 0, mass: 1, impulse: 0 };
  private most = 0;
  private steady = 0;
  private lift: Vec3 = [0, 0, 0];
  target: Vec3;

  constructor(ground: Body, body: Body, at: Vec3, private readonly hertz: number, private readonly strength: number) {
    super(ground, body);
    this.lb = armTo(body, at);
    this.target = at;
  }
  /** The spot being held. */
  get at(): Vec3 {
    return v3.add([this.b.x, this.b.y, this.b.z], arm(this.b, this.lb));
  }
  override prepare(h: number): void {
    soft(this.hertz, 1, h, this.own);
    this.most = this.strength * this.b.mass * (v3.len(this.b.world.gravity) || 9.81) * h;
    // Fingers also keep a thing from spinning.
    this.steady = 1 - Math.exp(-h * 11);
    // They carry its weight as well, so that it does not sag below them.
    this.lift = v3.scale(this.b.world.gravity, -this.b.mass * h);
  }
  warmStart(): void {
    knock(this.b, ...v3.add(this.j, this.lift), ...arm(this.b, this.lb));
  }
  solve(_s: Soft, pull: boolean): void {
    if (!pull) return;
    const { b, own: s } = this;
    b.wx -= b.wx * this.steady;
    b.wy -= b.wy * this.steady;
    b.wz -= b.wz * this.steady;
    const r = arm(b, this.lb);
    const k = [0, 0, 0, 0, 0, 0];
    addPoint(k, b, r);
    const d = solve3(k, [
      b.vx + b.wy * r[2] - b.wz * r[1] + s.rate * (b.x + r[0] - this.target[0]),
      b.vy + b.wz * r[0] - b.wx * r[2] + s.rate * (b.y + r[1] - this.target[1]),
      b.vz + b.wx * r[1] - b.wy * r[0] + s.rate * (b.z + r[2] - this.target[2]),
    ]);
    const old = this.j;
    let next: Vec3 = [0, 1, 2].map((i) => old[i]! - s.mass * d[i]! - s.impulse * old[i]!) as Vec3;
    const l = v3.len(next);
    if (l > this.most) next = v3.scale(next, this.most / l);
    knock(b, next[0] - old[0], next[1] - old[1], next[2] - old[2], ...r);
    this.j = next;
  }
}
