import { circle, computeNormals, extrude, lathe, mat4, merge, MeshBuilder, quat, transform, v3, type Geometry, type Point, type Vec3 } from '../../src';

/*
 * Every part of the watch. The case is 1 unit in radius, y runs along the watch's axis towards the wearer,
 * x points to 3 o'clock and z to 6 o'clock.
 */
const TAU = Math.PI * 2;
const at = (g: Geometry, p: Vec3, turn = 0, axis: Vec3 = [0, 1, 0]) => transform(g, mat4.compose(p, quat.axisAngle(axis, turn), 1));
const polar = (r: number, a: number, x = 0, z = 0): Point => [x + r * Math.cos(a), z + r * Math.sin(a)];
const arc = (r: number, a: number, b: number, n: number): Point[] => Array.from({ length: n + 1 }, (_, i) => polar(r, a + ((b - a) * i) / n));
const ring = (profile: [number, number][], segments = 160) => lathe([...profile, profile[0]!], { segments });

/** Pitch radius and teeth of each wheel, and of the pinion it turns. Ratios are those of a 21,600-beat watch. */
export const TRAIN = {
  barrel: { teeth: 80, r: 0.32, at: [-0.26, -0.249] as Point },
  center: { teeth: 80, r: 0.3, pinion: 10, at: [0, 0] as Point },
  third: { teeth: 75, r: 0.25, pinion: 10, at: polar(0.3375, -0.35) },
  fourth: { teeth: 72, r: 0.22, pinion: 10, at: [0, 0] as Point },
  escape: { teeth: 20, r: 0.115, pinion: 8, at: [0, 0] as Point },
};
TRAIN.fourth.at = polar(0.25 + 0.25 / 7.5, 1.31, ...TRAIN.third.at);
TRAIN.escape.at = polar(0.22 + 0.22 / 9, 2.27, ...TRAIN.fourth.at);
export const BALANCE: Point = [0, 0.47];
export const FORK: Point = [(TRAIN.escape.at[0] + BALANCE[0]) / 2, (TRAIN.escape.at[1] + BALANCE[1]) / 2];

function toothed(teeth: number, r: number, height: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = (k: number) => ((i + k) / teeth) * TAU;
    out.push(polar(r - height * 0.55, a(-0.29)), polar(r, a(-0.24)), polar(r + height * 0.4, a(-0.1)), polar(r + height * 0.4, a(0.1)), polar(r, a(0.24)), polar(r - height * 0.55, a(0.29)));
  }
  return out;
}
/** Window between two spokes. */
function pane(inner: number, outer: number, a: number, b: number, spoke: number): Point[] {
  return [...arc(outer, a + spoke / outer, b - spoke / outer, 14), ...arc(inner, b - spoke / inner, a + spoke / inner, 6)];
}
export function wheel(teeth: number, r: number, spokes = 5, thick = 0.018): Geometry {
  const h = (TAU * r) / teeth * 0.8;
  const rim = r - h - 0.022;
  const holes = Array.from({ length: spokes }, (_, i) => pane(r * 0.24, rim, (i / spokes) * TAU, ((i + 1) / spokes) * TAU, 0.011));
  return at(extrude(toothed(teeth, r, h), { depth: thick, bevel: 0.002, holes }), [0, -thick / 2, 0]);
}
/** Steel axle with its pinion, turned from one piece. */
export function axle(teeth: number, r: number, from: number, to: number, pinionAt: number): Geometry {
  const p = 0.0085;
  return merge([
    at(extrude(toothed(teeth, r, (TAU * r) / teeth * 0.8), { depth: 0.05, bevel: 0.002 }), [0, pinionAt - 0.025, 0]),
    lathe([[0, from], [p * 0.6, from], [p, from + 0.01], [p * 1.6, from + 0.014], [p * 1.6, to - 0.014], [p, to - 0.01], [p * 0.6, to], [0, to]], { segments: 20 }),
  ]);
}
export function escapeWheel(): Geometry {
  const { teeth, r } = TRAIN.escape;
  const rim: Point[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = (k: number) => ((i + k) / teeth) * TAU;
    rim.push(polar(r * 0.78, a(0)), polar(r * 0.97, a(0.28)), polar(r, a(0.42)), polar(r * 0.985, a(0.5)), polar(r * 0.8, a(0.4)));
  }
  return at(extrude(rim, { depth: 0.014, bevel: 0.0015, holes: [0, 1, 2, 3].map((i) => pane(r * 0.24, r * 0.66, (i / 4) * TAU, ((i + 1) / 4) * TAU, 0.007)) }), [0, -0.007, 0]);
}
export function balance(): Geometry {
  const r = 0.2;
  const screws = Array.from({ length: 12 }, (_, i) => {
    const a = ((i + 0.5) / 12) * TAU;
    const g = lathe([[0, 0], [0.011, 0], [0.012, 0.002], [0.012, 0.012], [0.01, 0.014], [0, 0.014]], { segments: 14 });
    return at(at(g, [0, 0, 0], -Math.PI / 2, [0, 0, 1]), [Math.cos(a) * (r + 0.001), 0, Math.sin(a) * (r + 0.001)], -a);
  });
  return merge([
    at(extrude(circle(r, 96), { depth: 0.026, bevel: 0.003, holes: [0, 1].map((i) => pane(0.03, r - 0.022, i * Math.PI, (i + 1) * Math.PI, 0.012)) }), [0, -0.013, 0]),
    lathe([[0, -0.07], [0.006, -0.07], [0.012, -0.05], [0.012, 0.05], [0.006, 0.07], [0, 0.07]], { segments: 18 }),
    ...screws,
  ]);
}
/** Flat spiral spring of eleven turns. */
export function hairspring(): Geometry {
  const n = 620;
  const line = Array.from({ length: n }, (_, i) => { const t = i / (n - 1); return [0.018 + 0.098 * t, t * 11 * TAU] as const; });
  const w = 0.0011;
  return at(extrude([...line.map(([r, a]) => polar(r + w, a)), ...[...line].reverse().map(([r, a]) => polar(r - w, a))], { depth: 0.012 }), [0, 0, 0]);
}
export function fork(): Geometry {
  const l = Math.hypot(FORK[0] - BALANCE[0], FORK[1] - BALANCE[1]) - 0.018;
  const body: Point[] = [[l, -0.013], [l - 0.018, -0.004], [l - 0.018, 0.004], [l, 0.013], [l - 0.028, 0.014], [0.012, 0.012], [-0.028, 0.072], [-0.046, 0.066], [-0.022, 0], [-0.046, -0.066], [-0.028, -0.072], [0.012, -0.012], [l - 0.028, -0.014]];
  return extrude(body, { depth: 0.014, bevel: 0.0015 });
}

export const screw = (r: number): Geometry => {
  const s = r * 0.16;
  const a = Math.asin(s / r);
  const half = (from: number): Point[] => arc(r, from + a, from + Math.PI - a, 12);
  return merge([extrude(half(0), { depth: 0.02, bevel: 0.002 }), extrude(half(Math.PI), { depth: 0.02, bevel: 0.002 }), extrude(circle(r * 0.97, 24), { depth: 0.011 })]);
};
/** A ruby bearing: a polished ring with a dished oil sink. */
export const jewel = (r: number): Geometry => ring([[r * 0.2, 0.002], [r * 0.92, 0.002], [r, 0.006], [r, 0.012], [r * 0.93, 0.0155], [r * 0.7, 0.0155], [r * 0.45, 0.0125], [r * 0.2, 0.011]], 32);
/** The gold collar around it. */
export const setting = (r: number): Geometry => ring([[r, 0], [r * 1.42, 0], [r * 1.45, 0.005], [r * 1.36, 0.013], [r * 1.12, 0.013], [r, 0.008]], 40);

export function caseBody(): Geometry {
  const lug = (sx: number, sz: number) => {
    const side: Point[] = [[0.75, -0.18], [0.98, -0.2], [1.2, -0.235], [1.27, -0.21], [1.255, -0.13], [1.14, 0.0], [0.98, 0.085], [0.75, 0.104]];
    const g = extrude(side, { depth: 0.15, bevel: 0.016, smooth: 0.75 });
    // Profile lies in (z, y); thickness runs along x.
    const p = g.positions.slice();
    const n = g.normals.slice();
    const idx = g.indices.slice();
    for (let i = 0; i < p.length; i += 3) {
      const [a, b, c] = [p[i]!, p[i + 1]!, p[i + 2]!];
      p.set([sx * (0.5 + b), c, sz * a], i);
      const [u, v, w] = [n[i]!, n[i + 1]!, n[i + 2]!];
      n.set([sx * v, w, sz * u], i);
    }
    if (sx * sz < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2]!, idx[i + 1]!];
    return { positions: p, normals: n, uvs: g.uvs, indices: idx };
  };
  return merge([
    ring([[0.88, -0.2], [0.945, -0.2], [0.965, -0.192], [0.995, -0.15], [1.0, -0.135], [1.0, 0.085], [0.992, 0.1], [0.975, 0.112], [0.88, 0.112], [0.875, 0.1], [0.875, -0.19]]),
    lug(1, 1), lug(-1, 1), lug(1, -1), lug(-1, -1),
  ]);
}
export const bezel = (): Geometry => ring([[0.862, 0.112], [0.982, 0.112], [0.986, 0.118], [0.984, 0.13], [0.955, 0.176], [0.935, 0.194], [0.9, 0.2], [0.872, 0.198], [0.862, 0.19]], 200);
export const flange = (): Geometry => ring([[0.815, 0.078], [0.872, 0.078], [0.872, 0.182], [0.862, 0.184], [0.815, 0.092]], 200);
export function crown(): Geometry {
  const g = lathe([[0, 0], [0.05, 0], [0.05, 0.03], [0.098, 0.034], [0.108, 0.045], [0.108, 0.13], [0.098, 0.142], [0.06, 0.15], [0, 0.153]], {
    segments: 168, shape: (a, _y, i) => (i > 3 && i < 6 ? 1 - 0.055 * (0.5 + 0.5 * Math.cos(28 * a)) ** 2 : 1),
  });
  return at(at(g, [0, 0, 0], -Math.PI / 2, [0, 0, 1]), [0.985, -0.03, 0]);
}
export const crystal = (): Geometry => lathe([[0, 0.17], [0.84, 0.15], [0.866, 0.152], [0.87, 0.17], [0.866, 0.2], [0.85, 0.212], [0.7, 0.23], [0.45, 0.246], [0.2, 0.254], [0, 0.256]], { segments: 128 });

const HEART = 0.225;
export const dial = (): Geometry => at(extrude(circle(0.835, 160), { depth: 0.018, bevel: 0.002, holes: [circle(0.022, 20), circle(HEART, 72, ...BALANCE)] }), [0, 0.06, 0]);
/** Polished rim around the opening in the dial. */
export const heart = (): Geometry => at(ring([[HEART - 0.006, 0.055], [HEART + 0.014, 0.075], [HEART + 0.013, 0.083], [HEART + 0.004, 0.088], [HEART - 0.006, 0.08]], 120), [BALANCE[0], 0, BALANCE[1]]);
/**
 * A bar with a ridge along its back, so one flank catches the light while the other stays dark.
 * Stations run towards -z: [z, half width, height of the sides, height of the ridge].
 */
function ridged(stations: [number, number, number, number][]): Geometry {
  const m = new MeshBuilder();
  const flat = (...p: Vec3[]) => {
    const n = v3.norm(v3.cross(v3.sub(p[1]!, p[0]!), v3.sub(p[2]!, p[0]!)));
    const [a, b, c, d] = p.map((q) => m.vertex(q, n, q[0], q[2]));
    m.tri(a!, b!, c!);
    if (d !== undefined) m.tri(a!, c!, d);
  };
  const ends = [stations[0]!, stations[stations.length - 1]!];
  for (let i = 0; i + 1 < stations.length; i++) {
    const [z0, w0, s0, r0] = stations[i]!;
    const [z1, w1, s1, r1] = stations[i + 1]!;
    for (const k of [1, -1]) {
      const wall: Vec3[] = [[k * w0, 0, z0], [k * w1, 0, z1], [k * w1, s1, z1], [k * w0, s0, z0]];
      const roof: Vec3[] = [[k * w0, s0, z0], [k * w1, s1, z1], [0, r1, z1], [0, r0, z0]];
      flat(...(k > 0 ? wall : wall.reverse()));
      flat(...(k > 0 ? roof : roof.reverse()));
    }
    flat([-w0, 0, z0], [-w1, 0, z1], [w1, 0, z1], [w0, 0, z0]);
  }
  ends.forEach(([z, w, s, r], i) => {
    const e: Vec3[] = [[-w, 0, z], [w, 0, z], [w, s, z], [0, r, z], [-w, s, z]];
    if (i) e.reverse();
    flat(e[0]!, e[1]!, e[2]!, e[4]!);
    flat(e[4]!, e[2]!, e[3]!);
  });
  return m.build();
}
export function indices(): Geometry {
  const bar = (w: number, from: number, to: number) => {
    const c = 0.016;
    return ridged([[-from, w, 0.014, 0.014], [-from - c, w * 1.05, 0.022, 0.0262], [-to + c, w * 1.25, 0.022, 0.027], [-to, w * 1.25, 0.014, 0.014]]);
  };
  const parts: Geometry[] = [];
  for (let h = 0; h < 12; h++) {
    if (h === 6) continue;                        // the opening is there
    const a = -(h / 12) * TAU;
    if (h === 0) for (const s of [-1, 1]) parts.push(at(bar(0.0165, 0.57, 0.765), [0.0265 * s, 0.078, 0]));
    else parts.push(at(bar(0.0165, h % 3 ? 0.62 : 0.57, 0.765), [0, 0.078, 0], a));
  }
  // The maker's mark: a cut V.
  const v: Point[] = [[-0.052, -0.42], [-0.03, -0.42], [0, -0.362], [0.03, -0.42], [0.052, -0.42], [0.009, -0.335], [-0.009, -0.335]];
  return merge([...parts, at(extrude(v, { depth: 0.012, bevel: 0.003 }), [0, 0.078, 0])]);
}
/** Pointed blade on a round hub. Points to 12. */
const blade = (length: number, w: number, tail: number): Geometry => merge([
  ridged([[tail, w * 0.4, 0.007, 0.01], [-length * 0.3, w, 0.007, 0.021], [-length, 0.0012, 0.007, 0.008]]),
  extrude(circle(0.044, 40), { depth: 0.02, bevel: 0.004 }),
]);
export const hourHand = (): Geometry => at(blade(0.47, 0.05, 0.1), [0, 0.114, 0]);
export const minuteHand = (): Geometry => at(blade(0.72, 0.04, 0.13), [0, 0.138, 0]);
export const secondHand = (): Geometry => merge([
  at(extrude([[0.0022, -0.755], [0.0052, 0], [0.0052, 0.15], [-0.0052, 0.15], [-0.0022, -0.755]], { depth: 0.007, bevel: 0.001 }), [0, 0.164, 0]),
  at(extrude(circle(0.028, 40, 0, 0.17), { depth: 0.007, bevel: 0.001, holes: [circle(0.017, 28, 0, 0.17)] }), [0, 0.164, 0]),
  at(lathe([[0, 0], [0.024, 0], [0.024, 0.012], [0.018, 0.017], [0, 0.019]], { segments: 36 }), [0, 0.161, 0]),
]);

/** Bearings of the train, shared by plate and bridge. */
export const PIVOTS: Point[] = [TRAIN.barrel.at, TRAIN.center.at, TRAIN.third.at, TRAIN.fourth.at, TRAIN.escape.at];
export const plate = (): Geometry => at(extrude(circle(0.82, 160), { depth: 0.036, bevel: 0.004, holes: [circle(0.03, 24), circle(0.24, 72, ...BALANCE), ...[[-0.6, 0.3], [0.62, -0.38]].map(([x, z]) => circle(0.06, 28, x, z))] }), [0, 0.016, 0]);
/** Two bridges: one over the train, one over the barrel, with a curved gap between. */
export function bridges(): Geometry {
  const train: Point[] = [...arc(0.78, -0.95, 0.72, 30), polar(0.6, 0.82), polar(0.5, 1.03), polar(0.38, 1.16), [0.1, 0.24], [-0.06, 0.12], [-0.08, -0.05], [0.08, -0.2], [0.2, -0.42]];
  const barrel: Point[] = [...arc(0.78, 2.5, TAU - 1.02, 40), [0.14, -0.4], [0.03, -0.23], [-0.13, -0.08], [-0.12, 0.13], [-0.3, 0.25]];
  const o = { depth: 0.05, bevel: 0.0075, smooth: 0.5 };
  return merge([extrude(train, o), extrude(barrel, o)].map((g) => at(g, [0, -0.17, 0])));
}
/** Holds the outer end of the balance. */
export const cock = (): Geometry => at(extrude([
  ...arc(0.056, -1.25, 1.25, 14).map(([x, z]): Point => [x + BALANCE[0], z + BALANCE[1]]),
  [-0.09, 0.516], [-0.2, 0.535], [-0.3, 0.575], ...arc(0.78, 2.18, 2.42, 8), [-0.52, 0.42], [-0.4, 0.405], [-0.24, 0.408], [-0.09, 0.424],
], { depth: 0.04, bevel: 0.008, smooth: 0.8 }), [0, -0.17, 0]);
export const rotor = (): Geometry => merge([
  at(extrude([...arc(0.79, 0.02, Math.PI - 0.02, 60), [-0.12, 0], [-0.07, -0.05], [0.07, -0.05], [0.12, 0]], { depth: 0.014, bevel: 0.003, holes: [0, 1, 2].map((i) => pane(0.2, 0.6, 0.14 + i * 0.955, 0.14 + (i + 1) * 0.955, 0.03)) }), [0, -0.198, 0]),
  at(extrude([...arc(0.8, 0.03, Math.PI - 0.03, 60), ...arc(0.64, Math.PI - 0.03, 0.03, 50)], { depth: 0.024, bevel: 0.004 }), [0, -0.206, 0]),
  at(lathe([[0, 0], [0.06, 0], [0.066, 0.006], [0.066, 0.02], [0, 0.02]], { segments: 48 }), [0, -0.212, 0]),
]);
export const back = (): Geometry => ring([[0.8, -0.262], [0.9, -0.255], [0.935, -0.238], [0.94, -0.225], [0.94, -0.2], [0.82, -0.2], [0.795, -0.225]]);
export const backCrystal = (): Geometry => lathe([[0, -0.258], [0.79, -0.25], [0.8, -0.24], [0.79, -0.232], [0, -0.236]], { segments: 96 });
export { at };

/** One half of the strap: a padded band that leaves the lugs and bends away behind the wrist. `side` is 1 at 6 o'clock. */
export function strap(side: 1 | -1): Geometry {
  const path: Point[] = [[1.07, -0.1], [1.2, -0.095], [1.45, -0.13], [1.75, -0.27], [2.02, -0.53], [2.2, -0.88], [2.28, -1.3], [2.26, -1.8]];
  const at = (t: number): Point => {
    const x = t * (path.length - 1);
    const i = Math.min(path.length - 2, Math.floor(x));
    const u = x - i;
    const q = (k: number) => path[Math.max(0, Math.min(path.length - 1, k))]!;
    const f = (c: 0 | 1) => 0.5 * (2 * q(i)[c] + (q(i + 1)[c] - q(i - 1)[c]) * u + (2 * q(i - 1)[c] - 5 * q(i)[c] + 4 * q(i + 1)[c] - q(i + 2)[c]) * u * u + (3 * q(i)[c] - q(i - 1)[c] - 3 * q(i + 1)[c] + q(i + 2)[c]) * u ** 3);
    return [f(0), f(1)];
  };
  const [rows, cols] = [56, 40];
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let length = 0;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const [z, y] = at(t);
    const [a, b] = [at(Math.max(0, t - 0.01)), at(Math.min(1, t + 0.01))];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n: Point = [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
    if (i) length += Math.hypot(z - at((i - 1) / rows)[0], y - at((i - 1) / rows)[1]);
    const half = 0.485 - 0.07 * t;
    const thick = (0.062 - 0.022 * t) * Math.min(1, 0.35 + t * 14);
    for (let j = 0; j <= cols; j++) {
      const c = Math.cos((j / cols) * TAU);
      const s = Math.sin((j / cols) * TAU);
      const x = Math.sign(c) * Math.abs(c) ** 0.24;
      // Padded in the middle, thin at the edges.
      const h = Math.sign(s) * Math.abs(s) ** 0.45 * thick * (0.62 + 0.38 * (1 - x ** 4));
      positions.push(x * half * side, y + n[1] * h, (z + n[0] * h) * side);
      uvs.push(x, length);
    }
  }
  const w = cols + 1;
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) {
      const k = i * w + j;
      indices.push(k, k + w, k + w + 1, k, k + w + 1, k + 1);
    }
  const g = { positions: new Float32Array(positions), uvs: new Float32Array(uvs), indices: new Uint32Array(indices), normals: new Float32Array(positions.length) };
  g.normals = new Float32Array(computeNormals(g.positions, g.indices));
  // The seam's two copies of each point must agree.
  for (let i = 0; i <= rows; i++) for (let c = 0; c < 3; c++) g.normals[(i * w + cols) * 3 + c] = g.normals[i * w * 3 + c] = (g.normals[(i * w + cols) * 3 + c]! + g.normals[i * w * 3 + c]!) / 2;
  return g;
}
/** Pin between the lugs. */
export const bars = (): Geometry => merge([1, -1].map((s) => at(at(lathe([[0, -0.51], [0.022, -0.51], [0.022, 0.51], [0, 0.51]], { segments: 16 }), [0, 0, 0], Math.PI / 2, [0, 0, 1]), [0, -0.1, 1.11 * s])));
/** Slim bridge that holds the balance on the dial side, seen through the opening. */
export const heartBridge = (): Geometry => at(merge([
  extrude([[-0.27, 0.448], [-0.05, 0.455], [0, 0.432], [0.036, 0.455], [0.036, 0.485], [0, 0.508], [-0.05, 0.485], [-0.27, 0.492]], { depth: 0.018, bevel: 0.006, smooth: 0.9 }),
]), [0, 0.022, 0]);

export interface Pivot { x: number; z: number; r: number }
/** Drum that holds the mainspring, with teeth round its edge. */
export function barrel(): Geometry {
  const { teeth, r } = TRAIN.barrel;
  const h = (TAU * r) / teeth * 0.8;
  const drum = r - h - 0.012;
  return merge([
    at(extrude(toothed(teeth, r, h), { depth: 0.018, bevel: 0.002 }), [0, -0.039, 0]),
    ring([[0.05, -0.1], [drum - 0.006, -0.1], [drum, -0.094], [drum, -0.03], [0.05, -0.03]], 120),
    lathe([[0, -0.165], [0.02, -0.165], [0.03, -0.155], [0.03, -0.104], [0.052, -0.104], [0.052, 0.0], [0.02, 0.0], [0.02, 0.045], [0, 0.045]], { segments: 32 }),
  ]);
}
/** The two ruby stones on the fork that catch and release the escape wheel. */
export const pallets = (): Geometry => merge([1, -1].map((s) => extrude([[-0.058, 0.058 * s], [-0.036, 0.052 * s], [-0.03, 0.068 * s], [-0.052, 0.076 * s]], { depth: 0.015, bevel: 0.001 })));
