import type { Quat } from '../math/mat';
import type { Vec3 } from '../math/vec';
import type { Node } from '../scene/scene';
import { bulk, SUBSTANCES, type Part, type Shape, type Substance, type SubstanceName } from './shape';
import { MOVED } from './state';
import type { World } from './world';

export interface BodyParams {
  /** One shape, or several fixed together. */
  shape: Shape | Part[];
  /** What it is made of: a name from `SUBSTANCES`, or your own values. */
  substance?: SubstanceName | Substance;
  position?: Vec3;
  rotation?: Quat;
  /** Metres per second. */
  velocity?: Vec3;
  /** Radians per second about each axis. */
  spin?: Vec3;
  /** Never moves, whatever hits it. */
  fixed?: boolean;
  /** Kilograms. Worked out from the substance when left out. */
  mass?: number;
  /** The drawn object that follows this body. */
  node?: Node;
  /** Bodies with the same group number, other than 0, pass through each other. */
  group?: number;
  /** Share of speed and of spin lost per second to the air. */
  drag?: number;
  spinDrag?: number;
}

/** One shape of a body, with everything about it worked out in world space for the current step. */
export class Collider {
  /** Place on the body, from its centre of mass. */
  readonly at: Vec3;
  readonly turn: Quat;
  /** Centre of the shape. */
  x = 0;
  y = 0;
  z = 0;
  /** Corners, face normals and face offsets for a hull; the two end points for a capsule. */
  readonly wv: Float64Array;
  readonly wn: Float64Array;
  readonly wd: Float64Array;
  /** Direction of the shape's own Y axis, which cylinders and capsules turn about. */
  ax = 0;
  ay = 1;
  az = 0;
  /** Tight box. */
  readonly box = new Float64Array(6);
  proxy = -1;
  id = -1;

  constructor(readonly body: Body, readonly shape: Shape, at: Vec3, turn: Quat) {
    this.at = at;
    this.turn = turn;
    const hull = shape.kind === 'hull' ? shape.hull : null;
    this.wv = new Float64Array(hull ? hull.verts.length : shape.kind === 'capsule' ? 6 : 0);
    this.wn = new Float64Array(hull ? hull.normals.length : 0);
    this.wd = new Float64Array(hull ? hull.offsets.length : 0);
  }

  private lx = 0; private ly = 0; private lz = 0;
  /** Adds a push from something that holds it up, given as the way to that thing. */
  lean(x: number, y: number, z: number): void {
    this.lx += x;
    this.ly += y;
    this.lz += z;
  }

  /** Moves everything along without turning it. */
  shift(x: number, y: number, z: number): void {
    this.x += x;
    this.y += y;
    this.z += z;
    const { wv, wn, wd } = this;
    for (let i = 0; i < wv.length; i += 3) {
      wv[i]! += x;
      wv[i + 1]! += y;
      wv[i + 2]! += z;
    }
    for (let f = 0; f < wd.length; f++) wd[f]! += wn[f * 3]! * x + wn[f * 3 + 1]! * y + wn[f * 3 + 2]! * z;
  }

  /** Follows the body. `down` is where gravity pulls. */
  place(down: Vec3): void {
    const b = this.body;
    const [ax, ay, az] = this.at;
    this.x = b.x + b.r00 * ax + b.r01 * ay + b.r02 * az;
    this.y = b.y + b.r10 * ax + b.r11 * ay + b.r12 * az;
    this.z = b.z + b.r20 * ax + b.r21 * ay + b.r22 * az;
    const s = this.shape;
    const box = this.box;
    if (s.kind === 'ball') {
      box[0] = this.x - s.radius;
      box[1] = this.y - s.radius;
      box[2] = this.z - s.radius;
      box[3] = this.x + s.radius;
      box[4] = this.y + s.radius;
      box[5] = this.z + s.radius;
      return;
    }
    // Columns of the shape's rotation in the world.
    const [qx, qy, qz, qw] = this.turn;
    const l00 = 1 - 2 * (qy * qy + qz * qz), l10 = 2 * (qx * qy + qz * qw), l20 = 2 * (qx * qz - qy * qw);
    const l01 = 2 * (qx * qy - qz * qw), l11 = 1 - 2 * (qx * qx + qz * qz), l21 = 2 * (qy * qz + qx * qw);
    let xx = b.r00 * l00 + b.r01 * l10 + b.r02 * l20, xy = b.r10 * l00 + b.r11 * l10 + b.r12 * l20, xz = b.r20 * l00 + b.r21 * l10 + b.r22 * l20;
    const yx = b.r00 * l01 + b.r01 * l11 + b.r02 * l21, yy = b.r10 * l01 + b.r11 * l11 + b.r12 * l21, yz = b.r20 * l01 + b.r21 * l11 + b.r22 * l21;
    this.ax = yx;
    this.ay = yy;
    this.az = yz;
    if (s.kind === 'capsule') {
      const v = this.wv;
      v[0] = this.x - yx * s.half;
      v[1] = this.y - yy * s.half;
      v[2] = this.z - yz * s.half;
      v[3] = this.x + yx * s.half;
      v[4] = this.y + yy * s.half;
      v[5] = this.z + yz * s.half;
      for (let k = 0; k < 3; k++) {
        box[k] = Math.min(v[k]!, v[k + 3]!) - s.radius;
        box[k + 3] = Math.max(v[k]!, v[k + 3]!) + s.radius;
      }
      return;
    }
    if (s.kind === 'mesh') {
      const t = s.tree.bounds;
      const zx = xy * yz - xz * yy, zy = xz * yx - xx * yz, zz = xx * yy - xy * yx;
      const rows = [[xx, yx, zx], [xy, yy, zy], [xz, yz, zz]] as const;
      const mid = [this.x, this.y, this.z];
      rows.forEach((r, k) => {
        const c = mid[k]! + r[0] * (t[0]! + t[3]!) / 2 + r[1] * (t[1]! + t[4]!) / 2 + r[2] * (t[2]! + t[5]!) / 2;
        const h = Math.abs(r[0]) * (t[3]! - t[0]!) / 2 + Math.abs(r[1]) * (t[4]! - t[1]!) / 2 + Math.abs(r[2]) * (t[5]! - t[2]!) / 2;
        box[k] = c - h;
        box[k + 3] = c + h;
      });
      return;
    }
    if (s.round) {
      // A cylinder looks the same however far it has rolled, so its corners need not roll with it. Keeping one of
      // them where it is held up, or else pointing down, makes it roll as smoothly as a true circle.
      let [dx, dy, dz] = [this.lx, this.ly, this.lz];
      if (dx === 0 && dy === 0 && dz === 0) [dx, dy, dz] = down;
      this.lx = this.ly = this.lz = 0;
      const d = dx * yx + dy * yy + dz * yz;
      dx -= yx * d;
      dy -= yy * d;
      dz -= yz * d;
      const f = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (f > 0.05 * Math.sqrt(dx * dx + dy * dy + dz * dz + d * d)) [xx, xy, xz] = [dx / f, dy / f, dz / f];
    }
    const zx = xy * yz - xz * yy, zy = xz * yx - xx * yz, zz = xx * yy - xy * yx;
    const { verts, normals, offsets } = s.hull;
    const { wv, wn, wd } = this;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      const [p, q, r] = [verts[i]!, verts[i + 1]!, verts[i + 2]!];
      const X = this.x + xx * p + yx * q + zx * r;
      const Y = this.y + xy * p + yy * q + zy * r;
      const Z = this.z + xz * p + yz * q + zz * r;
      wv[i] = X;
      wv[i + 1] = Y;
      wv[i + 2] = Z;
      if (X < x0) x0 = X;
      if (Y < y0) y0 = Y;
      if (Z < z0) z0 = Z;
      if (X > x1) x1 = X;
      if (Y > y1) y1 = Y;
      if (Z > z1) z1 = Z;
    }
    for (let i = 0, f = 0; f < offsets.length; i += 3, f++) {
      const [p, q, r] = [normals[i]!, normals[i + 1]!, normals[i + 2]!];
      const X = xx * p + yx * q + zx * r;
      const Y = xy * p + yy * q + zy * r;
      const Z = xz * p + yz * q + zz * r;
      wn[i] = X;
      wn[i + 1] = Y;
      wn[i + 2] = Z;
      wd[f] = offsets[f]! + X * this.x + Y * this.y + Z * this.z;
    }
    box[0] = x0;
    box[1] = y0;
    box[2] = z0;
    box[3] = x1;
    box[4] = y1;
    box[5] = z1;
  }
}

/** A solid thing that moves as one piece. Create it with `world.add`. */
export class Body {
  readonly colliders: Collider[] = [];
  readonly substance: Substance;
  readonly mass: number;
  readonly fixed: boolean;
  group: number;
  drag: number;
  spinDrag: number;
  /** Where the body's own origin lies, from its centre of mass. */
  private readonly origin: Vec3;
  /** Distance from the centre to the furthest corner. */
  readonly reach: number = 0;

  /** The world's shared numbers, and where this body's begin. See state.ts. */
  s: Float64Array;
  o: number;

  // Centre of mass and rotation.
  x = 0; y = 0; z = 0;
  qx = 0; qy = 0; qz = 0; qw = 1;
  /** Rotation as a matrix. */
  r00 = 1; r01 = 0; r02 = 0; r10 = 0; r11 = 1; r12 = 0; r20 = 0; r21 = 0; r22 = 1;
  /** One over the mass, and the inverse inertia in world space; all zero for what cannot move. */
  get im(): number { return this.s[this.o + 6]!; }
  set im(v: number) { this.s[this.o + 6] = v; }
  get i00(): number { return this.s[this.o + 7]!; }
  set i00(v: number) { this.s[this.o + 7] = v; }
  get i01(): number { return this.s[this.o + 8]!; }
  set i01(v: number) { this.s[this.o + 8] = v; }
  get i02(): number { return this.s[this.o + 9]!; }
  set i02(v: number) { this.s[this.o + 9] = v; }
  get i11(): number { return this.s[this.o + 10]!; }
  set i11(v: number) { this.s[this.o + 10] = v; }
  get i12(): number { return this.s[this.o + 11]!; }
  set i12(v: number) { this.s[this.o + 11] = v; }
  get i22(): number { return this.s[this.o + 12]!; }
  set i22(v: number) { this.s[this.o + 12] = v; }
  // Velocity and spin.
  get vx(): number { return this.s[this.o]!; }
  set vx(v: number) { this.s[this.o] = v; }
  get vy(): number { return this.s[this.o + 1]!; }
  set vy(v: number) { this.s[this.o + 1] = v; }
  get vz(): number { return this.s[this.o + 2]!; }
  set vz(v: number) { this.s[this.o + 2] = v; }
  get wx(): number { return this.s[this.o + 3]!; }
  set wx(v: number) { this.s[this.o + 3] = v; }
  get wy(): number { return this.s[this.o + 4]!; }
  set wy(v: number) { this.s[this.o + 4] = v; }
  get wz(): number { return this.s[this.o + 5]!; }
  set wz(v: number) { this.s[this.o + 5] = v; }
  /** Inertia and its inverse in the body's own space: xx, yy, zz, xy, xz, yz. */
  private readonly inertia: number[];
  private readonly inverse: number[];
  /** Resists turning equally about every axis, like a ball or a cube. */
  private readonly even: boolean;

  // Pose before the last step, for drawing in between.
  private px = 0; private py = 0; private pz = 0;
  private ox = 0; private oy = 0; private oz = 0; private ow = 1;

  asleep = false;
  /** Everything it has moved and turned since it was made, in metres. Tells whether an old answer still holds. */
  travel = 0;
  /** Seconds since it last moved to speak of. */
  still = 0;
  island = 0;
  index = -1;
  node: Node | null;
  /** Yours to use: anything that says what this body stands for. */
  tag: unknown = null;
  private drawn = false;

  constructor(readonly world: World, p: BodyParams) {
    [this.s, this.o] = world.slot();
    this.substance = typeof p.substance === 'object' ? p.substance : SUBSTANCES[p.substance ?? 'wood'];
    this.fixed = p.fixed ?? false;
    this.group = p.group ?? 0;
    this.drag = p.drag ?? 0.02;
    this.spinDrag = p.spinDrag ?? 0.06;
    this.node = p.node ?? null;
    const parts: Part[] = Array.isArray(p.shape) ? p.shape : [{ shape: p.shape }];
    if (!this.fixed && parts.some((s) => s.shape.kind === 'mesh')) throw new Error('A surface cannot move. Use hulls for things that do, or set fixed: true');
    if (parts.some((s) => s.shape.kind === 'mesh' && (s.position || s.rotation))) throw new Error('Move the geometry itself with transform() before making a surface of it');

    let volume = 0;
    const c: Vec3 = [0, 0, 0];
    const m = [0, 0, 0, 0, 0, 0];
    for (const s of parts) {
      const k = bulk(s.shape);
      const q = s.rotation ?? [0, 0, 0, 1];
      const t = s.position ?? [0, 0, 0];
      const R = rows(q);
      const mid = [0, 1, 2].map((i) => t[i]! + R[i]![0]! * k.center[0] + R[i]![1]! * k.center[1] + R[i]![2]! * k.center[2]);
      volume += k.volume;
      for (let i = 0; i < 3; i++) c[i]! += k.volume * mid[i]!;
      // Second moments about the shape's centre, turned, then moved to the body's origin.
      const own = second(k.second, k.center, -k.volume);
      const full = (i: number, j: number) => own[i === j ? i : i + j + 2]!;
      const turned = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].map(([i, j]) => {
        let sum = 0;
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) sum += R[i!]![a]! * full(a, b) * R[j!]![b]!;
        return sum;
      });
      second(turned, mid as Vec3, k.volume).forEach((v, i) => (m[i]! += v));
    }
    const com: Vec3 = volume > 0 && !this.fixed ? [c[0] / volume, c[1] / volume, c[2] / volume] : [0, 0, 0];
    this.origin = [-com[0], -com[1], -com[2]];
    this.mass = this.fixed ? Infinity : (p.mass ?? volume * this.substance.density);
    const scale = volume > 0 ? this.mass / volume : 0;
    const s = second(m, com, -volume).map((v) => v * scale);
    this.inertia = this.fixed ? [0, 0, 0, 0, 0, 0] : [s[1]! + s[2]!, s[0]! + s[2]!, s[0]! + s[1]!, -s[3]!, -s[4]!, -s[5]!];
    this.inverse = this.fixed ? this.inertia : invert(this.inertia);
    const [ix, iy, iz] = this.inertia as [number, number, number];
    this.even = Math.max(ix, iy, iz) - Math.min(ix, iy, iz) < 1e-6 * ix && this.inertia.slice(3).every((v) => Math.abs(v) < 1e-6 * ix);
    this.im = this.fixed ? 0 : 1 / this.mass;

    for (const s of parts) {
      const t = s.position ?? [0, 0, 0];
      const k = new Collider(this, s.shape, [t[0] - com[0], t[1] - com[1], t[2] - com[2]], s.rotation ?? [0, 0, 0, 1]);
      this.colliders.push(k);
      this.reach = Math.max(this.reach, Math.hypot(...k.at) + extent(s.shape));
    }
    const q = p.rotation ?? [0, 0, 0, 1];
    this.put(p.position ?? [0, 0, 0], q);
    if (p.velocity) [this.vx, this.vy, this.vz] = p.velocity;
    if (p.spin) [this.wx, this.wy, this.wz] = p.spin;
  }

  /** Place of the body's own origin. */
  get position(): Vec3 {
    return this.toWorld([0, 0, 0]);
  }
  get rotation(): Quat {
    return [this.qx, this.qy, this.qz, this.qw];
  }
  get velocity(): Vec3 {
    return [this.vx, this.vy, this.vz];
  }
  get spin(): Vec3 {
    return [this.wx, this.wy, this.wz];
  }
  set velocity(v: Vec3) {
    [this.vx, this.vy, this.vz] = v;
    this.wake();
  }
  set spin(v: Vec3) {
    [this.wx, this.wy, this.wz] = v;
    this.wake();
  }

  /** Puts the body somewhere at once, at rest, without drawing the way there. */
  put(position: Vec3, rotation: Quat = [0, 0, 0, 1]): void {
    const l = 1 / Math.hypot(...rotation);
    [this.qx, this.qy, this.qz, this.qw] = [rotation[0] * l, rotation[1] * l, rotation[2] * l, rotation[3] * l];
    this.turn();
    const [a, b, c] = this.origin;
    this.x = position[0] - (this.r00 * a + this.r01 * b + this.r02 * c);
    this.y = position[1] - (this.r10 * a + this.r11 * b + this.r12 * c);
    this.z = position[2] - (this.r20 * a + this.r21 * b + this.r22 * c);
    this.vx = this.vy = this.vz = this.wx = this.wy = this.wz = 0;
    this.spread();
    this.remember();
    this.drawn = false;
    if (this.index >= 0) this.world.moved(this);
    this.wake();
  }

  /** From the body's own space to the world. */
  toWorld(p: Vec3): Vec3 {
    const [a, b, c] = [p[0] + this.origin[0], p[1] + this.origin[1], p[2] + this.origin[2]];
    return [
      this.x + this.r00 * a + this.r01 * b + this.r02 * c,
      this.y + this.r10 * a + this.r11 * b + this.r12 * c,
      this.z + this.r20 * a + this.r21 * b + this.r22 * c,
    ];
  }
  /** From the world to the body's own space. */
  toLocal(p: Vec3): Vec3 {
    const [a, b, c] = [p[0] - this.x, p[1] - this.y, p[2] - this.z];
    return [
      this.r00 * a + this.r10 * b + this.r20 * c - this.origin[0],
      this.r01 * a + this.r11 * b + this.r21 * c - this.origin[1],
      this.r02 * a + this.r12 * b + this.r22 * c - this.origin[2],
    ];
  }
  /** Speed of the point of the body that is at `p` now. */
  velocityAt(p: Vec3): Vec3 {
    const [a, b, c] = [p[0] - this.x, p[1] - this.y, p[2] - this.z];
    return [this.vx + this.wy * c - this.wz * b, this.vy + this.wz * a - this.wx * c, this.vz + this.wx * b - this.wy * a];
  }

  wake(): void {
    this.still = 0;
    this.asleep = false;
  }
  /** A knock in newton seconds, at a point in the world or at the centre of mass. */
  push(j: Vec3, at?: Vec3): void {
    if (this.im === 0) return;
    this.wake();
    this.vx += j[0] * this.im;
    this.vy += j[1] * this.im;
    this.vz += j[2] * this.im;
    if (!at) return;
    const [a, b, c] = [at[0] - this.x, at[1] - this.y, at[2] - this.z];
    this.twist(b * j[2] - c * j[1], c * j[0] - a * j[2], a * j[1] - b * j[0]);
  }
  /** Changes the spin by an angular knock. */
  twist(tx: number, ty: number, tz: number): void {
    this.wx += this.i00 * tx + this.i01 * ty + this.i02 * tz;
    this.wy += this.i01 * tx + this.i11 * ty + this.i12 * tz;
    this.wz += this.i02 * tx + this.i12 * ty + this.i22 * tz;
  }
  /** Energy of its movement, in joules. */
  get energy(): number {
    if (this.fixed) return 0;
    const [a, b, c, d, e, f] = this.inertia as [number, number, number, number, number, number];
    const u = this.r00 * this.wx + this.r10 * this.wy + this.r20 * this.wz;
    const v = this.r01 * this.wx + this.r11 * this.wy + this.r21 * this.wz;
    const w = this.r02 * this.wx + this.r12 * this.wy + this.r22 * this.wz;
    return 0.5 * (this.mass * (this.vx ** 2 + this.vy ** 2 + this.vz ** 2) + a * u * u + b * v * v + c * w * w + 2 * (d * u * v + e * u * w + f * v * w));
  }

  // --- Used by the world ---------------------------------------------------------------------------

  /** Rotation matrix from the quaternion. */
  turn(): void {
    const { qx: x, qy: y, qz: z, qw: w } = this;
    this.r00 = 1 - 2 * (y * y + z * z);
    this.r01 = 2 * (x * y - z * w);
    this.r02 = 2 * (x * z + y * w);
    this.r10 = 2 * (x * y + z * w);
    this.r11 = 1 - 2 * (x * x + z * z);
    this.r12 = 2 * (y * z - x * w);
    this.r20 = 2 * (x * z - y * w);
    this.r21 = 2 * (y * z + x * w);
    this.r22 = 1 - 2 * (x * x + y * y);
  }
  /** Inverse inertia in world space for the current rotation. */
  spread(): void {
    if (this.im === 0) return;
    const [a, b, c, d, e, f] = this.inverse as [number, number, number, number, number, number];
    if (this.even) {
      this.i00 = this.i11 = this.i22 = a;
      return;
    }
    const { r00, r01, r02, r10, r11, r12, r20, r21, r22 } = this;
    const m00 = r00 * a + r01 * d + r02 * e, m01 = r00 * d + r01 * b + r02 * f, m02 = r00 * e + r01 * f + r02 * c;
    const m10 = r10 * a + r11 * d + r12 * e, m11 = r10 * d + r11 * b + r12 * f, m12 = r10 * e + r11 * f + r12 * c;
    const m20 = r20 * a + r21 * d + r22 * e, m21 = r20 * d + r21 * b + r22 * f, m22 = r20 * e + r21 * f + r22 * c;
    this.i00 = m00 * r00 + m01 * r01 + m02 * r02;
    this.i01 = m00 * r10 + m01 * r11 + m02 * r12;
    this.i02 = m00 * r20 + m01 * r21 + m02 * r22;
    this.i11 = m10 * r10 + m11 * r11 + m12 * r12;
    this.i12 = m10 * r20 + m11 * r21 + m12 * r22;
    this.i22 = m20 * r20 + m21 * r21 + m22 * r22;
  }
  /** Starts counting from here how far it moves and turns. */
  begin(): void {
    this.s.fill(0, this.o + MOVED, this.o + MOVED + 6);
  }
  /** Adds up how far the last step took it. */
  travelled(): void {
    const { s, o } = this;
    const a = s[o + MOVED]!, b = s[o + MOVED + 1]!, c = s[o + MOVED + 2]!, d = s[o + MOVED + 3]!, e = s[o + MOVED + 4]!, f = s[o + MOVED + 5]!;
    this.travel += Math.sqrt(a * a + b * b + c * c) + Math.sqrt(d * d + e * e + f * f) * this.reach;
  }
  /** A small shift within a step. */
  nudge(x: number, y: number, z: number): void {
    if (this.im === 0) return;
    this.x += x;
    this.y += y;
    this.z += z;
    const m = this.o + MOVED;
    this.s[m]! += x;
    this.s[m + 1]! += y;
    this.s[m + 2]! += z;
  }
  remember(): void {
    this.px = this.x;
    this.py = this.y;
    this.pz = this.z;
    this.ox = this.qx;
    this.oy = this.qy;
    this.oz = this.qz;
    this.ow = this.qw;
  }

  /** Gravity, air and the wobble of an uneven spin, over one short step. */
  accelerate(h: number, g: Vec3): void {
    const { s: S, o } = this;
    const keep = 1 / (1 + h * this.drag);
    S[o] = (S[o]! + g[0] * h) * keep;
    S[o + 1] = (S[o + 1]! + g[1] * h) * keep;
    S[o + 2] = (S[o + 2]! + g[2] * h) * keep;
    const a = S[o + 3]!, b = S[o + 4]!, c = S[o + 5]!;
    if (!this.even && a * a + b * b + c * c > 1e-4) this.gyrate(h);
    const turn = 1 / (1 + h * this.spinDrag);
    S[o + 3]! *= turn;
    S[o + 4]! *= turn;
    S[o + 5]! *= turn;
  }

  /** A spinning thing that is longer one way than another tumbles by itself. Solved implicitly, which stays stable. */
  private gyrate(h: number): void {
    const [a, b, c, d, e, f] = this.inertia as [number, number, number, number, number, number];
    const { r00, r01, r02, r10, r11, r12, r20, r21, r22 } = this;
    const X = r00 * this.wx + r10 * this.wy + r20 * this.wz;
    const Y = r01 * this.wx + r11 * this.wy + r21 * this.wz;
    const Z = r02 * this.wx + r12 * this.wy + r22 * this.wz;
    let [x, y, z] = [X, Y, Z];
    // Two Newton steps on  I (w - w0) + h w x (I w) = 0  with w taken midway, which keeps the energy.
    for (let k = 0; k < 2; k++) {
      const [mx, my, mz] = [(x + X) / 2, (y + Y) / 2, (z + Z) / 2];
      const lx = a * mx + d * my + e * mz, ly = d * mx + b * my + f * mz, lz = e * mx + f * my + c * mz;
      const [dx, dy, dz] = [x - X, y - Y, z - Z];
      const fx = a * dx + d * dy + e * dz + h * (my * lz - mz * ly);
      const fy = d * dx + b * dy + f * dz + h * (mz * lx - mx * lz);
      const fz = e * dx + f * dy + c * dz + h * (mx * ly - my * lx);
      // Derivative: I + h/2 (skew(w) I - skew(I w)).
      const s = h / 2;
      const j00 = a + s * (my * e - mz * d), j01 = d + s * (my * f - mz * b + lz), j02 = e + s * (my * c - mz * f - ly);
      const j10 = d + s * (mz * a - mx * e - lz), j11 = b + s * (mz * d - mx * f), j12 = f + s * (mz * e - mx * c + lx);
      const j20 = e + s * (mx * d - my * a + ly), j21 = f + s * (mx * b - my * d - lx), j22 = c + s * (mx * f - my * e);
      const c0 = j11 * j22 - j12 * j21, c1 = j12 * j20 - j10 * j22, c2 = j10 * j21 - j11 * j20;
      const det = 1 / (j00 * c0 + j01 * c1 + j02 * c2);
      x -= det * (c0 * fx + (j02 * j21 - j01 * j22) * fy + (j01 * j12 - j02 * j11) * fz);
      y -= det * (c1 * fx + (j00 * j22 - j02 * j20) * fy + (j02 * j10 - j00 * j12) * fz);
      z -= det * (c2 * fx + (j01 * j20 - j00 * j21) * fy + (j00 * j11 - j01 * j10) * fz);
    }
    this.wx = r00 * x + r01 * y + r02 * z;
    this.wy = r10 * x + r11 * y + r12 * z;
    this.wz = r20 * x + r21 * y + r22 * z;
  }

  /** Moves along for one short step. */
  /** Fastest that turning alone can carry any part of it towards something. A ball can spin all it likes. */
  get swing(): number {
    let w = this.wx * this.wx + this.wy * this.wy + this.wz * this.wz;
    const c = this.colliders[0];
    if (this.colliders.length === 1 && c && c.at[0] === 0 && c.at[1] === 0 && c.at[2] === 0) {
      if (c.shape.kind === 'ball') return 0;
      if (c.shape.kind === 'capsule' || (c.shape.kind === 'hull' && c.shape.round)) w -= (this.wx * c.ax + this.wy * c.ay + this.wz * c.az) ** 2;
    }
    return w > 0 ? Math.sqrt(w) * this.reach : 0;
  }

  advance(h: number): void {
    const { s: S, o } = this;
    const vx = S[o]!, vy = S[o + 1]!, vz = S[o + 2]!, wx = S[o + 3]!, wy = S[o + 4]!, wz = S[o + 5]!;
    this.x += vx * h;
    this.y += vy * h;
    this.z += vz * h;
    S[o + MOVED]! += vx * h;
    S[o + MOVED + 1]! += vy * h;
    S[o + MOVED + 2]! += vz * h;
    S[o + MOVED + 3]! += wx * h;
    S[o + MOVED + 4]! += wy * h;
    S[o + MOVED + 5]! += wz * h;
    let s = h / 2;
    const w2 = wx * wx + wy * wy + wz * wz;
    // Never more than a quarter turn at once.
    if (w2 * s * s > 0.6) s = 0.775 / Math.sqrt(w2);
    const a = wx * s, b = wy * s, c = wz * s;
    const { qx: x, qy: y, qz: z, qw: w } = this;
    // Exact to third order, so a fast top keeps its rate.
    const t = 1 + (a * a + b * b + c * c) / 3;
    const [u, v, n] = [a * t, b * t, c * t];
    const nx = x + u * w + v * z - n * y;
    const ny = y + v * w + n * x - u * z;
    const nz = z + n * w + u * y - v * x;
    const nw = w - u * x - v * y - n * z;
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    this.qx = nx * l;
    this.qy = ny * l;
    this.qz = nz * l;
    this.qw = nw * l;
    this.turn();
  }

  /** Hands the pose to the drawn object, `t` of the way from the previous step to the latest one. */
  show(t: number): void {
    const n = this.node;
    if (!n || (this.drawn && (this.asleep || this.fixed))) return;
    this.drawn = this.asleep || this.fixed;
    if (this.drawn) t = 1;
    const u = 1 - t;
    const flip = this.ox * this.qx + this.oy * this.qy + this.oz * this.qz + this.ow * this.qw < 0 ? -1 : 1;
    let x = this.ox * u + this.qx * t * flip;
    let y = this.oy * u + this.qy * t * flip;
    let z = this.oz * u + this.qz * t * flip;
    let w = this.ow * u + this.qw * t * flip;
    const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
    x *= l;
    y *= l;
    z *= l;
    w *= l;
    const m = new Float32Array(16);
    m[0] = 1 - 2 * (y * y + z * z);
    m[1] = 2 * (x * y + z * w);
    m[2] = 2 * (x * z - y * w);
    m[4] = 2 * (x * y - z * w);
    m[5] = 1 - 2 * (x * x + z * z);
    m[6] = 2 * (y * z + x * w);
    m[8] = 2 * (x * z + y * w);
    m[9] = 2 * (y * z - x * w);
    m[10] = 1 - 2 * (x * x + y * y);
    const [a, b, c] = this.origin;
    m[12] = this.px * u + this.x * t + m[0]! * a + m[4]! * b + m[8]! * c;
    m[13] = this.py * u + this.y * t + m[1]! * a + m[5]! * b + m[9]! * c;
    m[14] = this.pz * u + this.z * t + m[2]! * a + m[6]! * b + m[10]! * c;
    m[15] = 1;
    n.matrix = m;
  }
}

const rows = ([x, y, z, w]: Quat): [Vec3, Vec3, Vec3] => [
  [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
];
/** Second moments moved by `p` for this much volume. */
const second = (m: number[], p: Vec3, v: number): number[] =>
  [m[0]! + v * p[0] * p[0], m[1]! + v * p[1] * p[1], m[2]! + v * p[2] * p[2], m[3]! + v * p[0] * p[1], m[4]! + v * p[0] * p[2], m[5]! + v * p[1] * p[2]];
function invert(m: number[]): number[] {
  const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
  const x = b * c - f * f, y = e * f - d * c, z = d * f - b * e;
  const k = 1 / (a * x + d * y + e * z);
  return [x * k, (a * c - e * e) * k, (a * b - d * d) * k, y * k, z * k, (d * e - a * f) * k];
}
function extent(s: Shape): number {
  if (s.kind === 'ball') return s.radius;
  if (s.kind === 'capsule') return s.half + s.radius;
  const v = s.kind === 'mesh' ? s.positions : s.hull.verts;
  let r = 0;
  for (let i = 0; i < v.length; i += 3) r = Math.max(r, Math.hypot(v[i]!, v[i + 1]!, v[i + 2]!));
  return r;
}
