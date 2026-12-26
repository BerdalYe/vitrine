import type { Vec3 } from '../math/vec';
import type { CarModel } from './vehicle';

const STRIDE = 5;
/** See works.ts: all of that bends as metal does. */
export const WORKS_KIND = 14;
export const KIND = { black: 0, paint: 1, detail: 2, chrome: 3, plate: 4, grille: 8, glass: 9, light: 10, lens: 11, lightRear: 12, lensRear: 13 } as const;

/** Parts that can come off. They are drawn with a place of their own, numbered from 5 on after the body and its wheels. */
export const PANELS = ['bonnet', 'front bumper', 'rear bumper', 'spoiler', 'mirror right', 'mirror left', 'lamps'] as const;
export type Panel = (typeof PANELS)[number];
export const FIRST_PANEL = 5;
type Room = readonly [lo: Vec3, hi: Vec3];
/** What lies wholly within belongs to it, in the car's own metres. */
export const ROOM: Record<Panel, Room> = {
  bonnet: [[-0.69, 0.735, -1.93], [0.69, 0.90, -0.87]],
  'front bumper': [[-0.84, 0.20, -2.02], [0.84, 0.575, -1.45]],
  'rear bumper': [[-0.84, 0.245, 1.44], [0.84, 0.585, 1.92]],
  spoiler: [[-0.60, 1.15, 1.10], [0.60, 1.42, 1.36]],
  'mirror right': [[0.66, 0.82, -0.76], [0.80, 0.97, -0.57]],
  'mirror left': [[-0.80, 0.82, -0.76], [-0.66, 0.97, -0.57]],
  lamps: [[-0.36, 0.555, -2.05], [0.36, 0.795, -1.88]],
};
/** The same as plain blocks, for the way they fall and the shadow they throw: a bumper is a curved sheet, not as deep as it is long. */
export const SOLID: Record<Panel, { lo: Vec3; hi: Vec3 }> = {
  bonnet: { lo: [-0.67, 0.75, -1.9], hi: [0.67, 0.88, -0.9] },
  'front bumper': { lo: [-0.80, 0.23, -1.99], hi: [0.80, 0.55, -1.72] },
  'rear bumper': { lo: [-0.80, 0.26, 1.64], hi: [0.80, 0.56, 1.88] },
  spoiler: { lo: [-0.55, 1.25, 1.13], hi: [0.55, 1.36, 1.33] },
  'mirror right': { lo: [0.67, 0.83, -0.74], hi: [0.79, 0.96, -0.59] },
  'mirror left': { lo: [-0.79, 0.83, -0.74], hi: [-0.67, 0.96, -0.59] },
  lamps: { lo: [-0.35, 0.57, -2.03], hi: [0.35, 0.78, -1.90] },
};
/** Things that stay stiff when the metal around them gives way: they are pushed back and tilted as one. */
const UNITS: readonly Room[] = [
  ROOM.lamps, ROOM['mirror right'], ROOM['mirror left'], ROOM.spoiler,
  [[0.34, 0.55, -1.93], [0.69, 0.76, -1.79]], [[-0.69, 0.55, -1.93], [-0.34, 0.76, -1.79]],
  [[0.42, 0.27, -1.97], [0.57, 0.39, -1.83]], [[-0.57, 0.27, -1.97], [-0.42, 0.39, -1.83]],
  [[0.54, 0.55, 1.71], [0.76, 0.86, 1.87]], [[-0.76, 0.55, 1.71], [-0.54, 0.86, 1.87]],
];
export const partOf = (v: Uint32Array, i: number): number => (v[i * STRIDE + 4]! >>> 8) & 255;
/** The body and what is fixed to it, without the wheels. */
export const fixed = (part: number): boolean => part === 0 || part >= FIRST_PANEL;

export interface Piece {
  corners: Uint32Array;
  lo: Vec3;
  hi: Vec3;
  kind: number;
  /** The stiff thing it belongs to, or -1 for sheet metal. */
  unit: number;
  panel: number;
}
export interface Pieces { list: Piece[]; units: number; of: Int32Array }

const holds = ([lo, hi]: Room, p: { lo: Vec3; hi: Vec3 }): boolean => [0, 1, 2].every((i) => p.lo[i]! >= lo[i]! && p.hi[i]! <= hi[i]!);

/** Takes the body apart into what hangs together: panels, lamps, windows, handles. */
export function piecesOf(m: CarModel): Pieces {
  const v = m.vertices;
  const n = v.length / STRIDE;
  const root = new Int32Array(n);
  const same = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const key = (v[i * STRIDE + 1]! & 0xffff) * 0x100000000 + v[i * STRIDE]!;
    const twin = same.get(key);
    if (twin === undefined) same.set(key, i);
    root[i] = twin ?? i;
  }
  const find = (i: number): number => {
    while (root[i] !== i) i = root[i] = root[root[i]!]!;
    return i;
  };
  const inBody = new Uint8Array(n);
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
    if (!fixed(partOf(v, a))) continue;
    inBody[a] = inBody[b] = inBody[c] = 1;
    const r = find(a);
    root[find(b)] = r;
    root[find(c)] = r;
  }
  const of = new Int32Array(n).fill(-1);
  const at = new Map<number, number>();
  const found: { corners: number[]; lo: Vec3; hi: Vec3; kind: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!inBody[i]) continue;
    const r = find(i);
    let k = at.get(r);
    if (k === undefined) {
      at.set(r, (k = found.length));
      found.push({ corners: [], lo: [9, 9, 9], hi: [-9, -9, -9], kind: v[i * STRIDE + 4]! & 255 });
    }
    const f = found[k]!;
    of[i] = k;
    f.corners.push(i);
    const [a, b] = [v[i * STRIDE]!, v[i * STRIDE + 1]!];
    [a & 0xffff, a >>> 16, b & 0xffff].forEach((q, j) => {
      const p = m.lo[j]! + (q / 65535) * m.size[j]!;
      f.lo[j] = Math.min(f.lo[j]!, p);
      f.hi[j] = Math.max(f.hi[j]!, p);
    });
  }
  let units = UNITS.length;
  const list = found.map((f): Piece => {
    // What is behind a bumper stays on the car when it falls off.
    const panel = f.kind === WORKS_KIND ? -1 : PANELS.findIndex((p) => holds(ROOM[p], f));
    let unit = UNITS.findIndex((u) => holds(u, f));
    const long = Math.max(...[0, 1, 2].map((i) => f.hi[i]! - f.lo[i]!));
    // Handles, plates, vents: too small and too stiff to crumple.
    const small = f.kind !== KIND.paint && f.kind !== KIND.plate && f.kind !== KIND.black && f.kind !== KIND.glass && f.kind !== KIND.grille && f.kind !== WORKS_KIND && long < 0.5;
    // The vents lie in the bonnet and bend with it.
    if (unit < 0 && small && panel !== 0) unit = units++;
    return { ...f, corners: Uint32Array.from(f.corners), unit, panel };
  });
  return { list, units, of };
}

/** Writes down which panel each corner belongs to, where the graphics chip looks for it. */
export function numbered<M extends CarModel>(m: M): M {
  for (const p of piecesOf(m).list) if (p.panel >= 0) for (const i of p.corners) m.vertices[i * STRIDE + 4] = ((m.vertices[i * STRIDE + 4]! & 0xffff00ff) | ((FIRST_PANEL + p.panel) << 8)) >>> 0;
  return m;
}
