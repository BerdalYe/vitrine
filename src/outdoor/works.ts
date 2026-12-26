import { v3, type Vec3 } from '../math/vec';
import { fold, toHalf } from './damage';
import { WORKS_KIND } from './pieces';
import type { CarModel } from './vehicle';

/** What the shader makes of it: see WORKS in car.wgsl. */
export const OF = { steel: 0, cooler: 1, body: 2, rubber: 3, pipe: 4, disc: 5 } as const;
type Of = keyof typeof OF;
/** Kind of all of this, after the last one of the model itself. */
export const WORKS = WORKS_KIND;

interface Block { of: Of; lo: Vec3; hi: Vec3; shade: number }
/** One thickness for all of it, or one for each place on its way. */
interface Hose { of: Of; way: Vec3[]; r: number | number[]; shade: number }
/**
 * What is behind the bumpers: the model has nothing there, as nobody ever saw it. Everything stands clear of the skin in front of it,
 * so that a whole car shows it only through the openings in its bumper.
 */
const BLOCKS: Block[] = [
  // The cooler in its frame, with the smaller one for the turbo's air before it.
  { of: 'cooler', lo: [-0.36, 0.33, -1.888], hi: [0.36, 0.71, -1.874], shade: 0.42 },
  { of: 'steel', lo: [-0.385, 0.71, -1.90], hi: [0.385, 0.735, -1.872], shade: 0.5 },
  { of: 'steel', lo: [-0.385, 0.305, -1.90], hi: [0.385, 0.33, -1.872], shade: 0.4 },
  { of: 'steel', lo: [-0.385, 0.33, -1.90], hi: [-0.36, 0.71, -1.872], shade: 0.42 },
  { of: 'steel', lo: [0.36, 0.33, -1.90], hi: [0.385, 0.71, -1.872], shade: 0.42 },
  { of: 'cooler', lo: [-0.25, 0.345, -1.922], hi: [0.25, 0.425, -1.90], shade: 0.5 },
  { of: 'pipe', lo: [-0.285, 0.34, -1.925], hi: [-0.25, 0.43, -1.895], shade: 0.5 },
  { of: 'pipe', lo: [0.25, 0.34, -1.925], hi: [0.285, 0.43, -1.895], shade: 0.5 },
  // The beam that is there for this very moment, on the ends of the frame.
  { of: 'steel', lo: [-0.56, 0.47, -1.935], hi: [0.56, 0.525, -1.905], shade: 0.6 },
  { of: 'body', lo: [-0.53, 0.45, -1.905], hi: [-0.44, 0.545, -1.872], shade: 0.4 },
  { of: 'body', lo: [0.44, 0.45, -1.905], hi: [0.53, 0.545, -1.872], shade: 0.4 },
  { of: 'steel', lo: [-0.50, 0.255, -1.895], hi: [0.50, 0.285, -1.868], shade: 0.35 },
  // The lower end of the tail, in thinner paint than what is seen of it, and its beam.
  { of: 'body', lo: [-0.60, 0.38, 1.800], hi: [0.60, 0.565, 1.836], shade: 0.5 },
  { of: 'steel', lo: [-0.52, 0.425, 1.836], hi: [0.52, 0.475, 1.852], shade: 0.55 },
  { of: 'body', lo: [-0.50, 0.285, 1.720], hi: [0.50, 0.38, 1.768], shade: 0.35 },
  // The floor of the boot with the tub of the spare wheel, and the sheets either side of it up to the wheel arches.
  { of: 'body', lo: [-0.56, 0.372, 1.02], hi: [0.56, 0.384, 1.800], shade: 0.30 },
  { of: 'body', lo: [-0.575, 0.372, 1.50], hi: [-0.560, 0.62, 1.800], shade: 0.30 },
  { of: 'body', lo: [0.560, 0.372, 1.50], hi: [0.575, 0.62, 1.800], shade: 0.30 },
  // Below: the plate that saves the motor from stones, and what stiffens the floor.
  { of: 'pipe', lo: [-0.36, 0.126, -1.56], hi: [0.36, 0.136, -0.92], shade: 0.7 },
  { of: 'body', lo: [-0.52, 0.166, -0.86], hi: [-0.44, 0.196, 0.94], shade: 0.55 },
  { of: 'body', lo: [0.44, 0.166, -0.86], hi: [0.52, 0.196, 0.94], shade: 0.55 },
  { of: 'body', lo: [-0.44, 0.176, -0.42], hi: [0.44, 0.196, -0.34], shade: 0.5 },
  { of: 'body', lo: [-0.44, 0.176, 0.46], hi: [0.44, 0.196, 0.54], shade: 0.5 },
  // What shares the drive out between the rear wheels.
  { of: 'steel', lo: [-0.13, 0.132, 1.10], hi: [0.13, 0.175, 1.36], shade: 0.5 },
];
const HOSES: Hose[] = [
  { of: 'pipe', way: [[0.268, 0.41, -1.905], [0.33, 0.43, -1.905], [0.41, 0.44, -1.90], [0.47, 0.42, -1.875]], r: 0.019, shade: 0.45 },
  { of: 'pipe', way: [[-0.268, 0.41, -1.905], [-0.33, 0.43, -1.905], [-0.41, 0.44, -1.90], [-0.47, 0.42, -1.875]], r: 0.019, shade: 0.45 },
  { of: 'rubber', way: [[0.20, 0.735, -1.888], [0.27, 0.748, -1.89], [0.37, 0.735, -1.888], [0.43, 0.66, -1.878]], r: 0.013, shade: 0.4 },
  // Exhaust with its silencer, the shaft to the rear wheels, and a short one to each wheel.
  { of: 'steel', way: [[-0.12, 0.170, -0.94], [-0.12, 0.172, -0.6], [-0.12, 0.170, 0.02], [-0.12, 0.166, 0.05], [-0.12, 0.166, 0.40], [-0.12, 0.168, 0.44], [-0.12, 0.166, 0.8], [-0.19, 0.142, 1.02], [-0.19, 0.142, 1.38], [-0.12, 0.190, 1.56], [-0.02, 0.255, 1.68]], r: [0.026, 0.026, 0.026, 0.050, 0.050, 0.026, 0.026, 0.026, 0.026, 0.026, 0.026], shade: 0.6 },
  { of: 'pipe', way: [[0.06, 0.186, -0.92], [0.06, 0.184, 0], [0.04, 0.180, 0.9], [0.02, 0.164, 1.12]], r: 0.027, shade: 0.5 },
  ...[-1, 1].flatMap((s) => [-1.232, 1.245].map((z): Hose => ({
    of: 'steel', way: [[0.24 * s, 0.262, z], [0.29 * s, 0.264, z], [0.31 * s, 0.265, z], [0.56 * s, 0.284, z], [0.58 * s, 0.286, z], [0.64 * s, 0.292, z]], r: [0.045, 0.038, 0.014, 0.014, 0.036, 0.044], shade: 0.4,
  }))),
  { of: 'rubber', way: [[-0.52, 0.40, -1.885], [-0.40, 0.31, -1.905], [-0.22, 0.298, -1.905], [-0.05, 0.31, -1.89]], r: 0.009, shade: 0.4 },
];

/** The wires that heat the rear window: the model has them as bars a finger thick, and glass is where they belong. See wires() in cracked.wgsl. */
const heats = (m: CarModel, i: number): boolean => {
  const [a, b, kind] = [m.vertices[i * 5]!, m.vertices[i * 5 + 1]!, m.vertices[i * 5 + 4]!];
  const [x, y, z] = [a & 0xffff, a >>> 16, b & 0xffff].map((q, k) => m.lo[k]! + (q / 65535) * m.size[k]!) as Vec3;
  return (kind & 0xffff) === 3 && Math.abs(x) < 0.56 && y > 0.97 && y < 1.27 && z > 1.17 && z < 1.66;
};

/** The car with these things in it, as part of its body. */
export function withWorks<M extends CarModel>(m: M): M {
  const v: number[] = [];
  const at: number[] = [];
  const first = m.vertices.length / 5;
  const corner = (p: Vec3, n: Vec3, of: Of, along: number, shade: number): number => {
    const q = [0, 1, 2].map((i) => Math.round(((p[i]! - m.lo[i]!) / m.size[i]!) * 65535)) as Vec3;
    v.push((q[0] | (q[1] << 16)) >>> 0, (q[2] | (Math.round(shade * 65535) << 16)) >>> 0, fold(n), (toHalf(OF[of]) | (toHalf(along) << 16)) >>> 0, WORKS);
    return first + v.length / 5 - 1;
  };
  for (const { of, lo, hi, shade } of BLOCKS)
    for (let f = 0; f < 6; f++) {
      const [a, side] = [f >> 1, f & 1];
      const [b, c] = [(a + 1) % 3, (a + 2) % 3];
      const n: Vec3 = [0, 0, 0];
      n[a] = side ? 1 : -1;
      // Cut across its length, so that it can bend.
      const long = [b, c].map((i) => Math.max(1, Math.ceil((hi[i]! - lo[i]!) / 0.09)));
      const ids: number[][] = [];
      for (let j = 0; j <= long[1]!; j++) {
        ids.push([]);
        for (let i = 0; i <= long[0]!; i++) {
          const p: Vec3 = [0, 0, 0];
          p[a] = side ? hi[a]! : lo[a]!;
          p[b] = lo[b]! + ((hi[b]! - lo[b]!) * i) / long[0]!;
          p[c] = lo[c]! + ((hi[c]! - lo[c]!) * j) / long[1]!;
          ids[j]!.push(corner(p, n, of, i / long[0]!, shade));
        }
      }
      for (let j = 0; j < long[1]!; j++)
        for (let i = 0; i < long[0]!; i++) {
          const [p, q, r, s] = [ids[j]![i]!, ids[j]![i + 1]!, ids[j + 1]![i]!, ids[j + 1]![i + 1]!];
          at.push(...(side ? [p, q, s, p, s, r] : [p, s, q, p, r, s]));
        }
    }
  for (const { of, way, r, shade } of HOSES) {
    const AROUND = 9;
    const rows = way.map((p, i) => {
      const d = v3.norm(v3.sub(way[Math.min(i + 1, way.length - 1)]!, way[Math.max(i - 1, 0)]!));
      const a = v3.norm(v3.cross(d, Math.abs(d[2]) > 0.8 ? [0, 1, 0] : [0, 0, 1]));
      const b = v3.cross(d, a);
      return Array.from({ length: AROUND }, (_, k) => {
        const t = (k / AROUND) * 2 * Math.PI;
        const n = v3.add(v3.scale(a, Math.cos(t)), v3.scale(b, Math.sin(t)));
        return corner(v3.mad(p, n, typeof r === 'number' ? r : r[i]!), n, of, i / (way.length - 1), shade);
      });
    });
    for (let i = 0; i + 1 < rows.length; i++)
      for (let k = 0; k < AROUND; k++) {
        const [p, q, s, t] = [rows[i]![k]!, rows[i]![(k + 1) % AROUND]!, rows[i + 1]![k]!, rows[i + 1]![(k + 1) % AROUND]!];
        at.push(p, s, q, q, s, t);
      }
  }
  const kept: number[] = [];
  for (let t = 0; t < m.groups[0]!; t += 3) {
    const c = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
    if (!c.every((i) => heats(m, i))) kept.push(...c);
  }
  const body = kept.length + at.length;
  const vertices = new Uint32Array(m.vertices.length + v.length);
  vertices.set(m.vertices);
  vertices.set(v, m.vertices.length);
  const rest = m.indices.subarray(m.groups[0]!);
  const indices = new Uint32Array(body + rest.length);
  indices.set(kept);
  indices.set(at, kept.length);
  indices.set(rest, body);
  return { ...m, vertices, indices, groups: m.groups.map((n, i) => (i ? n : body)) };
}
