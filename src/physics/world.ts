import { v3, type Vec3 } from '../math/vec';
import { Body, type BodyParams, type Collider } from './body';
import { apart, collide, collideTriangle, hitNormal, rayShape, Touch, Triangle } from './collide';
import { Contact, Rows, soft, type Soft } from './contact';
import { Grab, Hinge, Link, Pin, Weld, type HingeOptions, type Joint, type LinkOptions } from './joint';
import type { MeshShape } from './shape';
import { BODY, State } from './state';
import { BoxTree } from './tree';

export interface WorldOptions {
  gravity?: Vec3;
  /** Metres. Roughly the size of the smaller things: 0.05 for toys, 1 for furniture. Tolerances follow it. */
  scale?: number;
  /** Steps per second. */
  rate?: number;
  /** Short steps inside each step. More holds taller stacks and heavier loads. Small things need more than big ones. */
  substeps?: number;
}

/** One thing knocking into another. */
export interface Knock {
  a: Body;
  b: Body;
  point: Vec3;
  /** From a to b. */
  normal: Vec3;
  /** How fast they came together, metres per second. */
  speed: number;
  /** Newton seconds. */
  impulse: number;
}

export interface Hit {
  body: Body;
  point: Vec3;
  normal: Vec3;
  distance: number;
}

/** A pair of shapes whose boxes are near each other. A surface can hold many contacts at once, one per triangle. */
interface Pair {
  a: Collider;
  b: Collider;
  key: number;
  contact: Contact | null;
  triangles: Map<number, Contact> | null;
  /** For what moves fast: short steps between one look and the next. 0 when once a step is enough. */
  every: number;
}

const SPAN = 2 ** 21;

/** Solid bodies that fall, bump, slide, roll and stack. */
export class World {
  gravity: Vec3;
  readonly bodies: Body[] = [];
  readonly joints: Joint[] = [];
  /** Something to fasten joints to that never moves. */
  readonly ground: Body;
  /** Called for every new knock after the step in which it happened. */
  onKnock: ((k: Knock) => void) | null = null;
  readonly step: number;
  readonly substeps: number;
  /** Slower approaches than this just settle instead of bouncing, metres per second. */
  bounceFrom: number;
  /** Milliseconds the last `update` took, smoothed. */
  cost = 0;
  /** Points that push, counted in the last step. */
  touching = 0;
  steps = 0;

  private readonly margin: number;
  /** Movement too small to test shapes again for. */
  private readonly slight: number;
  private readonly push: number;
  private readonly hertz: number;
  private readonly restSpeed: number;
  private readonly state = new State();
  private readonly rows = new Rows();
  private readonly tree = new BoxTree();
  private readonly colliders: (Collider | null)[] = [];
  private readonly spare: number[] = [];
  private readonly pairs = new Map<number, Pair>();
  private readonly loose = new Set<Collider>();
  private contacts: Contact[] = [];
  private readonly swift: Pair[] = [];
  private readonly untouchable = new Set<number>();
  private left = 0;
  private readonly touch = new Touch();
  private readonly tri = new Triangle();

  constructor(o: WorldOptions = {}) {
    this.gravity = o.gravity ?? [0, -9.81, 0];
    const scale = o.scale ?? 1;
    this.step = 1 / (o.rate ?? 120);
    this.substeps = o.substeps ?? 16;
    this.margin = scale * 0.02;
    this.slight = scale * 0.0015;
    this.touch.slack = scale * 0.001;
    // Small things fall over sooner than big ones, so they need a firmer hand. How long a fall takes and how
    // fast it ends depend on gravity too, so a world may be measured in any unit as long as gravity is as well.
    const g = (v3.len(this.gravity) || 9.81) / 9.81;
    const pace = Math.sqrt(scale * g);
    this.hertz = 72 / Math.sqrt(scale / g);
    this.push = 2 * pace;
    this.restSpeed = 0.05 * pace;
    this.bounceFrom = 0.35 * pace;
    this.ground = new Body(this, { shape: [], fixed: true });
  }

  /** Room for one more body in the shared numbers. */
  slot(): [Float64Array, number] {
    let o = this.state.take();
    if (o === null) {
      const s = this.state.grow();
      for (const b of this.bodies) b.s = s;
      this.ground.s = s;
      o = this.state.take()!;
    }
    return [this.state.s, o];
  }

  add(p: BodyParams): Body {
    const b = new Body(this, p);
    b.index = this.bodies.push(b) - 1;
    for (const c of b.colliders) {
      c.id = this.spare.pop() ?? this.colliders.length;
      this.colliders[c.id] = c;
      c.place(this.down());
      const [x0, y0, z0, x1, y1, z1] = c.box as unknown as [number, number, number, number, number, number];
      c.proxy = this.tree.add(c.id, x0, y0, z0, x1, y1, z1);
      this.loose.add(c);
    }
    return b;
  }

  remove(b: Body): void {
    if (this.bodies[b.index] !== b) return;
    for (const j of this.joints.filter((j) => j.a === b || j.b === b)) this.unjoin(j);
    for (const [key, p] of this.pairs)
      if (p.a.body === b || p.b.body === b) {
        p.a.body.wake();
        p.b.body.wake();
        this.pairs.delete(key);
      }
    for (const c of b.colliders) {
      this.tree.remove(c.proxy);
      this.loose.delete(c);
      this.colliders[c.id] = null;
      this.spare.push(c.id);
    }
    const last = this.bodies.pop()!;
    if (last !== b) {
      this.bodies[b.index] = last;
      last.index = b.index;
    }
    b.index = -1;
    // It keeps its numbers, but no longer among the others.
    const o = b.o;
    [b.s, b.o] = [b.s.slice(o, o + BODY), 0];
    this.state.free(o);
  }

  /** Empties the world. */
  clear(): void {
    for (const b of [...this.bodies]) this.remove(b);
    this.left = 0;
  }

  /** The two turn freely about one shared point. */
  pin(a: Body | null, b: Body, at: Vec3): Pin {
    return this.join(new Pin(a ?? this.ground, b, at));
  }
  /** The two turn about one shared line, like a door. */
  hinge(a: Body | null, b: Body, at: Vec3, axis: Vec3, o?: HingeOptions): Hinge {
    return this.join(new Hinge(a ?? this.ground, b, at, axis, o));
  }
  weld(a: Body | null, b: Body, at: Vec3 = b.position): Weld {
    return this.join(new Weld(a ?? this.ground, b, at));
  }
  /** A rod, rope or spring between a point on each. */
  link(a: Body | null, b: Body, atA: Vec3, atB: Vec3, o?: LinkOptions): Link {
    return this.join(new Link(a ?? this.ground, b, atA, atB, o));
  }
  /** Takes hold of a body at a point in the world. Move `target` to drag it, `release` to let go. */
  grab(b: Body, at: Vec3, o: { hertz?: number; strength?: number } = {}): Grab {
    return this.join(new Grab(this.ground, b, at, o.hertz ?? 7, o.strength ?? 12));
  }
  release(g: Grab): void {
    this.unjoin(g);
  }

  join<J extends Joint>(j: J): J {
    this.joints.push(j);
    if (!j.collide) this.untouchable.add(this.couple(j.a, j.b));
    j.a.wake();
    j.b.wake();
    return j;
  }
  unjoin(j: Joint): void {
    const i = this.joints.indexOf(j);
    if (i < 0) return;
    this.joints.splice(i, 1);
    j.a.wake();
    j.b.wake();
    if (!this.joints.some((k) => !k.collide && ((k.a === j.a && k.b === j.b) || (k.a === j.b && k.b === j.a)))) this.untouchable.delete(this.couple(j.a, j.b));
  }
  private couple(a: Body, b: Body): number {
    const [i, j] = [a.colliders[0]?.id ?? SPAN - 1, b.colliders[0]?.id ?? SPAN - 1];
    return Math.min(i, j) * SPAN + Math.max(i, j);
  }

  /** Moves on by some real time, in even steps, and puts every drawn object where its body is. */
  update(dt: number): void {
    const t = performance.now();
    this.left += Math.min(dt, 0.1);
    while (this.left >= this.step) {
      this.left -= this.step;
      this.advance();
    }
    this.show();
    this.cost += (performance.now() - t - this.cost) * 0.1;
  }
  show(): void {
    const t = this.left / this.step;
    for (const b of this.bodies) b.show(t);
  }

  /** True when nothing moves any more. */
  get quiet(): boolean {
    return this.bodies.every((b) => b.fixed || b.asleep);
  }

  /** First thing a ray meets. */
  ray(from: Vec3, direction: Vec3, far = 1e6, wants: (b: Body) => boolean = () => true): Hit | null {
    const d = v3.norm(direction);
    let hit: Hit | null = null;
    this.tree.ray(from[0], from[1], from[2], d[0], d[1], d[2], far, (id, limit) => {
      const c = this.colliders[id];
      if (!c || !wants(c.body)) return limit;
      const t = c.shape.kind === 'mesh' ? raySurface(c, c.shape, from, d, limit) : rayShape(c, from[0], from[1], from[2], d[0], d[1], d[2], limit);
      if (t > limit) return limit;
      hit = { body: c.body, point: v3.mad(from, d, t), normal: [hitNormal.x, hitNormal.y, hitNormal.z], distance: t };
      return t;
    });
    return hit;
  }

  // --- One step ------------------------------------------------------------------------------------

  /** Called when a body was put somewhere by hand. */
  moved(b: Body): void {
    for (const c of b.colliders) this.track(c, true);
  }
  private down(): Vec3 {
    const g = v3.norm(this.gravity);
    return v3.len(g) > 0 ? g : [0, -1, 0];
  }

  private track(c: Collider, force = false): void {
    c.place(this.down());
    const b = c.body;
    const h = this.step * 1.5;
    const box = c.box;
    // Room for where it will be by the end of the step.
    const m = this.margin;
    const [x, y, z] = [b.vx * h, b.vy * h, b.vz * h];
    const x0 = box[0]! - m + Math.min(0, x), y0 = box[1]! - m + Math.min(0, y), z0 = box[2]! - m + Math.min(0, z);
    const x1 = box[3]! + m + Math.max(0, x), y1 = box[4]! + m + Math.max(0, y), z1 = box[5]! + m + Math.max(0, z);
    if (!force && this.tree.holds(c.proxy, x0, y0, z0, x1, y1, z1)) return;
    const s = m * 4;
    this.tree.move(c.proxy, x0 - s + 3 * Math.min(0, x), y0 - s + 3 * Math.min(0, y), z0 - s + 3 * Math.min(0, z), x1 + s + 3 * Math.max(0, x), y1 + s + 3 * Math.max(0, y), z1 + s + 3 * Math.max(0, z));
    this.loose.add(c);
  }

  /** One step of the set length. */
  advance(): void {
    this.steps++;
    const { bodies, joints } = this;
    for (const b of bodies) {
      b.begin();
      if (!b.asleep) b.remember();
    }
    this.findPairs();
    this.findContacts();
    if (!this.settle()) return;

    const h = this.step / this.substeps;
    const fast = 1 / h;
    const hertz = Math.min(0.25 * fast, this.hertz);
    soft(hertz, 5, h, FREE);
    soft(Math.min(hertz * 2, 0.25 * fast), 5, h, FIRM);
    soft(Math.min(0.25 * fast, hertz * 2), 3, h, JOINT);
    const live = bodies.filter((b) => !b.fixed && !b.asleep);
    const contacts = this.contacts;
    const ties = joints.filter((j) => (j.a.im > 0 && !j.a.asleep) || (j.b.im > 0 && !j.b.asleep));
    const { rows } = this;
    const S = this.state.s;
    for (const b of live) b.spread();
    rows.size(contacts.length);
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i]!;
      c.slot = i;
      c.knock = c.impulse = 0;
      c.sense();
      rows.write(i, c, S, FREE, FIRM);
    }
    for (const j of ties) j.prepare(h);
    const bouncy = this.swift.length ? contacts : contacts.filter((c) => c.approach > this.bounceFrom * 0.5);

    for (let n = 0; n < this.substeps; n++) {
      for (const b of live) b.accelerate(h, this.gravity);
      if (n > 0) for (const p of this.swift) if (n % p.every === 0) this.follow(p, h * p.every);
      this.strikes(bouncy, contacts, h);
      for (const j of ties) j.warmStart();
      rows.warmStart(S);
      for (const j of ties) j.solve(JOINT, true);
      rows.solve(S, fast, true, this.push, this.bounceFrom);
      for (const b of live) b.advance(h);
      for (const j of ties) j.solve(JOINT, false);
      rows.solve(S, fast, false, this.push, this.bounceFrom);
    }
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i]!;
      rows.read(i, c);
      c.coast();
      c.lean();
      c.slot = -1;
    }
    for (const b of live) {
      b.travelled();
      for (const c of b.colliders) this.track(c);
    }
    this.report();
  }

  /** Hard knocks travel from one body to the next until nothing runs into anything, like balls on strings. */
  private strikes(first: Contact[], all: Contact[], h: number): void {
    let list = first;
    for (let n = 0; n < 16; n++) {
      let any = false;
      for (const c of list) if (c.strike(h, this.bounceFrom)) any = true;
      if (!any) return;
      list = all;
    }
  }

  private findPairs(): void {
    for (const c of this.loose) {
      this.tree.near(c.proxy, (id) => {
        const o = this.colliders[id];
        if (!o || o.body === c.body || (o.body.fixed && c.body.fixed)) return;
        const [a, b] = c.id < o.id ? [c, o] : [o, c];
        const key = a.id * SPAN + b.id;
        if (this.pairs.has(key) || (a.body.group !== 0 && a.body.group === b.body.group)) return;
        if (this.untouchable.size && this.untouchable.has(this.couple(a.body, b.body))) return;
        this.pairs.set(key, { a, b, key, contact: null, triangles: null, every: 0 });
      });
    }
    this.loose.clear();
  }

  private findContacts(): void {
    const list: Contact[] = [];
    this.swift.length = 0;
    const h = this.step;
    for (const [key, p] of this.pairs) {
      const [a, b] = [p.a.body, p.b.body];
      const resting = (a.fixed || a.asleep) && (b.fixed || b.asleep);
      if (!resting) {
        if (!this.tree.touch(p.a.proxy, p.b.proxy) || (this.untouchable.size && this.untouchable.has(this.couple(a, b)))) {
          this.pairs.delete(key);
          if (p.contact?.touching) a.still = b.still = 0;
          continue;
        }
        this.look(p, h);
        if (p.every) this.swift.push(p);
      }
      if (p.contact && (p.contact.count || p.every)) list.push(p.contact);
      if (p.triangles) for (const c of p.triangles.values()) if (c.count) list.push(c);
    }
    this.contacts = list;
  }

  /** Finds where two shapes touch, looking as far ahead as they can come in some time, so that nothing passes through. */
  private look(p: Pair, time: number): void {
    const [a, b] = [p.a.body, p.b.body];
    const speed = Math.sqrt((a.vx - b.vx) ** 2 + (a.vy - b.vy) ** 2 + (a.vz - b.vz) ** 2)
      + a.swing + b.swing;
    const travel = speed * time * 1.2;
    const size = Math.min(a.fixed ? Infinity : a.reach, b.fixed ? Infinity : b.reach);
    const swift = travel > size * 0.25;
    // Often enough that it never comes far between two looks.
    if (time === this.step) p.every = swift ? Math.max(1, Math.floor((this.substeps * size * 0.25) / travel)) : 0;
    if (p.a.shape.kind === 'mesh' || p.b.shape.kind === 'mesh') return this.scan(p, this.margin + travel);
    const k = (p.contact ??= new Contact(p.a, p.b, p.key));
    const far = a.travel + b.travel;
    // A round thing on its side may still have to turn a corner towards what holds it up.
    if (time === this.step && !swift && !rolls(k, p.a) && !rolls(k, p.b) && k.travel >= 0 && far - k.travel < this.slight) return;
    k.travel = swift || time < this.step ? -1 : far;
    if (swift) this.sweep(p, k, time, size);
    else collide(p.a, p.b, this.margin + travel, k.hint, this.touch);
    k.take(this.touch);
    if (!swift || !this.shifted) return;
    this.shift(p, -this.shifted);
    const closing = (a.vx - b.vx) * k.nx + (a.vy - b.vy) * k.ny + (a.vz - b.vz) * k.nz;
    for (let i = 0; i < k.count; i++) k.points[i]!.gap += closing * this.shifted;
  }
  /** Looks again at something fast, partway through a step. */
  private follow(p: Pair, h: number): void {
    const down = this.down();
    const list = p.triangles ? [...p.triangles.values()] : p.contact ? [p.contact] : [];
    for (const c of list) if (c.slot >= 0) {
      this.rows.read(c.slot, c);
      c.lean();
    }
    p.a.place(down);
    p.b.place(down);
    this.look(p, h);
    for (const c of list) if (c.slot >= 0) {
      // Gaps count from the start of the step.
      c.coast(-1);
      this.rows.write(c.slot, c, this.state.s, FREE, FIRM);
    }
  }

  private shifted = 0;
  private shift(p: Pair, t: number): void {
    for (const c of [p.a, p.b]) {
      const b = c.body;
      const [x, y, z] = [b.vx * t, b.vy * t, b.vz * t];
      c.shift(x, y, z);
      b.x += x;
      b.y += y;
      b.z += z;
    }
  }
  /** Two shapes too fast to test where they stand: moves them along their paths to the moment they meet, if they do. */
  private sweep(p: Pair, k: Contact, time: number, size: number): void {
    const [a, b] = [p.a.body, p.b.body];
    const [x, y, z] = [b.vx - a.vx, b.vy - a.vy, b.vz - a.vz];
    this.shifted = 0;
    for (let n = 0; n < 20; n++) {
      collide(p.a, p.b, this.margin, k.hint, this.touch);
      if (this.touch.count) {
        // Every corner that could come down next, not only the first.
        collide(p.a, p.b, this.margin + size, k.hint, this.touch);
        return;
      }
      // They keep this much distance along this direction, so they cannot meet before it is used up.
      const closing = -(x * apart.x + y * apart.y + z * apart.z);
      const wait = closing > 1e-9 ? (apart.gap - this.margin * 0.5) / closing : Infinity;
      if (this.shifted + wait > time * 1.05) return;
      this.shift(p, wait);
      this.shifted += wait;
    }
  }

  /** A moving shape against the few triangles of a surface that are near it. */
  private scan(p: Pair, margin: number): void {
    const flip = p.b.shape.kind === 'mesh';
    const [s, c] = flip ? [p.b, p.a] : [p.a, p.b];
    const mesh = s.shape as MeshShape;
    const { body } = s;
    p.triangles ??= new Map();
    // The shape's box in the surface's own space.
    const mid = [(c.box[0]! + c.box[3]!) / 2, (c.box[1]! + c.box[4]!) / 2, (c.box[2]! + c.box[5]!) / 2] as Vec3;
    const half = [(c.box[3]! - c.box[0]!) / 2 + margin, (c.box[4]! - c.box[1]!) / 2 + margin, (c.box[5]! - c.box[2]!) / 2 + margin];
    const m = body.toLocal(mid);
    const R = [[body.r00, body.r10, body.r20], [body.r01, body.r11, body.r21], [body.r02, body.r12, body.r22]];
    const e = R.map((r) => Math.abs(r[0]!) * half[0]! + Math.abs(r[1]!) * half[1]! + Math.abs(r[2]!) * half[2]!);
    const { bounds, links, order } = mesh.tree;
    const stack = [0];
    const { tri, touch } = this;
    while (stack.length) {
      const n = stack.pop()!;
      let out = false;
      for (let k = 0; k < 3; k++) if (bounds[n * 6 + k]! > m[k]! + e[k]! || bounds[n * 6 + 3 + k]! < m[k]! - e[k]!) out = true;
      if (out) continue;
      const [left, count] = [links[n * 2]!, links[n * 2 + 1]!];
      if (!count) {
        stack.push(left, left + 1);
        continue;
      }
      for (let i = left; i < left + count; i++) {
        const t = order[i]!;
        corners(mesh, body, t, tri);
        if (!tri.settle()) continue;
        let k = p.triangles.get(t);
        const hint = k?.hint ?? { kind: 0, i: 0, j: 0 };
        collideTriangle(tri, c, margin, hint, touch);
        if (!touch.count && !k) continue;
        if (!k) {
          k = flip ? new Contact(c, s, p.key) : new Contact(s, c, p.key);
          p.triangles.set(t, k);
        }
        if (flip) touch.normal(-touch.nx, -touch.ny, -touch.nz);
        k.take(touch);
        k.stamp = this.steps;
      }
    }
    for (const [t, k] of p.triangles) if (k.stamp !== this.steps || !k.count) p.triangles.delete(t);
  }

  /** Groups of things that touch fall asleep together and wake together. Returns whether anything is awake. */
  private settle(): boolean {
    const { bodies } = this;
    const dt = this.step;
    bodies.forEach((b, i) => {
      b.island = i;
      if (b.fixed) return;
      const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
      const w = Math.sqrt(b.wx * b.wx + b.wy * b.wy + b.wz * b.wz) * b.reach;
      if (b.asleep) {
        // Something ran into it.
        if (Math.max(v, w) > this.restSpeed * 0.2) b.wake();
        else b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
      } else b.still = Math.max(v, w) < this.restSpeed ? b.still + dt : 0;
    });
    const root = (i: number): number => {
      while (bodies[i]!.island !== i) i = bodies[i]!.island = bodies[bodies[i]!.island]!.island;
      return i;
    };
    const join = (a: Body, b: Body) => {
      if (a.fixed || b.fixed) return;
      const [i, j] = [root(a.index), root(b.index)];
      if (i !== j) bodies[Math.max(i, j)]!.island = Math.min(i, j);
    };
    for (const c of this.contacts) if (c.touching) join(c.a, c.b);
    for (const j of this.joints) join(j.a, j.b);
    for (const j of this.joints) if (j instanceof Grab) j.b.still = 0;
    const least = new Float64Array(bodies.length).fill(Infinity);
    for (const b of bodies) if (!b.fixed) {
      const r = root(b.index);
      least[r] = Math.min(least[r]!, b.asleep ? Infinity : b.still);
    }
    let awake = false;
    for (const b of bodies) {
      if (b.fixed) continue;
      const rest = least[root(b.index)]! > 0.5;
      if (rest && !b.asleep) {
        b.asleep = true;
        b.vx = b.vy = b.vz = b.wx = b.wy = b.wz = 0;
        b.remember();
      } else if (!rest && b.asleep) b.wake();
      if (!rest) awake = true;
    }
    this.contacts = this.contacts.filter((c) => (!c.a.fixed && !c.a.asleep) || (!c.b.fixed && !c.b.asleep));
    return awake;
  }

  private report(): void {
    this.touching = 0;
    for (const c of this.contacts) {
      const n = c.count;
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < n; i++) {
        const p = c.points[i]!;
        if (p.pn > 0) this.touching++;
        x += p.ax;
        y += p.ay;
        z += p.az;
      }
      if (this.onKnock && c.knock > 0 && n)
        this.onKnock({ a: c.a, b: c.b, point: [c.a.x + x / n, c.a.y + y / n, c.a.z + z / n], normal: [c.nx, c.ny, c.nz], speed: c.knock, impulse: c.impulse });
    }
  }
}

const rolls = (k: Contact, c: Collider): boolean => c.shape.kind === 'hull' && !!c.shape.round && Math.abs(k.nx * c.ax + k.ny * c.ay + k.nz * c.az) < 0.95;

const FREE: Soft = { rate: 0, mass: 1, impulse: 0 };
const FIRM: Soft = { rate: 0, mass: 1, impulse: 0 };
const JOINT: Soft = { rate: 0, mass: 1, impulse: 0 };

function corners(mesh: MeshShape, body: Body, t: number, tri: Triangle): void {
  for (let k = 0; k < 3; k++) {
    const v = mesh.indices[t * 3 + k]! * 3;
    const [x, y, z] = [mesh.positions[v]!, mesh.positions[v + 1]!, mesh.positions[v + 2]!];
    tri.wv[k * 3] = body.x + body.r00 * x + body.r01 * y + body.r02 * z;
    tri.wv[k * 3 + 1] = body.y + body.r10 * x + body.r11 * y + body.r12 * z;
    tri.wv[k * 3 + 2] = body.z + body.r20 * x + body.r21 * y + body.r22 * z;
    tri.sharp[k] = mesh.sharp[t * 3 + k]!;
  }
}

function raySurface(c: Collider, mesh: MeshShape, o: Vec3, d: Vec3, far: number): number {
  const tri = new Triangle();
  let best = Infinity;
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    corners(mesh, c.body, t, tri);
    if (!tri.settle()) continue;
    const n: Vec3 = [tri.wn[0]!, tri.wn[1]!, tri.wn[2]!];
    const s = (tri.wd[0]! - v3.dot(n, o)) / v3.dot(n, d);
    if (!(s >= 0) || s > far || s >= best) continue;
    const p = v3.mad(o, d, s);
    const v = [0, 3, 6].map((k) => [tri.wv[k]!, tri.wv[k + 1]!, tri.wv[k + 2]!] as Vec3);
    if (v.every((a, k) => v3.dot(n, v3.cross(v3.sub(v[(k + 1) % 3]!, a), v3.sub(p, a))) >= -1e-12)) {
      best = s;
      [hitNormal.x, hitNormal.y, hitNormal.z] = n;
    }
  }
  return best;
}
