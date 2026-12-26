import { mat4, type Mat4 } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import { sendList, type Raster } from '../core/pass';
import type { Geometry } from '../scene/geometry';
import type { MaterialParams } from '../scene/material';
import type { Run } from './forest';
import { halves } from './textures';
import type { Axes } from './view';

/** Solid things made of triangles that stand in many places: lamp posts, snow poles, houses. Models from any source will do. */

/** Words per corner: place, facing, picture coordinates, what it is made of with how thin it is. */
export const THING_WORDS = 6;
/** x, y, z, turn (radians), lean along x and z, strength of its lamp, random (0..1). */
export const PLACE_FLOATS = 8;
/** What a material can be made of, by the start of its name; anything else is plain. As in thing.wgsl. */
export const MADE_OF = [
  'plain', 'wood', 'zinc', 'plastic', 'foil', 'snow', 'lamp', 'paint', 'board', 'trim', 'glass', 'pane', 'stone', 'brick', 'tin', 'drift', 'ice', 'bulb', 'log', 'end', 'signal', 'straw',
] as const;
/** As many materials as thing.wgsl has room for. */
export const STUFFS = 16;
const STUFF_FLOATS = 8;
/** Thinness is stored in steps of a 65536th of this, metres. */
const THICKEST = 0.25;

export interface ThingModel {
  parts: {
    geometry: Geometry;
    material: number;
    matrix: Mat4;
    /** Half the width of a wire or a rod. It is then never drawn thinner than a pixel, but see-through instead. */
    thin?: number;
    /** Tells things of the same material apart, 0..255: which window of a house this is. */
    number?: number;
  }[];
  materials: (MaterialParams & { name?: string })[];
}
export interface Thing {
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** First index and count for every level: as built, then simpler ones for farther away. */
  ranges: [number, number][];
  /** Height, then the materials: colour, roughness, glow, metal; what they are made of after all of them. */
  params: Float32Array<ArrayBuffer>;
  /** A ball around the whole thing: how high its middle is and how far it reaches. */
  middle: number;
  reach: number;
}

/** `follow` is for things that lie along the ground: instead of leaning they rise with it, along x and z. */
export function buildThing(levels: ThingModel[], follow = false): Thing {
  const words: number[] = [];
  const indices: number[] = [];
  const ranges: [number, number][] = [];
  const stuffs: ThingModel['materials'] = [];
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  const bits = (x: number) => ((f[0] = x), u[0]!);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { parts, materials } of levels) {
    const start = indices.length;
    // Levels made of the same things share their materials.
    const ids = materials.map((m) => {
      const text = JSON.stringify(m);
      const have = stuffs.findIndex((s) => JSON.stringify(s) === text);
      return have >= 0 ? have : stuffs.push(m) - 1;
    });
    for (const { geometry: g, material, matrix, thin = 0, number = 0 } of parts) {
      const first = words.length / THING_WORDS;
      // Facings turn with the inverse, laid on its side, so that they stay upright under stretching.
      const back = mat4.invert(matrix);
      const tail = (ids[material]! | (number << 8) | (Math.min(65535, Math.round((thin / THICKEST) * 65536)) << 16)) >>> 0;
      for (let i = 0; i < g.positions.length; i += 3) {
        const p = mat4.point(matrix, [g.positions[i]!, g.positions[i + 1]!, g.positions[i + 2]!]);
        const n = [g.normals[i]!, g.normals[i + 1]!, g.normals[i + 2]!] as const;
        const w = v3.norm([0, 1, 2].map((r) => back[r * 4]! * n[0] + back[r * 4 + 1]! * n[1] + back[r * 4 + 2]! * n[2]) as Vec3);
        const j = (i / 3) * 2;
        words.push(bits(p[0]), bits(p[1]), bits(p[2]), octahedron(w), half2(g.uvs[j]!, g.uvs[j + 1]!), tail);
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k]!, p[k]!);
          hi[k] = Math.max(hi[k]!, p[k]!);
        }
      }
      for (const i of g.indices) indices.push(first + i);
    }
    ranges.push([start, indices.length - start]);
  }
  if (stuffs.length > STUFFS) throw new Error(`A thing can be made of at most ${STUFFS} materials, not ${stuffs.length}`);
  const params = new Float32Array(4 + STUFFS * STUFF_FLOATS + STUFFS * 4);
  params[0] = hi[1];
  params[1] = follow ? 1 : 0;
  stuffs.forEach((m, i) => {
    params.set([...(m.baseColor ?? [0.8, 0.8, 0.8]), m.roughness ?? 0.5, ...(m.emissive ?? [0, 0, 0]), m.metallic ?? 0], 4 + i * STUFF_FLOATS);
    params[4 + STUFFS * STUFF_FLOATS + i * 4] = Math.max(0, MADE_OF.findIndex((k) => m.name?.startsWith(k)));
  });
  const middle = (lo[1] + hi[1]) / 2;
  const reach = Math.hypot(Math.max(-lo[0], hi[0]), hi[1] - middle, Math.max(-lo[2], hi[2]));
  return { vertices: new Uint32Array(words), indices: new Uint32Array(indices), ranges, params, middle, reach };
}

/** Which things a picture shows, and in how much detail. */
export function pickThings(places: Float32Array, thing: Pick<Thing, 'middle' | 'reach'>, ends: readonly number[], eye: Vec3, a: Axes | null, tanX: number): number[][] {
  const lists: number[][] = ends.map(() => []);
  const wide = thing.reach * Math.hypot(1, tanX);
  let far = 0;
  for (const end of ends) far = Math.max(far, end);
  const [ex, ey, ez] = eye;
  for (let o = 0; o < places.length; o += PLACE_FLOATS) {
    const x = places[o]! - ex, z = places[o + 2]! - ez;
    // Most of them are far away.
    if (x > far || x < -far || z > far || z < -far) continue;
    const y = places[o + 1]! + thing.middle - ey;
    const d = Math.hypot(x, y, z);
    let level = 0;
    while (level < ends.length && !(d < ends[level]!)) level++;
    if (level === ends.length) continue;
    if (a) {
      const f = x * a.forward[0] + y * a.forward[1] + z * a.forward[2];
      if (f < -thing.reach || Math.abs(x * a.right[0] + y * a.right[1] + z * a.right[2]) - f * tanX > wide) continue;
    }
    lists[level]!.push(o / PLACE_FLOATS);
  }
  return lists;
}

/** One kind of thing with all the places it stands in, on the graphics chip. */
export class Crowd {
  readonly count: number;
  private changed = false;
  private readonly fixed: Record<'verts' | 'places' | 'params', GPUBuffer>;
  private readonly index: GPUBuffer;
  /** The numbers of those in sight, for each picture that is drawn in a frame. */
  private readonly seen = new Map<string, { buffer: GPUBuffer; list: Uint32Array<ArrayBuffer>; runs: Run[] }>();

  /** `ends` are the distances up to which each level is drawn; beyond the last there is nothing. */
  constructor(private readonly device: GPUDevice, private readonly label: string, private readonly thing: Thing, readonly places: Float32Array<ArrayBuffer>, private readonly ends: readonly number[]) {
    if (ends.length !== thing.ranges.length) throw new Error(`${label}: ${thing.ranges.length} levels need as many distances`);
    this.count = places.length / PLACE_FLOATS;
    const make = (what: string, data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: number) => {
      const b = device.createBuffer({ label: `${label}, ${what}`, size: Math.max(data.byteLength, 32), usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    this.fixed = {
      verts: make('corners', thing.vertices, GPUBufferUsage.STORAGE), places: make('places', places, GPUBufferUsage.STORAGE), params: make('materials', thing.params, GPUBufferUsage.UNIFORM),
    };
    this.index = make('index', thing.indices, GPUBufferUsage.INDEX);
  }

  /** Tilts one of them. */
  lean(i: number, x: number, z: number): void {
    this.places[i * PLACE_FLOATS + 4] = x;
    this.places[i * PLACE_FLOATS + 5] = z;
    this.changed = true;
  }
  /** Moves one of them; the numbers are those of a place. */
  put(i: number, place: readonly number[]): void {
    this.places.set(place, i * PLACE_FLOATS);
    this.changed = true;
  }
  near(x: number, z: number, reach: number): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (let i = 0; i < this.count; i++) {
      const [px, pz] = [this.places[i * PLACE_FLOATS]!, this.places[i * PLACE_FLOATS + 2]!];
      if (Math.abs(px - x) < reach && Math.abs(pz - z) < reach) out.push([i, px, pz]);
    }
    return out;
  }

  /** Decides what the picture called `name` shows. Without `axes` it looks all around. `coarse` skips the finest level. */
  gather(name: string, eye: Vec3, axes: Axes | null, tanX: number, reach = Infinity, coarse = false): void {
    if (this.changed) this.device.queue.writeBuffer(this.fixed.places, 0, this.places);
    this.changed = false;
    let s = this.seen.get(name);
    if (!s) {
      const list = new Uint32Array(this.count);
      const buffer = this.device.createBuffer({ label: `${this.label} in ${name}`, size: Math.max(16, list.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.seen.set(name, (s = { buffer, list, runs: [] }));
    }
    const { list } = s;
    let n = 0;
    const ends = this.ends.map((end, i) => (coarse && i === 0 && this.ends.length > 1 ? 0 : Math.min(end, reach)));
    s.runs = pickThings(this.places, this.thing, ends, eye, axes, tanX).map((l) => {
      list.set(l, n);
      const run = { first: n, count: l.length };
      n += l.length;
      return run;
    });
    if (n) sendList(this.device, s.buffer, list, n);
  }

  /** `more` holds the pictures the shader needs besides. */
  draw(pass: GPURenderPassEncoder, raster: Raster, name: string, more: Record<string, GPUTexture> = {}): void {
    const s = this.seen.get(name);
    if (!s?.runs.some((r) => r.count)) return;
    raster.begin(pass, { ...this.fixed, near: s.buffer, ...more });
    pass.setIndexBuffer(this.index, 'uint32');
    s.runs.forEach((r, i) => {
      const [first, count] = this.thing.ranges[i]!;
      if (r.count) pass.drawIndexed(count, r.count, first, 0, r.first);
    });
  }

  destroy(): void {
    for (const b of [...Object.values(this.fixed), this.index, ...[...this.seen.values()].map((s) => s.buffer)]) b.destroy();
  }
}

/** A direction in 32 bits, as `octDecode` in common.wgsl reads it. */
function octahedron(n: Vec3): number {
  const l = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]);
  let [x, y] = [n[0] / l, n[1] / l];
  if (n[2] < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
  const s = (v: number) => Math.round(Math.min(1, Math.max(-1, v)) * 32767) & 0xffff;
  return (s(x) | (s(y) << 16)) >>> 0;
}

function half2(x: number, y: number): number {
  const h = halves([x, y]);
  return (h[0]! | (h[1]! << 16)) >>> 0;
}
