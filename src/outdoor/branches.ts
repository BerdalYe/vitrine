/** Builds spruces for the foreground: a trunk, and two crossed pictures for every branch. */

export interface TreeShapes {
  /** How far each kind of branch hangs down. */
  droop: number[];
  trees: { name: string; height: number; frame: number; lift: number; lean: number[] | number; branches: number[][] }[];
}

export interface BranchMesh {
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** First index and number of indices of each kind of tree. */
  ranges: [number, number][];
}

/** Six 32-bit words: position, picture coordinates, and the picture's right and up directions. */
export const VERTEX_WORDS = 6;
const WIDE = 1.24;

type P = [number, number, number];

export function buildBranches(shapes: TreeShapes): BranchMesh {
  const words: number[] = [];
  const indices: number[] = [];
  const ranges: [number, number][] = [];
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  const bits = (x: number) => ((f[0] = x), u[0]!);
  const unorm = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 65535);
  const dir = (v: P) => {
    const l = Math.hypot(...v) || 1;
    return v.reduce((s, c, i) => s | ((Math.round((c / l) * 127) & 255) << (i * 8)), 0) >>> 0;
  };
  // Blender's x right, y away, z up becomes x right, y up, z towards the viewer.
  const flip = (p: P): P => [p[0], p[2], -p[1]];
  let count = 0;
  const push = (p: P, uv: [number, number], t: P, b: P) => {
    const q = flip(p);
    words.push(bits(q[0]), bits(q[1]), bits(q[2]), (unorm(uv[0]) | (unorm(uv[1]) << 16)) >>> 0, dir(flip(t)), dir(flip(b)));
    return count++;
  };
  const start: number[] = [];
  for (const tree of shapes.trees) {
    start.push(indices.length);
    const H = tree.height;
    // Trunk
    const sides = 7;
    const levels = 5;
    const first = count;
    for (let j = 0; j <= levels; j++) {
      const h = H * 0.93 * (j / levels) ** 1.3 - (j === 0 ? 0.35 : 0);
      const v = Math.max(h, 0);
      const r = 0.0098 * H * (1 - v / H) ** 0.9 + 0.008 + 0.05 * Math.exp(-2.6 * v);
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        const c: P = [Math.cos(a), Math.sin(a), 0];
        // Bark fills the lowest quarter of the sheet; up the trunk is to the right.
        push([c[0] * r, c[1] * r, h], [((v * 0.55) % 1) * 0.98 + 0.01, 0.755 + (i / sides) * 0.24], [0, 0, 1], [-c[1], c[0], 0]);
      }
    }
    for (let j = 0; j < levels; j++)
      for (let i = 0; i < sides; i++) {
        const a = first + j * (sides + 1) + i;
        indices.push(a, a + 1, a + sides + 2, a, a + sides + 2, a + sides + 1);
      }
    for (const [kind, ...m] of tree.branches as [number, ...number[]][]) {
      const k = kind! % 12;
      // Kinds 6 and up carry no snow; the sheet has two such pictures.
      const tile = k < 6 ? k : 6 + (k % 2);
      const droop = shapes.droop[tile]!;
      const at = (x: number, y: number, z: number): P => [0, 1, 2].map((r) => m[r * 4]! * x + m[r * 4 + 1]! * y + m[r * 4 + 2]! * z + m[r * 4 + 3]!) as P;
      const way = (x: number, y: number, z: number): P => [0, 1, 2].map((r) => m[r * 4]! * x + m[r * 4 + 1]! * y + m[r * 4 + 2]! * z) as P;
      const sag = (s: number) => -droop * Math.max(s, 0) ** 1.7 + 0.06 * Math.max(s, 0) ** 5;
      const [col, row] = [tile % 4, Math.floor(tile / 4)];
      // From above: follows the sag in three steps. Only the middle of the picture holds anything.
      const rows = [-0.02, 0.36, 0.74, 1.1];
      const half = 0.43;
      const base = count;
      for (const y of rows)
        for (const x of [-half, half])
          push(at(x, y, sag(y) + 0.045), [(col + x / WIDE + 0.5) / 4, (row + 0.5 - (y - 0.56) / WIDE) / 4], way(1, 0, 0), way(0, 1, sag(y + 0.05) / 0.05 - sag(y) / 0.05));
      for (let i = 0; i < 3; i++) {
        const a = base + i * 2;
        indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
      // From the side: outwards is to the right.
      const s = count;
      const [y0, y1] = [-0.02, 1.12];
      const [z0, z1] = [-0.1 - WIDE / 4, -0.1 + WIDE / 4];
      for (const [y, z] of [[y0, z0], [y1, z0], [y1, z1], [y0, z1]] as const)
        push(at(0, y, z), [(col + (y - 0.56) / WIDE + 0.5) / 4, (4 + row + 0.5 - (z + 0.1) / (WIDE / 2)) / 8], way(0, 1, 0), way(0, 0, 1));
      indices.push(s, s + 1, s + 2, s, s + 2, s + 3);
    }
  }
  start.push(indices.length);
  for (let i = 0; i < shapes.trees.length; i++) ranges.push([start[i]!, start[i + 1]! - start[i]!]);
  return { vertices: new Uint32Array(words), indices: new Uint32Array(indices), ranges };
}
