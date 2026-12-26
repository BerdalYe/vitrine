import { v3, type Vec3 } from '../math/vec';
import { CELL, CELLS, SIZE, TREE_FLOATS, type Land } from './land';
import { treeBall, type Axes, type SunBox } from './view';

export interface Run {
  first: number;
  count: number;
}
interface Cell {
  x: number;
  y: number;
  z: number;
  /** Half height of the box that holds ground and trees. */
  tall: number;
  index: number;
}

/** Heights of the kinds of spruce at size one, metres, as in `tree.wgsl`. */
export const TALL = [15, 17.5, 10, 5.2];
/** More than there are cells. */
const MANY = 4096;
/** Each ring of forest ends a fifth farther out than it begins. */
const RINGS = 1 / Math.log(1.2);

/** Decides which trees each picture needs. */
export class Forest {
  private readonly cells: Cell[] = [];
  /** Cells in sight in one number each: the distance in millionths of a metre, then which cell it is. Sorts a lot faster than objects do. */
  private readonly found = new Float64Array(CELLS * CELLS);
  private readonly far = new Float64Array(CELLS * CELLS);
  /** Numbers of the trees drawn branch by branch, grouped by kind. */
  readonly near = new Uint32Array(1024);
  readonly nearRuns: Run[] = [0, 1, 2, 3].map(() => ({ first: 0, count: 0 }));

  constructor(private readonly land: Land) {
    for (let i = 0; i < CELLS * CELLS; i++) {
      if (land.treeCells[i] === land.treeCells[i + 1] && land.standCells[i] === land.standCells[i + 1]) continue;
      const lo = land.cellHeights[i * 2]!;
      const hi = land.cellHeights[i * 2 + 1]! + 24;
      this.cells.push({
        x: ((i % CELLS) + 0.5) * CELL - SIZE / 2, z: (Math.floor(i / CELLS) + 0.5) * CELL - SIZE / 2, y: (lo + hi) / 2, tall: (hi - lo) / 2, index: i,
      });
    }
  }

  /**
   * Cells with single trees and cells with strips of forest that this view can see, nearest first. The strips only roughly so:
   * they come in rings, in each ring the nearer rows first. Along a row cells lie side by side in the list, and go out as one.
   */
  visible(eye: Vec3, a: Axes, tanX: number, tanY: number, reach: number): { trees: Run[]; stands: Run[] } {
    const { land, cells, found, far } = this;
    const edge = CELL * 0.71 + 6;
    const own = Math.floor((eye[2] + SIZE / 2) / CELL);
    let [n, m] = [0, 0];
    const [ex, ey, ez] = eye;
    const [fx, fy, fz] = a.forward;
    const [rx, ry, rz] = a.right;
    const [ux, uy, uz] = a.up;
    // How far the box of a cell reaches along each direction: on the level the same for all of them.
    const wide = (axis: Vec3) => (Math.abs(axis[0]) + Math.abs(axis[2])) * (CELL / 2 + 4);
    const [wf, wr, wu] = [wide(a.forward), wide(a.right), wide(a.up)];
    const [hf, hr, hu] = [Math.abs(fy), Math.abs(ry), Math.abs(uy)];
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!;
      const x = c.x - ex, y = c.y - ey, z = c.z - ez;
      const f = x * fx + y * fy + z * fz;
      const rf = wf + hf * c.tall;
      if (f + rf < 0) continue;
      if (Math.abs(x * rx + y * ry + z * rz) - f * tanX > wr + hr * c.tall + rf * tanX) continue;
      if (Math.abs(x * ux + y * uy + z * uz) - f * tanY > wu + hu * c.tall + rf * tanY) continue;
      const d = Math.hypot(x, z);
      if (d - edge < reach) found[n++] = Math.floor(d * 2 ** 20) * MANY + i;
      if (d + edge > reach - 60) {
        const ring = Math.floor(Math.log(Math.max(d, CELL)) * RINGS);
        const row = Math.floor(c.index / CELLS) - own;
        far[m++] = (ring * 1024 + Math.min(Math.abs(row), 511) * 2 + (row < 0 ? 1 : 0)) * MANY + i;
      }
    }
    const trees: Run[] = [];
    const stands: Run[] = [];
    for (const k of found.subarray(0, n).sort()) {
      const i = cells[k % MANY]!.index;
      push(trees, land.treeCells[i]!, land.treeCells[i + 1]!);
    }
    for (const k of far.subarray(0, m).sort()) {
      const i = cells[k % MANY]!.index;
      push(stands, land.standCells[i]!, land.standCells[i + 1]!);
    }
    return { trees, stands };
  }

  /** Trees whose shadow may fall into a box of sun rays. */
  casting(box: SunBox): Run[] {
    const out: Run[] = [];
    const { land } = this;
    const { axes: a, middle: m } = box;
    for (const c of this.cells) {
      const v: Vec3 = [c.x, c.y, c.z];
      const extent = (axis: Vec3) => (Math.abs(axis[0]) + Math.abs(axis[2])) * (CELL / 2 + 4) + Math.abs(axis[1]) * c.tall;
      if (Math.abs(v3.dot(v, a.right) - m[0]) > box.wide / 2 + extent(a.right)) continue;
      if (Math.abs(v3.dot(v, a.up) - m[1]) > box.high / 2 + extent(a.up)) continue;
      if (Math.abs(-v3.dot(v, a.forward) - m[2]) > box.deep + extent(a.forward)) continue;
      push(out, land.treeCells[c.index]!, land.treeCells[c.index + 1]!);
    }
    return out;
  }

  /** Collects the trees around the eye that deserve real branches, as far as the picture shows them. */
  gather(eye: Vec3, a: Axes, tanX: number, tanY: number, reach: number): number {
    const { land } = this;
    const lists: number[][] = [[], [], [], []];
    const [slantX, slantY] = [Math.hypot(1, tanX), Math.hypot(1, tanY)];
    /** Whether a ball around the whole tree, boughs, roots and what the wind does to it, reaches into the picture. */
    const shows = (o: number, x: number, y: number, z: number) => {
      const tall = TALL[land.trees[o + 5]!]! * land.trees[o + 3]!;
      const r = treeBall(tall);
      const at: Vec3 = [x, y + tall / 2, z];
      const f = v3.dot(at, a.forward);
      return f > -r && Math.abs(v3.dot(at, a.right)) - f * tanX < r * slantX && Math.abs(v3.dot(at, a.up)) - f * tanY < r * slantY;
    };
    if (reach > 0) {
      const lo = (x: number) => Math.max(0, Math.floor((x - reach + SIZE / 2) / CELL));
      const hi = (x: number) => Math.min(CELLS - 1, Math.floor((x + reach + SIZE / 2) / CELL));
      for (let j = lo(eye[2]); j <= hi(eye[2]); j++)
        for (let i = lo(eye[0]); i <= hi(eye[0]); i++) {
          const c = j * CELLS + i;
          for (let t = land.treeCells[c]!; t < land.treeCells[c + 1]!; t++) {
            const o = t * TREE_FLOATS;
            const [x, y, z] = [land.trees[o]! - eye[0], land.trees[o + 1]! - eye[1], land.trees[o + 2]! - eye[2]];
            if (Math.hypot(x, y, z) < reach && shows(o, x, y, z)) lists[land.trees[o + 5]!]!.push(t);
          }
        }
    }
    let n = 0;
    lists.forEach((l, k) => {
      const count = Math.min(l.length, this.near.length - n);
      this.nearRuns[k] = { first: n, count };
      this.near.set(l.slice(0, count), n);
      n += count;
    });
    return n;
  }
}

function push(list: Run[], first: number, end: number): void {
  if (end <= first) return;
  const last = list.at(-1);
  if (last && last.first + last.count === first) last.count += end - first;
  else list.push({ first, count: end - first });
}
