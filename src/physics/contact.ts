import type { Body, Collider } from './body';
import type { Hint, Touch } from './collide';
import { IM, INERTIA, MOVED } from './state';

/** How firmly an error is corrected: like a spring and damper so stiff that nobody sees it give. */
export interface Soft {
  rate: number;
  mass: number;
  impulse: number;
}
/** hertz: how fast it pulls back; damping: 1 stops without swinging, more is slower; h: length of a short step. */
export function soft(hertz: number, damping: number, h: number, out: Soft = { rate: 0, mass: 1, impulse: 0 }): Soft {
  const w = 2 * Math.PI * hertz;
  const a = 2 * damping + h * w;
  const b = h * w * a;
  const c = 1 / (1 + b);
  out.rate = w / a;
  out.mass = b * c;
  out.impulse = c;
  return out;
}

class Point {
  id = -1;
  // From both centres to the point when the step began.
  ax = 0; ay = 0; az = 0;
  bx = 0; by = 0; bz = 0;
  gap = 0;
  /** Push gathered so far, in newton seconds per short step. */
  pn = 0;
}

/** Two shapes that touch or nearly do, with up to four points that push them apart. */
export class Contact {
  readonly hint: Hint = { kind: 0, i: 0, j: 0 };
  readonly points = [new Point(), new Point(), new Point(), new Point()];
  count = 0;
  nx = 0; ny = 1; nz = 0;
  readonly friction: number;
  readonly bounce: number;
  readonly rolling: number;
  /** Grip gathered so far: along the surface, about the normal, and against rolling. In world space, so that it survives
   *  the points changing. */
  fx = 0; fy = 0; fz = 0;
  twist = 0;
  rx = 0; ry = 0; rz = 0;
  /** Fastest approach when it was last looked at. */
  approach = 0;
  /** The hardest knock of this step: how fast they came together, and how hard they hit. */
  knock = 0;
  impulse = 0;
  stamp = 0;
  /** Its row in the solver's table. */
  slot = -1;
  /** How far both had come when the shapes were last tested against each other. */
  travel = -1;
  readonly a: Body;
  readonly b: Body;

  constructor(readonly ca: Collider, readonly cb: Collider, readonly key: number) {
    this.a = ca.body;
    this.b = cb.body;
    const [s, u] = [this.a.substance, this.b.substance];
    this.friction = Math.sqrt(s.friction * u.friction);
    // Energy goes where the material gives: into the softer of the two, in proportion.
    const [f, g] = [1 / s.stiffness, 1 / u.stiffness];
    this.bounce = Math.sqrt((s.bounce ** 2 * f + u.bounce ** 2 * g) / (f + g));
    const roll = (c: Collider) => (c.shape.kind === 'ball' || c.shape.kind === 'capsule' ? c.shape.radius : c.shape.kind === 'hull' && c.shape.round ? c.shape.round.radius : 0);
    this.rolling = ((s.rolling + u.rolling) / 2) * Math.max(roll(ca), roll(cb));
  }

  get touching(): boolean {
    for (let i = 0; i < this.count; i++) if (this.points[i]!.pn > 0) return true;
    return false;
  }

  /** Takes over what the shape test found, keeping the push of points that were there before. */
  take(t: Touch): void {
    const P = this.points;
    this.nx = t.nx;
    this.ny = t.ny;
    this.nz = t.nz;
    const n = Math.min(4, t.count);
    for (let i = 0; i < n; i++) {
      let from = -1;
      for (let j = i; j < 4; j++) if (P[j]!.id === t.id[i]) { from = j; break; }
      const known = from >= 0;
      // A new point takes a slot that no later one is looking for. There is always one left.
      if (!known) for (let j = i; j < 4; j++) if (!wanted(t, i + 1, n, P[j]!.id)) { from = j; break; }
      const p = P[from]!;
      P[from] = P[i]!;
      P[i] = p;
      if (!known) {
        p.id = t.id[i]!;
        p.pn = 0;
      }
      const { a, b } = this;
      const x = t.px[i]!, y = t.py[i]!, z = t.pz[i]!;
      p.gap = t.gap[i]!;
      p.ax = x - a.x;
      p.ay = y - a.y;
      p.az = z - a.z;
      p.bx = x - b.x;
      p.by = y - b.y;
      p.bz = z - b.z;
    }
    this.count = n;
    for (let i = n; i < 4; i++) {
      P[i]!.id = -1;
      P[i]!.pn = 0;
    }
    if (!n) this.fx = this.fy = this.fz = this.twist = this.rx = this.ry = this.rz = 0;
  }

  /** Works out the fastest approach. */
  sense(): void {
    this.approach = 0;
    for (let i = 0; i < this.count; i++) this.approach = Math.max(this.approach, -this.speed(this.points[i]!));
  }
  /** Carries the gaps along with how the bodies moved in the last step, instead of testing the shapes again. */
  coast(way = 1): void {
    for (let i = 0; i < this.count; i++) {
      const p = this.points[i]!;
      p.gap += (this.gapNow(p) - p.gap) * way;
    }
  }

  /** Speed at which a point opens, along the normal. */
  private speed(p: Point): number {
    const s = this.a.s;
    const a = this.a.o, b = this.b.o;
    return (s[b]! + s[b + 4]! * p.bz - s[b + 5]! * p.by - s[a]! - s[a + 4]! * p.az + s[a + 5]! * p.ay) * this.nx
      + (s[b + 1]! + s[b + 5]! * p.bx - s[b + 3]! * p.bz - s[a + 1]! - s[a + 5]! * p.ax + s[a + 3]! * p.az) * this.ny
      + (s[b + 2]! + s[b + 3]! * p.by - s[b + 4]! * p.bx - s[a + 2]! - s[a + 3]! * p.ay + s[a + 4]! * p.ax) * this.nz;
  }
  /** Gap at a point now, some way into the step. */
  private gapNow(p: Point): number {
    const s = this.a.s;
    const a = this.a.o + MOVED, b = this.b.o + MOVED;
    return p.gap
      + (s[b]! + s[b + 4]! * p.bz - s[b + 5]! * p.by - s[a]! - s[a + 4]! * p.az + s[a + 5]! * p.ay) * this.nx
      + (s[b + 1]! + s[b + 5]! * p.bx - s[b + 3]! * p.bz - s[a + 1]! - s[a + 5]! * p.ax + s[a + 3]! * p.az) * this.ny
      + (s[b + 2]! + s[b + 3]! * p.by - s[b + 4]! * p.bx - s[a + 2]! - s[a + 3]! * p.ay + s[a + 4]! * p.ax) * this.nz;
  }

  /** Tells round shapes where they are being held up, so that they can keep a corner of theirs right there. */
  lean(): void {
    let load = 0;
    for (let i = 0; i < this.count; i++) load += this.points[i]!.pn;
    this.ca.lean(this.nx * load, this.ny * load, this.nz * load);
    this.cb.lean(-this.nx * load, -this.ny * load, -this.nz * load);
  }

  /**
   * A hard knock within the next `h` seconds: the two bounce off each other now, as they would at the moment they
   * meet. Returns whether anything happened, because one knock can set off the next.
   */
  strike(h: number, threshold: number): boolean {
    let weight = 0;
    let x = 0, y = 0, z = 0;
    let soonest = h;
    for (let i = 0; i < this.count; i++) {
      const p = this.points[i]!;
      const v = this.speed(p);
      if (v > -threshold) continue;
      const gap = this.gapNow(p);
      if (gap + v * h > 0) continue;
      weight -= v;
      x -= v * p.ax;
      y -= v * p.ay;
      z -= v * p.az;
      soonest = Math.min(soonest, gap > 0 ? -gap / v : 0);
    }
    if (weight === 0) return false;
    // One knock through the middle of the points that meet, so that a flat landing stays flat.
    const { a, b, nx, ny, nz } = this;
    const q = scratch;
    q.ax = x / weight;
    q.ay = y / weight;
    q.az = z / weight;
    q.bx = q.ax + a.x - b.x;
    q.by = q.ay + a.y - b.y;
    q.bz = q.az + a.z - b.z;
    const v = this.speed(q);
    if (v > -threshold * 0.5) return false;
    const [avx, avy, avz, bvx, bvy, bvz] = [a.vx, a.vy, a.vz, b.vx, b.vy, b.vz];
    const j = -(1 + this.bounce) * v * mass(a, b, q, nx, ny, nz);
    if (-v > this.knock) this.knock = -v;
    this.impulse += j;
    this.kick(q, nx * j, ny * j, nz * j);
    // Grip acts during the knock too. That is what makes a spinning ball kick sideways. Taking the slip that is left
    // after the push means that neither can ever add energy.
    const w = this.speed(q);
    const ux = b.vx + b.wy * q.bz - b.wz * q.by - a.vx - a.wy * q.az + a.wz * q.ay - nx * w;
    const uy = b.vy + b.wz * q.bx - b.wx * q.bz - a.vy - a.wz * q.ax + a.wx * q.az - ny * w;
    const uz = b.vz + b.wx * q.by - b.wy * q.bx - a.vz - a.wx * q.ay + a.wy * q.ax - nz * w;
    const slip = Math.sqrt(ux * ux + uy * uy + uz * uz);
    if (slip > 1e-6) {
      const g = -Math.min(this.friction * j, slip * mass(a, b, q, ux / slip, uy / slip, uz / slip)) / slip;
      this.kick(q, ux * g, uy * g, uz * g);
    }
    // They kept their old speed until they met.
    a.nudge((a.vx - avx) * -soonest, (a.vy - avy) * -soonest, (a.vz - avz) * -soonest);
    b.nudge((b.vx - bvx) * -soonest, (b.vy - bvy) * -soonest, (b.vz - bvz) * -soonest);
    return true;
  }
  private kick(p: Point, x: number, y: number, z: number): void {
    knock(this.a, -x, -y, -z, p.ax, p.ay, p.az);
    knock(this.b, x, y, z, p.bx, p.by, p.bz);
  }
}

const wanted = (t: Touch, from: number, to: number, id: number): boolean => {
  for (let k = from; k < to; k++) if (t.id[k] === id) return true;
  return false;
};
const scratch = new Point();

export function knock(b: Body, x: number, y: number, z: number, rx: number, ry: number, rz: number): void {
  const im = b.im;
  if (im === 0) return;
  b.vx += x * im;
  b.vy += y * im;
  b.vz += z * im;
  b.twist(ry * z - rz * y, rz * x - rx * z, rx * y - ry * x);
}

/** How much a push along a direction at an arm speeds a body up there. */
export function yielding(b: Body, rx: number, ry: number, rz: number, x: number, y: number, z: number): number {
  if (b.im === 0) return 0;
  const cx = ry * z - rz * y, cy = rz * x - rx * z, cz = rx * y - ry * x;
  return b.im + cx * (b.i00 * cx + b.i01 * cy + b.i02 * cz) + cy * (b.i01 * cx + b.i11 * cy + b.i12 * cz) + cz * (b.i02 * cx + b.i12 * cy + b.i22 * cz);
}
function mass(a: Body, b: Body, p: Point, x: number, y: number, z: number): number {
  const k = yielding(a, p.ax, p.ay, p.az, x, y, z) + yielding(b, p.bx, p.by, p.bz, x, y, z);
  return k > 0 ? 1 / k : 0;
}

// --- The solver's own table ----------------------------------------------------------------------------
//
// One row of numbers per contact. Everything along one direction needs the same few: the direction, both lever arms
// crossed with it (6), those times the inverse inertia (6), and one over how easily the pair gives way.

const T1 = 3, T2 = 6, ROW1 = 9, ROW2 = 22, SPIN = 35, P1 = 42, P2 = 43, PT = 44, MU = 45, ROLL = 46, ROLLM = 47, R = 48, RATE = 51, SHARE = 52, GIVE = 53;
const POINTS = 54, POINT = 16, MN = 12, GAP = 13, PN = 14, ARM = 15;
const STRIDE = POINTS + POINT * 4;

export class Rows {
  private r = new Float64Array(STRIDE * 64);
  private who = new Int32Array(3 * 64);
  private n = 0;

  size(n: number): void {
    this.n = n;
    if (n * STRIDE <= this.r.length) return;
    const room = Math.ceil(n * 1.5);
    const r = new Float64Array(room * STRIDE);
    r.set(this.r);
    this.r = r;
    const who = new Int32Array(room * 3);
    who.set(this.who);
    this.who = who;
  }

  /** Arms, masses and last step's pushes of one contact. */
  write(i: number, c: Contact, s: Float64Array, free: Soft, firm: Soft): void {
    const { r } = this;
    const o = i * STRIDE;
    const a = c.a.o, b = c.b.o;
    this.who[i * 3] = a;
    this.who[i * 3 + 1] = b;
    this.who[i * 3 + 2] = c.count;
    const { nx, ny, nz, points, count } = c;
    r[o] = nx;
    r[o + 1] = ny;
    r[o + 2] = nz;
    // Any two directions along the surface will do.
    let tx: number, ty: number, tz: number;
    if (Math.abs(nx) < 0.6) {
      const l = 1 / Math.sqrt(ny * ny + nz * nz);
      tx = 0;
      ty = nz * l;
      tz = -ny * l;
    } else {
      const l = 1 / Math.sqrt(nx * nx + nz * nz);
      tx = -nz * l;
      ty = 0;
      tz = nx * l;
    }
    const ux = ny * tz - nz * ty, uy = nz * tx - nx * tz, uz = nx * ty - ny * tx;
    r[o + T1] = tx;
    r[o + T1 + 1] = ty;
    r[o + T1 + 2] = tz;
    r[o + T2] = ux;
    r[o + T2 + 1] = uy;
    r[o + T2 + 2] = uz;

    // Grip acts in the middle of where the load is.
    let sum = 0;
    let ax = 0, ay = 0, az = 0;
    let least = Infinity;
    for (let k = 0; k < count; k++) {
      const p = points[k]!;
      sum += p.pn;
      ax += p.ax * p.pn;
      ay += p.ay * p.pn;
      az += p.az * p.pn;
      if (p.gap < least) least = p.gap;
    }
    if (sum > 0) {
      ax /= sum;
      ay /= sum;
      az /= sum;
    } else {
      let m = 0;
      ax = ay = az = 0;
      for (let k = 0; k < count; k++) {
        const p = points[k]!;
        if (p.gap > least + Math.abs(least) * 0.5 + 1e-5) continue;
        ax += p.ax;
        ay += p.ay;
        az += p.az;
        m++;
      }
      if (m) {
        ax /= m;
        ay /= m;
        az /= m;
      }
    }
    const p0 = points[0]!;
    const bx = ax + p0.bx - p0.ax, by = ay + p0.by - p0.ay, bz = az + p0.bz - p0.az;
    r[o + ROW1 + 12] = this.row(o + ROW1, s, a, b, ax, ay, az, bx, by, bz, tx, ty, tz);
    r[o + ROW2 + 12] = this.row(o + ROW2, s, a, b, ax, ay, az, bx, by, bz, ux, uy, uz);
    r[o + P1] = c.fx * tx + c.fy * ty + c.fz * tz;
    r[o + P2] = c.fx * ux + c.fy * uy + c.fz * uz;
    r[o + PT] = c.twist;
    r[o + MU] = c.friction;
    const t = o + SPIN;
    const ia = a + INERTIA, ib = b + INERTIA;
    r[t] = s[ia]! * nx + s[ia + 1]! * ny + s[ia + 2]! * nz;
    r[t + 1] = s[ia + 1]! * nx + s[ia + 3]! * ny + s[ia + 4]! * nz;
    r[t + 2] = s[ia + 2]! * nx + s[ia + 4]! * ny + s[ia + 5]! * nz;
    r[t + 3] = s[ib]! * nx + s[ib + 1]! * ny + s[ib + 2]! * nz;
    r[t + 4] = s[ib + 1]! * nx + s[ib + 3]! * ny + s[ib + 4]! * nz;
    r[t + 5] = s[ib + 2]! * nx + s[ib + 4]! * ny + s[ib + 5]! * nz;
    const kt = nx * (r[t]! + r[t + 3]!) + ny * (r[t + 1]! + r[t + 4]!) + nz * (r[t + 2]! + r[t + 5]!);
    r[t + 6] = kt > 0 ? 1 / kt : 0;

    const turn = s[ia]! + s[ia + 3]! + s[ia + 5]! + s[ib]! + s[ib + 3]! + s[ib + 5]!;
    r[o + ROLL] = c.rolling;
    r[o + ROLLM] = c.rolling > 0 && turn > 0 ? 3 / turn : 0;
    r[o + R] = c.rx;
    r[o + R + 1] = c.ry;
    r[o + R + 2] = c.rz;
    const f = s[a + IM] === 0 || s[b + IM] === 0 ? firm : free;
    r[o + RATE] = f.rate;
    r[o + SHARE] = f.mass;
    r[o + GIVE] = f.impulse;

    for (let k = 0; k < count; k++) {
      const p = points[k]!;
      const q = o + POINTS + k * POINT;
      r[q + MN] = this.row(q, s, a, b, p.ax, p.ay, p.az, p.bx, p.by, p.bz, nx, ny, nz);
      r[q + GAP] = p.gap;
      r[q + PN] = p.pn;
      const dx = p.ax - ax, dy = p.ay - ay, dz = p.az - az;
      r[q + ARM] = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
  }

  private row(q: number, s: Float64Array, a: number, b: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, x: number, y: number, z: number): number {
    const { r } = this;
    const cx = ay * z - az * y, cy = az * x - ax * z, cz = ax * y - ay * x;
    const dx = by * z - bz * y, dy = bz * x - bx * z, dz = bx * y - by * x;
    const i = a + INERTIA, j = b + INERTIA;
    const ex = s[i]! * cx + s[i + 1]! * cy + s[i + 2]! * cz;
    const ey = s[i + 1]! * cx + s[i + 3]! * cy + s[i + 4]! * cz;
    const ez = s[i + 2]! * cx + s[i + 4]! * cy + s[i + 5]! * cz;
    const fx = s[j]! * dx + s[j + 1]! * dy + s[j + 2]! * dz;
    const fy = s[j + 1]! * dx + s[j + 3]! * dy + s[j + 4]! * dz;
    const fz = s[j + 2]! * dx + s[j + 4]! * dy + s[j + 5]! * dz;
    r[q] = cx; r[q + 1] = cy; r[q + 2] = cz;
    r[q + 3] = dx; r[q + 4] = dy; r[q + 5] = dz;
    r[q + 6] = ex; r[q + 7] = ey; r[q + 8] = ez;
    r[q + 9] = fx; r[q + 10] = fy; r[q + 11] = fz;
    const k = s[a + IM]! + s[b + IM]! + cx * ex + cy * ey + cz * ez + dx * fx + dy * fy + dz * fz;
    return k > 0 ? 1 / k : 0;
  }

  /** Hands the pushes back to the contact, to start from next time. */
  read(i: number, c: Contact): void {
    const { r } = this;
    const o = i * STRIDE;
    for (let k = 0; k < c.count; k++) c.points[k]!.pn = r[o + POINTS + k * POINT + PN]!;
    const p = r[o + P1]!, q = r[o + P2]!;
    c.fx = r[o + T1]! * p + r[o + T2]! * q;
    c.fy = r[o + T1 + 1]! * p + r[o + T2 + 1]! * q;
    c.fz = r[o + T1 + 2]! * p + r[o + T2 + 2]! * q;
    c.twist = r[o + PT]!;
    c.rx = r[o + R]!;
    c.ry = r[o + R + 1]!;
    c.rz = r[o + R + 2]!;
  }

  /** Pushes as hard as last time, which is nearly right already. */
  warmStart(s: Float64Array): void {
    const { r, who, n } = this;
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      const a = who[i * 3]!, b = who[i * 3 + 1]!, count = who[i * 3 + 2]!;
      const p1 = r[o + P1]!, p2 = r[o + P2]!, pt = r[o + PT]!;
      const f = o + ROW1 + 6, g = o + ROW2 + 6, t = o + SPIN;
      let sum = 0;
      let ax = r[f]! * p1 + r[g]! * p2 + r[t]! * pt, ay = r[f + 1]! * p1 + r[g + 1]! * p2 + r[t + 1]! * pt, az = r[f + 2]! * p1 + r[g + 2]! * p2 + r[t + 2]! * pt;
      let bx = r[f + 3]! * p1 + r[g + 3]! * p2 + r[t + 3]! * pt, by = r[f + 4]! * p1 + r[g + 4]! * p2 + r[t + 4]! * pt, bz = r[f + 5]! * p1 + r[g + 5]! * p2 + r[t + 5]! * pt;
      for (let k = 0; k < count; k++) {
        const q = o + POINTS + k * POINT;
        const p = r[q + PN]!;
        sum += p;
        ax += r[q + 6]! * p;
        ay += r[q + 7]! * p;
        az += r[q + 8]! * p;
        bx += r[q + 9]! * p;
        by += r[q + 10]! * p;
        bz += r[q + 11]! * p;
      }
      const x = r[o]! * sum + r[o + T1]! * p1 + r[o + T2]! * p2;
      const y = r[o + 1]! * sum + r[o + T1 + 1]! * p1 + r[o + T2 + 1]! * p2;
      const z = r[o + 2]! * sum + r[o + T1 + 2]! * p1 + r[o + T2 + 2]! * p2;
      const ma = s[a + IM]!, mb = s[b + IM]!;
      s[a]! -= x * ma;
      s[a + 1]! -= y * ma;
      s[a + 2]! -= z * ma;
      s[a + 3]! -= ax;
      s[a + 4]! -= ay;
      s[a + 5]! -= az;
      s[b]! += x * mb;
      s[b + 1]! += y * mb;
      s[b + 2]! += z * mb;
      s[b + 3]! += bx;
      s[b + 4]! += by;
      s[b + 5]! += bz;
      if (r[o + ROLLM]! > 0) roll(s, a, b, r[o + R]!, r[o + R + 1]!, r[o + R + 2]!);
    }
  }

  /**
   * One pass over everything that touches. With `pull` it also closes overlaps; without, it only settles speeds, which
   * takes out the energy that closing put in.
   */
  solve(s: Float64Array, perSecond: number, pull: boolean, fastest: number, threshold: number): void {
    const { r, who, n } = this;
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      const a = who[i * 3]!, b = who[i * 3 + 1]!, count = who[i * 3 + 2]!;
      const ma = s[a + IM]!, mb = s[b + IM]!;
      let v0 = s[a]!, v1 = s[a + 1]!, v2 = s[a + 2]!, w0 = s[a + 3]!, w1 = s[a + 4]!, w2 = s[a + 5]!;
      let u0 = s[b]!, u1 = s[b + 1]!, u2 = s[b + 2]!, z0 = s[b + 3]!, z1 = s[b + 4]!, z2 = s[b + 5]!;

      let load = 0, arm = 0;
      for (let k = 0; k < count; k++) {
        const q = o + POINTS + k * POINT;
        const p = r[q + PN]!;
        load += p;
        arm += p * r[q + ARM]!;
      }

      // Grip first, so that keeping them apart has the last word.
      const mu = r[o + MU]!;
      const lim = mu * load;
      const c1 = o + ROW1, c2 = o + ROW2, t = o + SPIN;
      const e0 = r[o + T1]!, e1 = r[o + T1 + 1]!, e2 = r[o + T1 + 2]!, f0 = r[o + T2]!, f1 = r[o + T2 + 1]!, f2 = r[o + T2 + 2]!;
      const n0 = r[o]!, n1 = r[o + 1]!, n2 = r[o + 2]!;
      const p1 = r[o + P1]!, p2 = r[o + P2]!, pt = r[o + PT]!;
      if (load > 0 || p1 !== 0 || p2 !== 0) {
        const d0 = u0 - v0, d1 = u1 - v1, d2 = u2 - v2;
        let q1 = p1 - r[c1 + 12]! * (d0 * e0 + d1 * e1 + d2 * e2 + z0 * r[c1 + 3]! + z1 * r[c1 + 4]! + z2 * r[c1 + 5]! - w0 * r[c1]! - w1 * r[c1 + 1]! - w2 * r[c1 + 2]!);
        let q2 = p2 - r[c2 + 12]! * (d0 * f0 + d1 * f1 + d2 * f2 + z0 * r[c2 + 3]! + z1 * r[c2 + 4]! + z2 * r[c2 + 5]! - w0 * r[c2]! - w1 * r[c2 + 1]! - w2 * r[c2 + 2]!);
        let qt = pt - r[t + 6]! * ((z0 - w0) * n0 + (z1 - w1) * n1 + (z2 - w2) * n2);
        const limt = mu * arm;
        if (limt <= 1e-30) qt = 0;
        // Sliding and turning share one supply of grip: a block that does both stops doing both at the same moment.
        const over = lim > 0 ? (q1 * q1 + q2 * q2) / (lim * lim) + (limt > 1e-30 ? (qt * qt) / (limt * limt) : 0) : Infinity;
        if (over > 1) {
          const k = over === Infinity ? 0 : 1 / Math.sqrt(over);
          q1 *= k;
          q2 *= k;
          qt *= k;
        }
        r[o + P1] = q1;
        r[o + P2] = q2;
        r[o + PT] = qt;
        const j1 = q1 - p1, j2 = q2 - p2, jt = qt - pt;
        const x = e0 * j1 + f0 * j2, y = e1 * j1 + f1 * j2, z = e2 * j1 + f2 * j2;
        v0 -= x * ma;
        v1 -= y * ma;
        v2 -= z * ma;
        u0 += x * mb;
        u1 += y * mb;
        u2 += z * mb;
        w0 -= r[c1 + 6]! * j1 + r[c2 + 6]! * j2 + r[t]! * jt;
        w1 -= r[c1 + 7]! * j1 + r[c2 + 7]! * j2 + r[t + 1]! * jt;
        w2 -= r[c1 + 8]! * j1 + r[c2 + 8]! * j2 + r[t + 2]! * jt;
        z0 += r[c1 + 9]! * j1 + r[c2 + 9]! * j2 + r[t + 3]! * jt;
        z1 += r[c1 + 10]! * j1 + r[c2 + 10]! * j2 + r[t + 4]! * jt;
        z2 += r[c1 + 11]! * j1 + r[c2 + 11]! * j2 + r[t + 5]! * jt;
      }

      const da = a + MOVED, db = b + MOVED;
      const m0 = s[db]! - s[da]!, m1 = s[db + 1]! - s[da + 1]!, m2 = s[db + 2]! - s[da + 2]!;
      const open = m0 * n0 + m1 * n1 + m2 * n2;
      const ta0 = s[da + 3]!, ta1 = s[da + 4]!, ta2 = s[da + 5]!, tb0 = s[db + 3]!, tb1 = s[db + 4]!, tb2 = s[db + 5]!;
      const rate = r[o + RATE]!, share = r[o + SHARE]!, give = r[o + GIVE]!;
      for (let k = 0; k < count; k++) {
        const q = o + POINTS + k * POINT;
        const c0 = r[q]!, c1 = r[q + 1]!, c2 = r[q + 2]!, d0 = r[q + 3]!, d1 = r[q + 4]!, d2 = r[q + 5]!;
        const v = (u0 - v0) * n0 + (u1 - v1) * n1 + (u2 - v2) * n2 + z0 * d0 + z1 * d1 + z2 * d2 - w0 * c0 - w1 * c1 - w2 * c2;
        const gap = r[q + GAP]! + open + tb0 * d0 + tb1 * d1 + tb2 * d2 - ta0 * c0 - ta1 * c1 - ta2 * c2;
        const p = r[q + PN]!;
        let next: number;
        if (gap > 0) {
          // Still on its way, and fast enough to bounce: "strike" deals with it when it gets there.
          if (!pull && v < -threshold && p === 0) continue;
          next = p - r[q + MN]! * (v + gap * perSecond);
        } else if (pull) {
          const bias = rate * gap;
          next = p - r[q + MN]! * share * (v + (bias > -fastest ? bias : -fastest)) - give * p;
        } else next = p - r[q + MN]! * v;
        if (next < 0) next = 0;
        const j = next - p;
        if (j === 0) continue;
        r[q + PN] = next;
        const ja = j * ma, jb = j * mb;
        v0 -= n0 * ja;
        v1 -= n1 * ja;
        v2 -= n2 * ja;
        w0 -= r[q + 6]! * j;
        w1 -= r[q + 7]! * j;
        w2 -= r[q + 8]! * j;
        u0 += n0 * jb;
        u1 += n1 * jb;
        u2 += n2 * jb;
        z0 += r[q + 9]! * j;
        z1 += r[q + 10]! * j;
        z2 += r[q + 11]! * j;
      }
      s[a] = v0;
      s[a + 1] = v1;
      s[a + 2] = v2;
      s[a + 3] = w0;
      s[a + 4] = w1;
      s[a + 5] = w2;
      s[b] = u0;
      s[b + 1] = u1;
      s[b + 2] = u2;
      s[b + 3] = z0;
      s[b + 4] = z1;
      s[b + 5] = z2;

      const rm = r[o + ROLLM]!;
      if (rm > 0) {
        const lim = r[o + ROLL]! * load;
        const x0 = r[o + R]!, y0 = r[o + R + 1]!, zz = r[o + R + 2]!;
        let x = x0 - rm * (z0 - w0), y = y0 - rm * (z1 - w1), z = zz - rm * (z2 - w2);
        // Turning on the spot rubs over a tiny patch, so a top or a spun coin keeps going much longer than a wheel.
        const along = x * n0 + y * n1 + z * n2;
        const cut = Math.max(-0.1 * lim, Math.min(0.1 * lim, along)) - along;
        x += n0 * cut;
        y += n1 * cut;
        z += n2 * cut;
        const l = Math.sqrt(x * x + y * y + z * z);
        if (l > lim) {
          const k = lim / l;
          x *= k;
          y *= k;
          z *= k;
        }
        r[o + R] = x;
        r[o + R + 1] = y;
        r[o + R + 2] = z;
        roll(s, a, b, x - x0, y - y0, z - zz);
      }
    }
  }
}

function roll(s: Float64Array, a: number, b: number, x: number, y: number, z: number): void {
  const i = a + INERTIA, j = b + INERTIA;
  s[a + 3]! -= s[i]! * x + s[i + 1]! * y + s[i + 2]! * z;
  s[a + 4]! -= s[i + 1]! * x + s[i + 3]! * y + s[i + 4]! * z;
  s[a + 5]! -= s[i + 2]! * x + s[i + 4]! * y + s[i + 5]! * z;
  s[b + 3]! += s[j]! * x + s[j + 1]! * y + s[j + 2]! * z;
  s[b + 4]! += s[j + 1]! * x + s[j + 3]! * y + s[j + 4]! * z;
  s[b + 5]! += s[j + 2]! * x + s[j + 4]! * y + s[j + 5]! * z;
}
