import { mat4, quat, type Mat4, type Quat } from '../math/mat';
import { clamp, smooth, v3, type Vec3 } from '../math/vec';
import type { Hit } from './damage';
import { PANELS, SOLID, type Panel } from './pieces';

/** Where the car is and how it moves, for what hangs on it and for what has fallen off. */
export interface Carrier {
  body: Mat4;
  velocity: Vec3;
  /** How fast it turns about its own upright axis, radians a second. */
  yaw: number;
}
/** Something for ears and eyes: a part gives way, comes off, or strikes the ground. */
export interface Fall { panel: Panel; what: 'loose' | 'off' | 'lands' | 'drags'; at: Vec3; v: Vec3; hard: number }

/** How each part is held: how hard a blow must be to loosen it, how much harder to tear it off, and how it hangs until then. */
interface Way {
  from: number;
  more: number;
  kg: number;
  /** Where it still hangs; mirrored for the side that has held. */
  pivot: Vec3;
  /** Whether the side that was hit gives way, so that it hangs by the other one. */
  sided: boolean;
  /** The axis it swings about, the way the free end falls, and how far it may go, radians. */
  axis: Vec3;
  most: number;
  /** It stays on whatever happens: there is nothing to show underneath. */
  keeps?: boolean;
}
const WAYS: Record<Panel, Way> = {
  // The catch gives and it stands open by a hand; the second catch holds it.
  bonnet: { from: 7, more: 1e9, kg: 14, pivot: [0, 0.885, -0.9], sided: false, axis: [1, 0, 0], most: 0.13, keeps: true },
  'front bumper': { from: 5, more: 10, kg: 7, pivot: [0.74, 0.42, -1.56], sided: true, axis: [0, 0, 1], most: 0.32 },
  'rear bumper': { from: 5, more: 10, kg: 7, pivot: [0.74, 0.44, 1.52], sided: true, axis: [0, 0, 1], most: 0.32 },
  spoiler: { from: 3, more: 3, kg: 4, pivot: [0.5, 1.2, 1.22], sided: true, axis: [0, 0, 1], most: 0.3 },
  'mirror right': { from: 1.4, more: 3, kg: 1, pivot: [0.68, 0.87, -0.66], sided: false, axis: [0, 0, -1], most: 1.2 },
  'mirror left': { from: 1.4, more: 3, kg: 1, pivot: [-0.68, 0.87, -0.66], sided: false, axis: [0, 0, 1], most: 1.2 },
  lamps: { from: 5, more: 7, kg: 4, pivot: [0, 0.575, -1.9], sided: false, axis: [1, 0, 0], most: 0.75 },
};
const G = 9.81;
const STEP = 1 / 240;
/** Half of the car as something a part can be pushed by: half its width, half its length. */
const SIDE = 0.86;
const LONG = 1.98;

interface Loose {
  hurt: number;
  state: 'fixed' | 'loose' | 'off';
  /** -1 or 1: the side on which it still hangs. */
  held: number;
  angle: number;
  spin: number;
  dragged: number;
  p: Vec3;
  q: Quat;
  v: Vec3;
  w: Vec3;
  still: number;
}
const fresh = (): Loose => ({ hurt: 0, state: 'fixed', held: 1, angle: 0, spin: 0, dragged: 0, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], still: 0 });

const turnOf = (m: Mat4): Quat => {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!];
  const t = a + e + i;
  const q: Quat =
    t > 0 ? [h - f, c - g, d - b, 1 + t]
    : a > e && a > i ? [1 + a - e - i, b + d, c + g, h - f]
    : e > i ? [b + d, 1 + e - a - i, f + h, c - g]
    : [c + g, f + h, 1 + i - a - e, d - b];
  const l = Math.hypot(...q);
  return q.map((x) => x / l) as Quat;
};
const spinOf = ([x, y, z, w]: Quat, v: Vec3): Vec3 => {
  const t = v3.scale(v3.cross([x, y, z], v), 2);
  return v3.add(v3.add(v, v3.scale(t, w)), v3.cross([x, y, z], t));
};

/** Bumpers, bonnet, spoiler, mirrors and the pod of lamps: they come loose, hang, drag along and fall off, and lie where they fell. */
export class Panels {
  private readonly all: Record<Panel, Loose> = Object.fromEntries(PANELS.map((p) => [p, fresh()])) as Record<Panel, Loose>;
  /** What has happened since somebody asked. */
  private falls: Fall[] = [];
  private flutter = 0;

  constructor(private readonly random: () => number = Math.random) {}

  state(p: Panel): 'fixed' | 'loose' | 'off' {
    return this.all[p].state;
  }
  /** Whether all of them are where they were made to be. */
  get whole(): boolean {
    return PANELS.every((p) => this.all[p].state === 'fixed');
  }
  /** Numbers of those that are no longer in their places. */
  get loose(): number[] {
    return PANELS.flatMap((p, i) => (this.all[p].state === 'fixed' ? [] : [i]));
  }
  takeFalls(): Fall[] {
    return this.falls.splice(0);
  }
  repair(): void {
    for (const p of PANELS) this.all[p] = fresh();
    this.falls = [];
  }

  /** A blow loosens what it reaches, and tears off what was loose or was hit hard. */
  hit(h: Hit, car: Carrier): void {
    for (const name of PANELS) {
      const part = this.all[name];
      if (part.state === 'off') continue;
      const way = WAYS[name];
      const { lo, hi } = SOLID[name];
      const near = [0, 1, 2].map((i) => clamp(h.at[i]!, lo[i]!, hi[i]!)) as Vec3;
      // A trunk is taller than any part; the ground is as wide as the car.
      const far = h.flat ? Math.hypot((near[0] - h.at[0]) * 0.6, near[1] - h.at[1], (near[2] - h.at[2]) * 0.6) : Math.hypot(near[0] - h.at[0], near[2] - h.at[2]);
      const reach = h.flat ? 0.34 : h.width + (name === 'bonnet' ? 0.2 : 0.1);
      if (far > reach) continue;
      const blow = h.speed * (1 - 0.5 * (far / reach)) + 0.12 * h.rub * +(name.startsWith('mirror'));
      if (blow < way.from * 0.5) continue;
      part.hurt += blow < way.from ? 0.35 * (blow / way.from) : 1 + (blow - way.from) / way.more;
      if (part.state === 'fixed' && part.hurt >= 1) {
        part.state = 'loose';
        part.held = h.at[0] > (lo[0] + hi[0]) / 2 ? -1 : 1;
        part.spin = 1.5;
        this.tell(name, 'loose', car, h.speed);
      }
      if (part.hurt >= 2 && !way.keeps) this.off(name, car, h);
    }
  }

  private tell(panel: Panel, what: Fall['what'], car: Carrier, hard: number, at?: Vec3, v?: Vec3): void {
    if (what === 'drags' && this.falls.length > 3) return;
    const { lo, hi } = SOLID[panel];
    this.falls.push({ panel, what, hard, at: at ?? mat4.point(car.body, v3.scale(v3.add(lo, hi), 0.5)), v: v ?? car.velocity });
  }

  /** Tears it off: it leaves with what it had of the car's own speed, thrown back from what was hit. */
  private off(name: Panel, car: Carrier, h?: Hit): void {
    const part = this.all[name];
    const { random: r } = this;
    const m = this.hung(name, car.body);
    const { lo, hi } = SOLID[name];
    const mid = v3.scale(v3.add(lo, hi), 0.5);
    part.state = 'off';
    part.p = mat4.point(m, mid);
    part.q = turnOf(m);
    const [x, y, z] = [0, 4, 8].map((c) => [car.body[c]!, car.body[c + 1]!, car.body[c + 2]!] as Vec3) as [Vec3, Vec3, Vec3];
    const out = (a: Vec3): Vec3 => v3.add(v3.add(v3.scale(x, a[0]), v3.scale(y, a[1])), v3.scale(z, a[2]));
    const hard = h ? Math.min(h.speed, 14) : 1;
    // Away from the car on the side where it sat, and up a little.
    const away: Vec3 = [Math.sign(mid[0]) * smooth(0.3, 0.6, Math.abs(mid[0])) * 1.5 + (r() - 0.5) * 0.16 * hard, 0.7 + 0.12 * hard * r(), Math.sign(mid[2]) * smooth(0.9, 1.4, Math.abs(mid[2])) * (0.5 + 0.14 * hard)];
    part.v = v3.add(v3.scale(car.velocity, 0.75 + 0.2 * r()), out(away));
    part.w = [(r() - 0.5) * hard * 0.9, (r() - 0.5) * hard * 0.7, (r() - 0.5) * hard * 0.9];
    part.still = 0;
    this.tell(name, 'off', car, hard, part.p, part.v);
  }

  /** Where a part that still hangs on the car is. */
  private hung(name: Panel, body: Mat4): Mat4 {
    const part = this.all[name];
    if (part.state === 'fixed') return body;
    const way = WAYS[name];
    const held = way.sided ? part.held : 1;
    const pivot: Vec3 = [way.pivot[0] * held, way.pivot[1], way.pivot[2]];
    let q = quat.axisAngle(way.axis, part.angle * held);
    // A bumper that hangs by one end is drawn back by the road, and shakes.
    if (name.endsWith('bumper')) q = quat.mul(quat.axisAngle([0, 1, 0], -held * Math.sign(way.pivot[2]) * 0.35 * part.angle + 0.012 * this.flutter), q);
    const away = v3.sub(pivot, spinOf(q, pivot));
    // The bolts have let go, too: it sits a finger lower than it should.
    const lower: Vec3 = way.keeps ? [0, 0, 0] : [0, -0.02, 0];
    return mat4.mul(body, mat4.compose(v3.add(away, lower), q));
  }

  step(dt: number, car: Carrier, ground: (x: number, z: number) => number): void {
    if (dt <= 0 || this.whole) return;
    const speed = v3.len(car.velocity);
    this.flutter = clamp(this.flutter * Math.exp(-dt * 12) + (this.random() - 0.5) * smooth(2, 25, speed) * 2.2, -1, 1);
    for (const name of PANELS) {
      const part = this.all[name];
      if (part.state === 'loose') this.swing(name, part, dt, car, speed, ground);
      else if (part.state === 'off' && part.still < 0.4) this.tumble(name, part, dt, car, ground);
    }
  }

  private swing(name: Panel, part: Loose, dt: number, car: Carrier, speed: number, ground: (x: number, z: number) => number): void {
    const way = WAYS[name];
    const up = car.body[5]!;
    const { lo, hi } = SOLID[name];
    const long = way.sided ? hi[0]! - lo[0]! : Math.max(hi[0]! - lo[0]!, hi[2]! - lo[2]!, 0.12);
    let pull = (1.5 * G * up) / long;
    if (name === 'bonnet') {
      // Air gets under the front edge and lifts it; without wind it rests on its catch, a little open.
      pull = 40 * (0.045 + 0.07 * smooth(5, 30, speed) + 0.03 * this.flutter * smooth(4, 20, speed) - part.angle);
    } else if (name === 'lamps') pull *= -1;
    part.spin += (pull + this.flutter * 9 * smooth(3, 20, speed) - part.spin * (name === 'bonnet' ? 7 : 3.2)) * dt;
    part.angle += part.spin * dt;
    const [least, most] = name === 'lamps' ? [-way.most, 0] : [0, way.most];
    if (part.angle < least || part.angle > most) {
      part.angle = clamp(part.angle, least, most);
      part.spin *= -0.25;
    }
    if (!way.sided || !name.endsWith('bumper')) return;
    // Its free end reaches the road and is dragged along until the last bolt goes.
    const end = mat4.point(this.hung(name, car.body), [-part.held * 0.76, lo[1], (lo[2] + hi[2]) / 2]);
    const under = ground(end[0], end[2]) + 0.01 - end[1];
    if (under <= 0) return;
    const before = part.angle;
    part.angle = Math.max(part.angle - under / long, 0);
    if (part.spin > 0) part.spin *= -0.2;
    part.dragged += speed * dt;
    if (speed > 1.5 && this.random() < dt * 14) this.tell(name, 'drags', car, speed, end);
    if (part.dragged > 90 + 160 * (part.hurt % 1) || (speed > 6 && before - part.angle > 0.16)) this.off(name, car);
  }

  private tumble(name: Panel, part: Loose, dt: number, car: Carrier, ground: (x: number, z: number) => number): void {
    const { lo, hi } = SOLID[name];
    const half = v3.scale(v3.sub(hi, lo), 0.5);
    const { kg } = WAYS[name];
    const k = kg / 3;
    const inertia: Vec3 = [k * (half[1] ** 2 + half[2] ** 2), k * (half[0] ** 2 + half[2] ** 2), k * (half[0] ** 2 + half[1] ** 2)].map((i) => Math.max(i, kg * 0.002)) as Vec3;
    const back = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
    const ease = (w: Vec3): Vec3 => {
      // The answer of the body to a turning push, by way of its own axes.
      const own = spinOf(back(part.q), w);
      return spinOf(part.q, [own[0] / inertia[0], own[1] / inertia[1], own[2] / inertia[2]]);
    };
    const toCar = mat4.invert(car.body);
    const n = Math.min(Math.max(Math.round(dt / STEP), 1), 24);
    const h = dt / n;
    let landed = 0;
    for (let s = 0; s < n; s++) {
      part.v[1] -= G * h;
      const air = Math.exp(-h * 0.25);
      part.v = v3.scale(part.v, air);
      part.w = v3.scale(part.w, Math.exp(-h * 0.8));
      this.shoved(part, half, car, toCar);
      for (let c = 0; c < 8; c++) {
        const r = spinOf(part.q, [c & 1 ? half[0] : -half[0], c & 2 ? half[1] : -half[1], c & 4 ? half[2] : -half[2]]);
        const at = v3.add(part.p, r);
        const deep = ground(at[0], at[2]) - at[1];
        if (deep <= 0) continue;
        const v = v3.add(part.v, v3.cross(part.w, r));
        const give = (d: Vec3) => 1 / kg + v3.dot(v3.cross(ease(v3.cross(r, d)), r), d);
        const push = (j: Vec3) => {
          part.v = v3.add(part.v, v3.scale(j, 1 / kg));
          part.w = v3.add(part.w, ease(v3.cross(r, j)));
        };
        const into = -v[1];
        // Snow takes a blow without giving much back.
        const want = into > 0 ? into * (into > 1 ? 1.12 : 1) + Math.min(deep * 12, 0.5) : Math.min(deep * 12, 0.5) + into;
        if (into > 0) landed = Math.max(landed, into);
        if (want <= 0) continue;
        const j = want / give([0, 1, 0]);
        push([0, j, 0]);
        const glide = Math.hypot(v[0], v[2]);
        if (glide > 1e-4) {
          const d: Vec3 = [-v[0] / glide, 0, -v[2] / glide];
          push(v3.scale(d, Math.min(0.42 * j, glide / give(d))));
        }
      }
      part.p = v3.mad(part.p, part.v, h);
      const [a, b, c] = v3.scale(part.w, h / 2);
      const q = quat.mul([a, b, c, 0], part.q);
      const sum = part.q.map((x, i) => x + q[i]!) as Quat;
      const l = Math.hypot(...sum);
      part.q = sum.map((x) => x / l) as Quat;
    }
    if (landed > 1.5) this.tell(name, 'lands', car, landed, [...part.p], [...part.v]);
    part.still = v3.len(part.v) < 0.12 && v3.len(part.w) < 0.5 && landed > 0 ? part.still + dt : 0;
  }

  /** The car does not drive through what it has lost: it pushes it ahead or aside. */
  private shoved(part: Loose, half: Vec3, car: Carrier, toCar: Mat4): void {
    const p = mat4.point(toCar, part.p);
    const thick = Math.min(half[0], half[1], half[2]) + 0.03;
    const [x, z] = [SIDE + thick - Math.abs(p[0]), LONG + thick - Math.abs(p[2])];
    if (x <= 0 || z <= 0 || p[1] > 1.45 || p[1] < -0.2) return;
    const m = car.body;
    const side = x < z || Math.abs(p[2]) < 1.4;
    const c = side ? 0 : 8;
    const s = side ? Math.sign(p[0]) || 1 : Math.sign(p[2]);
    const out: Vec3 = [m[c]! * s, m[c + 1]! * s, m[c + 2]! * s];
    part.p = v3.mad(part.p, out, Math.min(side ? x : z, 0.02));
    const rel = v3.dot(v3.sub(part.v, car.velocity), out);
    if (rel < 0.4) part.v = v3.mad(part.v, out, 0.4 - rel);
    // From the nose it slides off to the side on which more of it lies.
    if (!side) part.v = v3.mad(part.v, [m[0]!, m[1]!, m[2]!], Math.sign(p[0] || 1) * 0.02);
  }

  /** Where each of them is drawn, in the order of PANELS. */
  places(body: Mat4): Mat4[] {
    return PANELS.map((name) => {
      const part = this.all[name];
      if (part.state !== 'off') return this.hung(name, body);
      const { lo, hi } = SOLID[name];
      const mid = v3.scale(v3.add(lo, hi), -0.5);
      return mat4.compose(v3.add(part.p, spinOf(part.q, mid)), part.q);
    });
  }
}
