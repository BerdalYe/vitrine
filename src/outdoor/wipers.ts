import { v3, type Vec3 } from '../math/vec';
import type { CabinModel, Wipe } from './cabin';
import { fold, toHalf } from './damage';
import type { Version } from './lighter';
import { KIND } from './pieces';
import type { CarModel } from './vehicle';

/** The names of both, the driver's first, and their numbers among the cabin's moving pieces. */
export const WIPERS = ['wiperL', 'wiperR'] as const;
/** How far the wipers swing, radians. */
export const WIDEST = 1.78;
/** Where the arm holds the blade, and from where to where the rubber goes, metres from the hub. */
const HOLD = 0.30, FROM = 0.075, TO = 0.525;
/** The arm goes up and down from its hinge on. */
const HINGE = 0.052;
/** Angles for which it is known how the glass lies below. */
const STEPS = 32;

/** What cabin.wgsl knows its stuffs by. */
const STUFF = { plastic: 1, alu: 4, rubber: 7 } as const;
type Stuff = keyof typeof STUFF;

/** How a blade lies on the curved glass at one angle: its height at the hold, its slope and its bend along the blade. */
export type Lie = [height: number, slope: number, bend: number];

/** Height of the windscreen above the plane that the hubs turn in, for any place on it. */
function glassOf(car: CarModel, hub: Vec3, up: Vec3, out: Vec3): (x: number, s: number) => number | null {
  const [W, H, STEP] = [61, 29, 0.025];
  const grid = new Float32Array(W * H).fill(-9);
  const v = car.vertices;
  const place = (i: number): Vec3 => {
    const p = [v[i * 5]! & 0xffff, v[i * 5]! >>> 16, v[i * 5 + 1]! & 0xffff].map((q, k) => car.lo[k]! + (q / 65535) * car.size[k]!) as Vec3;
    const d = v3.sub(p, hub);
    return [p[0], v3.dot(d, up), v3.dot(d, out)];
  };
  for (let t = 0; t < car.indices.length; t += 3) {
    const [i, j, k] = [car.indices[t]!, car.indices[t + 1]!, car.indices[t + 2]!];
    if ((v[i * 5 + 4]! & 255) !== KIND.glass) continue;
    const [a, b, c] = [place(i), place(j), place(k)];
    if ([a, b, c].some((p) => Math.abs(p[2]) > 0.14 || p[1] < -0.1 || p[1] > 0.8)) continue;
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 1e-10) continue;
    const cells = (n: 0 | 1, first: number, most: number) => [
      Math.max(0, Math.ceil((Math.min(a[n], b[n], c[n]) - first) / STEP - 1e-6)), Math.min(most - 1, Math.floor((Math.max(a[n], b[n], c[n]) - first) / STEP + 1e-6)),
    ] as const;
    const [x0, x1] = cells(0, -0.75, W);
    const [y0, y1] = cells(1, -0.05, H);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const [px, py] = [x * STEP - 0.75 - a[0], y * STEP - 0.05 - a[1]];
        const s = (px * (c[1] - a[1]) - (c[0] - a[0]) * py) / area;
        const q = ((b[0] - a[0]) * py - px * (b[1] - a[1])) / area;
        if (s < -1e-4 || q < -1e-4 || s + q > 1.0001) continue;
        grid[y * W + x] = Math.max(grid[y * W + x]!, a[2] + s * (b[2] - a[2]) + q * (c[2] - a[2]));
      }
  }
  return (x, s) => {
    const [fx, fy] = [(x + 0.75) / STEP, (s + 0.05) / STEP];
    const [i, j] = [Math.floor(fx), Math.floor(fy)];
    if (i < 0 || j < 0 || i >= W - 1 || j >= H - 1) return null;
    const q = [grid[j * W + i]!, grid[j * W + i + 1]!, grid[(j + 1) * W + i]!, grid[(j + 1) * W + i + 1]!] as const;
    if (Math.min(...q) < -8) return null;
    const [tx, ty] = [fx - i, fy - j];
    return (q[0] * (1 - tx) + q[1] * tx) * (1 - ty) + (q[2] * (1 - tx) + q[3] * tx) * ty;
  };
}

/** The curve of the second degree that goes nearest to all points. */
function curve(points: readonly [number, number][]): Lie {
  const m = [0, 1, 2].map((r) => [0, 1, 2].map((c) => points.reduce((s, [x]) => s + x ** (r + c), 0)).concat(points.reduce((s, [x, y]) => s + y * x ** r, 0)));
  for (let i = 0; i < 3; i++)
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const k = m[r]![i]! / m[i]![i]!;
      for (let c = i; c < 4; c++) m[r]![c]! -= k * m[i]![c]!;
    }
  return m.map((row, i) => row[3]! / row[i]!) as Lie;
}

/** How a blade lies when it stands at this angle. */
export function lieAt(table: Float32Array, angle: number): Lie {
  const f = (Math.min(Math.max(angle, 0), WIDEST) / WIDEST) * STEPS;
  const i = Math.min(Math.floor(f), STEPS - 1);
  return [0, 1, 2].map((k) => table[i * 3 + k]! + (table[i * 3 + 3 + k]! - table[i * 3 + k]!) * (f - i)) as Lie;
}

/**
 * New wipers in place of the plain bars of the model: an arm on a hinge with its spring, a bow that holds the blade by claws, and
 * a rubber lip. Everything lies along the lower edge; cabin.wgsl swings it and presses it onto the glass. `uv` of a corner says
 * how far from the hub it is (below nought for what belongs to the arm) and how much it leans when the lip is dragged along.
 */
export function withWipers(m: CabinModel, car: CarModel, lighter: readonly Version[] = []): { model: CabinModel; lighter: Version[] } {
  const v: number[] = [];
  const at: number[] = [];
  const first = m.vertices.length / 5;
  const lies = WIPERS.map((name) => {
    const [hub, out] = m.pivots[name]!;
    const part = m.parts.indexOf(name);
    const up: Vec3 = [0, -out[2], out[1]];
    // Outside, under the whole sky, a little from the snow below.
    const light = (196 | (48 << 16) | ((-38 & 255) << 24)) >>> 0;
    const corner = (r: number, side: number, high: number, n: Vec3, stuff: Stuff, blade: boolean, leans: number): number => {
      const p = v3.mad(v3.mad(v3.add(hub, [r, 0, 0]), up, side), out, high);
      const q = p.map((x, k) => Math.min(65535, Math.max(0, Math.round(((x - m.lo[k]!) / m.size[k]!) * 65535)))) as Vec3;
      const w = v3.norm(v3.add([n[0], 0, 0], v3.add(v3.scale(up, n[1]), v3.scale(out, n[2]))));
      v.push((q[0] | (q[1] << 16)) >>> 0, (q[2] | (STUFF[stuff] << 16) | (part << 24)) >>> 0, fold(w), (toHalf(blade ? Math.max(r, 1e-3) : -Math.max(r, 1e-3)) | (toHalf(leans) << 16)) >>> 0, light);
      return first + v.length / 5 - 1;
    };
    /** A bar along the wiper: at each place its middle to the side and upwards, half its width, and its lower and upper edge. */
    const bar = (stuff: Stuff, blade: boolean, rows: readonly { r: number; side?: number; half: number; lo: number; hi: number; leans?: number }[], closed = true) => {
      const faces: [n: Vec3, a: [number, number], b: [number, number]][] = [
        [[0, 0, 1], [-1, 1], [1, 1]], [[0, 0, -1], [1, 0], [-1, 0]], [[0, 1, 0], [1, 1], [1, 0]], [[0, -1, 0], [-1, 0], [-1, 1]],
      ];
      for (const [n, a, b] of faces) {
        const ids = rows.map((q, i) => {
          // Leaning with the bar where it rises and falls.
          const [p, o] = [rows[Math.max(i - 1, 0)]!, rows[Math.min(i + 1, rows.length - 1)]!];
          const slope = n[2] ? ((n[2] > 0 ? o.hi - p.hi : o.lo - p.lo) / Math.max(o.r - p.r, 1e-4)) * n[2] : 0;
          return [a, b].map(([x, y]) => corner(q.r, (q.side ?? 0) + x * q.half, y ? q.hi : q.lo, [-slope, n[1], n[2]], stuff, blade, y ? 0 : q.leans ?? 0));
        });
        for (let i = 0; i + 1 < ids.length; i++) {
          const [p, q, s, t] = [ids[i]![0]!, ids[i]![1]!, ids[i + 1]![0]!, ids[i + 1]![1]!];
          at.push(p, q, s, q, t, s);
        }
      }
      if (!closed) return;
      for (const [q, n] of [[rows[0]!, -1], [rows.at(-1)!, 1]] as const) {
        const [a, b, c, d] = ([[-1, 0], [1, 0], [1, 1], [-1, 1]] as const).map(([x, y]) => corner(q.r, (q.side ?? 0) + x * q.half, y ? q.hi : q.lo, [n, 0, 0], stuff, blade, y ? 0 : q.leans ?? 0)) as [number, number, number, number];
        at.push(...(n > 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
      }
    };
    /** A round thing standing on the glass: radius and height from below upwards. */
    const post = (r: number, rings: readonly [number, number][], stuff: Stuff) => {
      const N = 18;
      const ids = rings.map(([q, h], i) => Array.from({ length: N }, (_, k) => {
        const [c, s] = [Math.cos((k / N) * 2 * Math.PI), Math.sin((k / N) * 2 * Math.PI)];
        const [a, b] = [rings[Math.max(i - 1, 0)]!, rings[Math.min(i + 1, rings.length - 1)]!];
        const [dr, dh] = [b[0] - a[0], b[1] - a[1]];
        return corner(r + c * q, s * q, h, [c * dh, s * dh, -dr], stuff, false, 0);
      }));
      for (let i = 0; i + 1 < ids.length; i++) for (let k = 0; k < N; k++) {
        const [p, q, s, t] = [ids[i]![k]!, ids[i]![(k + 1) % N]!, ids[i + 1]![k]!, ids[i + 1]![(k + 1) % N]!];
        at.push(p, q, s, q, t, s);
      }
    };
    // Heights are above the lower edge of the hub for the arm, and above the glass for the blade.
    post(0, [[0.0125, -0.010], [0.0125, 0.002], [0.0110, 0.006], [0.0085, 0.012], [0.0055, 0.0148], [0, 0.0155]], 'plastic');
    // Its head, with the hinge pin across the end of it.
    bar('plastic', false, [{ r: 0.004, half: 0.0088, lo: 0.002, hi: 0.0105 }, { r: 0.024, half: 0.0084, lo: 0.002, hi: 0.0135 }, { r: HINGE - 0.004, half: 0.0076, lo: 0.003, hi: 0.0145 }, { r: HINGE + 0.004, half: 0.0074, lo: 0.005, hi: 0.0125 }]);
    bar('alu', false, [{ r: HINGE - 0.0022, half: 0.0096, lo: 0.0070, hi: 0.0114 }, { r: HINGE + 0.0022, half: 0.0096, lo: 0.0070, hi: 0.0114 }]);
    // The arm: a sheet folded over, tapering, with the spring that pulls it down in its hollow.
    const arm = [0, 0.12, 0.3, 0.5, 0.7, 0.86, 1].map((t) => ({ r: HINGE + (HOLD - 0.012 - HINGE) * t, half: 0.0072 - 0.0036 * t, lo: 0.0072 + 0.0098 * t, hi: 0.0132 + 0.0076 * t }));
    bar('plastic', false, arm);
    const coils = 12;
    bar('rubber', false, Array.from({ length: coils * 2 + 1 }, (_, i) => ({ r: HINGE + 0.006 + 0.052 * (i / (coils * 2)), half: i % 2 ? 0.0024 : 0.0016, lo: 0.0036 + (i % 2 ? 0 : 0.0005) + 0.0020 * (i / (coils * 2)), hi: 0.0082 + 0.0020 * (i / (coils * 2)) })), false);
    // The hook that the bow hangs in.
    bar('plastic', false, [{ r: HOLD - 0.016, half: 0.0038, lo: 0.0140, hi: 0.0212 }, { r: HOLD, half: 0.0042, lo: 0.0120, hi: 0.0216 }, { r: HOLD + 0.007, half: 0.0040, lo: 0.0120, hi: 0.0200 }, { r: HOLD + 0.010, half: 0.0034, lo: 0.0125, hi: 0.0165 }]);
    // One long bow, two short ones under its ends, and claws round the rubber under theirs.
    const bow = (middle: number, long: number, foot: number, rise: number, half: number, thick: number) =>
      bar('plastic', true, [-1, -0.94, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 0.94, 1].map((t) => ({ r: middle + long * t, half: half * (1 - 0.28 * t * t), lo: foot + rise * (1 - t * t), hi: foot + thick + rise * (1 - t * t) + 0.0006 * (1 - Math.abs(t)) })));
    const wide = (TO - FROM) / 2;
    bow(HOLD, wide * 0.60, 0.0094, 0.0046, 0.0036, 0.0026);
    for (const s of [-1, 1]) {
      const middle = HOLD + s * wide * 0.60;
      bow(middle, wide * 0.30, 0.0064, 0.0030, 0.0030, 0.0022);
      for (const c of [-1, 1]) {
        const r = middle + c * wide * 0.30;
        bar('plastic', true, [{ r: r - 0.0045, half: 0.0040, lo: 0.0036, hi: 0.0080 }, { r: r + 0.0045, half: 0.0040, lo: 0.0036, hi: 0.0080 }]);
      }
    }
    // The rubber: its back, and the lip that touches the glass.
    const along = Array.from({ length: 13 }, (_, i) => FROM + ((TO - FROM) * i) / 12);
    bar('rubber', true, along.map((r) => ({ r, half: 0.0031, lo: 0.0040, hi: 0.0066 })));
    bar('rubber', true, along.map((r) => ({ r, half: 0.0009, lo: 0.0002, hi: 0.0042, leans: 1 })));

    const glass = glassOf(car, hub, up, out);
    const table = new Float32Array((STEPS + 1) * 3);
    let last: Lie = [0, 0, 0];
    for (let i = 0; i <= STEPS; i++) {
      const a = (i / STEPS) * WIDEST;
      const points: [number, number][] = [];
      for (let r = FROM; r <= TO; r += 0.0125) {
        const h = glass(hub[0] + r * Math.cos(a), r * Math.sin(a));
        if (h !== null) points.push([r - HOLD, h]);
      }
      if (points.length > 12) last = curve(points);
      table.set(last, i * 3);
    }
    return table;
  });
  // The old bars go, from the lighter versions of the cabin too, and every one of them gets the new wipers whole.
  const old = new Set(WIPERS.map((n) => m.parts.indexOf(n)));
  const change = <I extends Uint32Array>(indices: I, groups: readonly number[]) => {
    const kept: number[] = [];
    for (let t = 0; t < groups[0]!; t += 3) if (!old.has(m.vertices[indices[t]! * 5 + 1]! >>> 24)) kept.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
    const inner = indices.subarray(groups[0]!);
    const all = new Uint32Array(kept.length + at.length + inner.length);
    all.set(kept);
    all.set(at, kept.length);
    all.set(inner, kept.length + at.length);
    return { indices: all, first: kept.length + at.length };
  };
  const vertices = new Uint32Array(m.vertices.length + v.length);
  vertices.set(m.vertices);
  vertices.set(v, m.vertices.length);
  const whole = change(m.indices, m.groups);
  return {
    model: { ...m, vertices, indices: whole.indices, groups: [whole.first, m.groups[1]], lies: [lies[0]!, lies[1]!] },
    lighter: lighter.map((l) => {
      const { indices, first } = change(l.indices, l.groups);
      return { ...l, indices, groups: [first, ...l.groups.slice(1)] };
    }),
  };
}

/** Seconds for one stroke at the slow and at the fast speed, and for a single sweep over ice. */
const SLOW = 0.64, FAST = 0.47, ICE = 0.62;
/** How much there has to be on the glass for a single sweep now and then, for the slow and for the fast speed; and when they give it up again. */
const MORE = [0.03, 0.44, 0.80], LESS = [0.015, 0.33, 0.66];

/** What the wipers have to do with. */
export interface Task {
  /** The key is turned, and how strong the battery is, 0..1. */
  on: boolean;
  power: number;
  /** How fast the glass fills up with snow, 0..1. */
  need: number;
  /** Snow that lies in their way, 0..1: it holds them back. */
  load: number;
  /** One sweep is asked for. */
  once?: boolean;
}

/** The motor of the wipers with its switch: single sweeps, slow or fast, as somebody would set it who looks through the glass. */
export class WiperMotor {
  /** 0 to 1 on the way out, to 2 on the way back, 2 at rest. */
  private way = 2;
  private rest = 1e4;
  /** Seconds since this sweep began, and from the one before it to this one. */
  private since = 1e4;
  private between = 1e4;
  private pace = 0;
  private stroke = ICE;
  private wet = 0;
  /** 0 off, 1 now and then, 2 slow, 3 fast. */
  setting = 0;

  step(dt: number, t: Task): Wipe {
    const need = t.on ? t.need : 0;
    while (this.setting < 3 && need > MORE[this.setting]!) this.setting++;
    while (this.setting > 0 && need < LESS[this.setting - 1]!) this.setting--;
    const { setting } = this;
    // Meltwater keeps the glass wet for a while.
    this.wet += ((need > 0.02 || t.load > 0.05 ? 1 : 0) - this.wet) * (1 - Math.exp(-dt / 5));
    this.since += dt;
    if (this.way >= 2) {
      this.rest += dt;
      const pause = 0.35 + 5.2 * Math.max(0, 1 - (need - LESS[0]!) / (MORE[1]! - LESS[0]!)) ** 1.5;
      if ((t.once && this.rest > 0.05) || setting > 1 || (setting === 1 && this.rest > pause)) this.begin(t.once && setting < 2 ? 0.6 : 0);
    } else {
      const full = (setting === 3 ? FAST : setting ? SLOW : ICE) * (1 + 0.35 * Math.min(1, t.load)) / (0.5 + 0.5 * Math.min(1, t.power));
      // It takes a moment to get going.
      this.pace += (1 - this.pace) * (1 - Math.exp(-dt / 0.05));
      this.stroke += (full - this.stroke) * (1 - Math.exp(-dt / 0.2));
      this.way += (dt / this.stroke) * this.pace;
      if (this.way >= 2) {
        this.way = 2;
        this.rest = 0;
        if (setting > 1) this.begin(1);
      }
    }
    return { now: this.way < 2 ? this.way * this.stroke : 2 * this.stroke + this.rest, every: this.between, stroke: this.stroke, dry: 1 - this.wet };
  }

  private begin(pace: number): void {
    this.way = 0;
    this.between = this.since;
    this.since = 0;
    this.pace = pace;
  }
}
