import { clamp, v3, type Vec3 } from '../math/vec';
import { fold, toHalf } from './damage';
import type { CarModel } from './vehicle';
import { OF, WORKS } from './works';

/** Kinds of the parts of a tyre, as car.wgsl knows them: the smooth rubber, a block of the tread, a stud. */
const [RUBBER, KNOB, STUD] = [7, 15, 16] as const;
/** What is kept of the wheels as the model has them: the metal of the rims. */
const KEPT = new Set([5, 6]);
const STRIDE = 5;
/** Blocks round the wheel, each pitch a little longer or shorter than the last, or the tyre would sing. */
const PITCHES = 54;
/** How far the grooves go in, metres. */
export const GROOVE = 0.0088;
/** The rubber between and below the blocks, from the middle of the tread down the side and in under the rim: place across, radius, how much light gets there. */
const SKIN: [x: number, r: number, shade: number][] = [
  [0, 0.2885, 0.30], [0.05, 0.2884, 0.30], [0.094, 0.2874, 0.32], [0.1045, 0.2850, 0.42], [0.1108, 0.2806, 0.62], [0.1158, 0.2738, 0.85],
  // The side bulges, with a rib that keeps kerbs from the rim.
  [0.1190, 0.2655, 1], [0.1202, 0.2570, 1], [0.1192, 0.2490, 1], [0.1188, 0.2468, 0.95], [0.1206, 0.2452, 1], [0.1204, 0.2432, 1], [0.1160, 0.2410, 0.85], [0.1120, 0.2380, 0.7],
  [0.1085, 0.2374, 0.6], [0.1045, 0.2210, 0.4], [0.0985, 0.2132, 0.3],
];
/** What wears on the road: how high the tops of the blocks stand at a place across. */
const CROWN: [number, number][] = [[0, 0.2974], [0.075, 0.2972], [0.098, 0.2962], [0.1065, 0.2934], [0.1132, 0.2880], [0.1178, 0.2800]];
const lineAt = (l: readonly (readonly number[])[], x: number, k: number): number => {
  const found = l.findIndex((p) => p[0]! >= x);
  const i = found < 0 ? l.length - 1 : Math.max(found, 1);
  const [a, b] = [l[i - 1]!, l[i]!];
  return a[k]! + (b[k]! - a[k]!) * clamp((x - a[0]!) / (b[0]! - a[0]!));
};
const crown = (x: number): number => lineAt(CROWN, Math.abs(x), 1);
/** Only as far as the shoulder: the side turns in again below it. */
const floor = (x: number): number => lineAt(SKIN.slice(0, 7), Math.abs(x), 1) - 0.0006;

/** One row of blocks: from where to where across, how much of its pitch it fills, how far it lags behind the row before it. */
interface Row { across: number[]; fills: number; lags: number; studs: (n: number) => boolean }
const ROWS: Row[] = [
  { across: [0.0035, 0.029], fills: 0.76, lags: 0, studs: (n) => n % 4 === 1 },
  { across: [0.0345, 0.0665], fills: 0.72, lags: 0.42, studs: (n) => n % 2 === 0 },
  { across: [0.0725, 0.098, 0.1065, 0.1132, 0.1178], fills: 0.68, lags: 0.95, studs: () => true },
];
/** How much a block leans back for each metre outwards: the arrow of the tread points the way it rolls. */
const lean = (x: number): number => 0.62 * x - 1.9 * x * x;

/** The tread of a studded winter tyre as it is cut: blocks in arrows, with grooves between them down to the skin, and a steel stud here and there. */
export function withTyres<M extends CarModel>(m: M): M & { wheels: { indices: Uint32Array<ArrayBuffer>; groups: [number, number] } } {
  const v: number[] = [];
  const first = m.vertices.length / STRIDE;
  const groups: [number, number] = [0, 0];
  const out: number[] = [];
  const from = [m.groups[0]! + m.groups[1]! + m.groups[2]!, m.groups[0]! + m.groups[1]! + m.groups[2]! + m.groups[3]!];
  for (let wheel = 0; wheel < 2; wheel++) {
    const part = 3 + wheel;
    const was = out.length;
    // The rims stay as they are. The black lids behind their spokes go: a brake stands there.
    for (let t = from[wheel]!; t < from[wheel]! + m.groups[part]!; t += 3)
      if (KEPT.has(m.vertices[m.indices[t]! * STRIDE + 4]! & 255)) out.push(m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!);
    const corner = (p: Vec3, n: Vec3, kind: number, shade: number, a = 0, b = 0): number => {
      // The lowest millimetre of a wheel lies just outside the box that places are counted in.
      const q = [0, 1, 2].map((i) => Math.round(clamp((p[i]! - m.lo[i]!) / m.size[i]!) * 65535)) as Vec3;
      v.push((q[0] | (q[1] << 16)) >>> 0, (q[2] | (Math.round(clamp(shade) * 65535) << 16)) >>> 0, fold(n), (toHalf(a) | (toHalf(b) << 16)) >>> 0, kind | (part << 8));
      return first + v.length / STRIDE - 1;
    };
    skin(corner, out);
    brake(corner, out, wheel ? -1 : 1);
    tread(corner, out);
    groups[wheel] = out.length - was;
  }
  const vertices = new Uint32Array(m.vertices.length + v.length);
  vertices.set(m.vertices);
  vertices.set(v, m.vertices.length);
  return { ...m, vertices, wheels: { indices: Uint32Array.from(out), groups } };
}
type Corner = (p: Vec3, n: Vec3, kind: number, shade: number, a?: number, b?: number) => number;

const round = (x: number, r: number, a: number): Vec3 => [x, r * Math.cos(a), r * Math.sin(a)];

function skin(corner: Corner, out: number[]): void {
  const AROUND = 72;
  const line = [...SKIN.slice(1).reverse().map(([x, r, s]) => [-x, r, s]), ...SKIN] as [number, number, number][];
  const rows = line.map(([x, r, s], i) => {
    const [a, b] = [line[Math.max(i - 1, 0)]!, line[Math.min(i + 1, line.length - 1)]!];
    // Outwards from the line, which runs from the left side over the tread to the right.
    const n = v3.norm([a[1] - b[1], b[0] - a[0], 0]);
    return Array.from({ length: AROUND }, (_, k) => {
      const t = (k / AROUND) * 2 * Math.PI;
      return corner(round(x, r, t), [n[0], n[1] * Math.cos(t), n[1] * Math.sin(t)], RUBBER, s);
    });
  });
  for (let i = 0; i + 1 < rows.length; i++)
    for (let k = 0; k < AROUND; k++) {
      const l = (k + 1) % AROUND;
      const [a, b, c, d] = [rows[i]![k]!, rows[i]![l]!, rows[i + 1]![k]!, rows[i + 1]![l]!];
      out.push(a, b, d, a, d, c);
    }
}

/** The disc of the brake on its hub, and the plate that keeps stones off it. `side`: which way the spokes are. */
function brake(corner: Corner, out: number[], side: number): void {
  const AROUND = 40;
  // Place across, radius, what it is of, light: from the middle of the hub over the disc to the back.
  const line: [number, number, keyof typeof OF, number][][] = [
    [[0.050, 0, 'steel', 0.5], [0.050, 0.066, 'steel', 0.5], [0.014, 0.072, 'steel', 0.3]],
    [[0.014, 0.072, 'disc', 0.55], [0.014, 0.146, 'disc', 0.8]],
    [[0.014, 0.146, 'steel', 0.6], [-0.012, 0.146, 'steel', 0.4]],
    [[-0.012, 0.146, 'disc', 0.4], [-0.012, 0.080, 'disc', 0.3]],
    [[-0.030, 0.152, 'rubber', 0.4], [-0.040, 0.130, 'steel', 0.45], [-0.044, 0, 'steel', 0.5]],
  ];
  for (const l of line)
    for (let i = 0; i + 1 < l.length; i++) {
      const [a, b] = [l[i]!, l[i + 1]!];
      const n = v3.norm([(b[1] - a[1]) * side, a[0] - b[0], 0]);
      const row = ([x, r, of, s]: [number, number, keyof typeof OF, number]) => Array.from({ length: AROUND }, (_, k) => {
        const t = (k / AROUND) * 2 * Math.PI;
        return corner(round(x * side, r, t), [n[0], n[1] * Math.cos(t), n[1] * Math.sin(t)], WORKS, s, OF[of], r * 10);
      });
      const [p, q] = [row(a), row(b)];
      for (let k = 0; k < AROUND; k++) {
        const j = (k + 1) % AROUND;
        out.push(...(side > 0 ? [p[k]!, q[k]!, q[j]!, p[k]!, q[j]!, p[j]!] : [p[k]!, q[j]!, q[k]!, p[k]!, p[j]!, q[j]!]));
      }
    }
}

function tread(corner: Corner, out: number[]): void {
  // Three lengths of pitch in no order that the ear could find.
  const lengths = Array.from({ length: PITCHES }, (_, i) => [0.92, 1, 1.09][(i * i * 7 + i * 3 + (i >> 2)) % 3]!);
  const all = lengths.reduce((a, b) => a + b, 0);
  let at = 0;
  lengths.forEach((l, i) => {
    const wide = (l / all) * 2 * Math.PI;
    for (const side of [-1, 1])
      ROWS.forEach((row, j) => {
        // The two halves are set off against each other by half a block.
        const start = at + wide * (row.lags + (side > 0 ? 0.5 : 0));
        block(corner, out, row.across.map((x) => x * side), start, wide * row.fills, i * 2 + +(side > 0) + j * 5, row.studs(i + +(side > 0)));
      });
    at += wide;
  });
}

/** One block, along its stations across: flat on top, with a narrow worn edge and steep sides. */
function block(corner: Corner, out: number[], across: number[], start: number, wide: number, n: number, studded: boolean): void {
  const R = 0.297;
  const BEVEL = 0.0009;
  const side = Math.sign(across[0]!);
  const last = across.length - 1;
  const shoulder = last > 1;
  // Where its edge is: `e` 0 the leading one, 1 the trailing one, `h` how far down, 0 top, 1 bevel, 2 skin.
  const angle = (x: number, e: number, h: number): number => {
    const inset = (h === 0 ? BEVEL : h === 2 ? -0.0011 : 0) / R;
    // Out on the shoulder it runs straight round.
    return start + lean(Math.min(Math.abs(x), 0.1)) / R + (e ? wide - inset : inset);
  };
  const place = (i: number, e: number, h: number): Vec3 => {
    const x = across[i]!;
    const inset = (h === 0 ? BEVEL : h === 2 ? -0.0009 : 0) * side;
    // At its two ends it is drawn in as well, but for the lower end of a shoulder, which runs out into the side.
    const to = x + (i === 0 ? inset : i === last && !shoulder ? -inset : 0);
    const top = crown(to);
    const deep = h === 0 ? 0 : h === 1 ? BEVEL * 0.8 : top - floor(to);
    const fades = shoulder && i === last ? 0.35 : 1;
    return round(to, top - deep * (h === 1 ? fades : 1), angle(to, e, h));
  };
  const light = (h: number) => (h === 2 ? 0.30 : h === 1 ? 0.93 : 1);
  // Four corners in order round the outside, with one normal for all: rubber is cut sharp.
  const face = (p: [Vec3, Vec3, Vec3, Vec3], shade: [number, number, number, number], uv: [number, number][] = [[0, 0], [0, 0], [0, 0], [0, 0]]) => {
    let f = v3.norm(v3.cross(v3.sub(p[2], p[0]), v3.sub(p[3], p[1])));
    const mid = v3.scale(p.reduce((a, b) => v3.add(a, b)), 0.25);
    const core = round((across[0]! + across[last]!) / 2, 0.283, start + lean(Math.abs(across[0]! + across[last]!) / 2) / R + wide / 2);
    const flip = v3.dot(f, v3.sub(mid, core)) < 0;
    if (flip) f = v3.scale(f, -1);
    const ids = p.map((q, i) => corner(q, f, KNOB, shade[i]!, uv[i]![0], uv[i]![1]));
    const [a, b, c, d] = ids as [number, number, number, number];
    out.push(...(flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d]));
  };
  const long = wide * R * 100;
  for (let i = 0; i < last; i++) {
    const [x0, x1] = [Math.abs(across[i]!) * 100, Math.abs(across[i + 1]!) * 100];
    face([place(i, 0, 0), place(i + 1, 0, 0), place(i + 1, 1, 0), place(i, 1, 0)], [1, 1, 1, 1], [[x0, 0], [x1, 0], [x1, long], [x0, long]]);
    for (const e of [0, 1])
      for (const h of [0, 1]) face([place(i, e, h), place(i + 1, e, h), place(i + 1, e, h + 1), place(i, e, h + 1)], [light(h), light(h), light(h + 1), light(h + 1)]);
  }
  for (const i of [0, last]) for (const h of [0, 1]) face([place(i, 0, h), place(i, 1, h), place(i, 1, h + 1), place(i, 0, h + 1)], [light(h), light(h), light(h + 1), light(h + 1)]);
  if (!studded) return;
  // A stud: a pin of hard metal in a cup, standing out by a millimetre and a half.
  const x = side * (Math.abs(across[0]!) + (Math.abs(across[1]!) - Math.abs(across[0]!)) * (0.3 + 0.4 * ((n * 0.618) % 1)));
  const a = angle(x, 0, 1) + wide * (0.3 + 0.4 * ((n * 0.382) % 1));
  const r = crown(x);
  const ring = (wide_: number, high: number) => Array.from({ length: 6 }, (_, k) => round(x + wide_ * Math.cos((k * Math.PI) / 3), r + high, a + (wide_ * Math.sin((k * Math.PI) / 3)) / R));
  const up: Vec3 = [0, Math.cos(a), Math.sin(a)];
  const [foot, head] = [ring(0.0033, -0.0004), ring(0.0021, 0.0015)];
  const top = head.map((p) => corner(p, up, STUD, 1));
  for (let k = 1; k < 5; k++) out.push(top[0]!, top[k + 1]!, top[k]!);
  for (let k = 0; k < 6; k++) {
    const l = (k + 1) % 6;
    const t = ((k + 0.5) * Math.PI) / 3;
    const f = v3.norm([Math.cos(t), -Math.sin(a) * Math.sin(t) + up[1] * 0.6, Math.cos(a) * Math.sin(t) + up[2] * 0.6]);
    const ids = [foot[k]!, foot[l]!, head[l]!, head[k]!].map((p, i) => corner(p, f, STUD, i < 2 ? 0.75 : 1));
    out.push(ids[0]!, ids[2]!, ids[1]!, ids[0]!, ids[3]!, ids[2]!);
  }
}
