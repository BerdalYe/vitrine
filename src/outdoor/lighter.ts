import { mat4, type Mat4 } from '../math/mat';
import type { Vec3 } from '../math/vec';

/** The same shape in fewer triangles, over the same corners. */
export interface Version {
  /** How far it strays from the real shape at most, metres. */
  error: number;
  /** Number of indices in each group, as the real one has them. */
  groups: number[];
  indices: Uint32Array;
}
/** Lighter versions of what is drawn in most detail, each list from fine to coarse: the same corners with fewer triangles over them. */
export type Lighter = Record<'shell' | 'cabin' | 'driver', Version[]>;

export async function unpackLighter(packed: ArrayBuffer): Promise<Lighter> {
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  const at = 4 + new DataView(raw).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, at - 4))) as Lighter;
  const bytes = new Uint8Array(raw, at);
  const n = bytes.length / 3;
  let [k, last] = [0, 0];
  for (const versions of Object.values(head))
    for (const v of versions) {
      v.indices = new Uint32Array(v.groups.reduce((a, b) => a + b, 0));
      for (let i = 0; i < v.indices.length; i++, k++) {
        const step = bytes[k]! | (bytes[n + k]! << 8) | (bytes[2 * n + k]! << 16);
        v.indices[i] = last += (step >>> 1) ^ -(step & 1);
      }
    }
  return head;
}

/** What one draws: which triangles, and how many of them are in each group. */
export interface Triangles {
  index: GPUBuffer;
  format: GPUIndexFormat;
  groups: readonly number[];
}

/** A shape on the graphics chip together with its lighter versions. */
export class Versions {
  private readonly light: { error: number; triangles: Triangles }[];

  constructor(device: GPUDevice, label: string, readonly real: Triangles, versions: readonly Version[] = []) {
    this.light = versions.map(({ error, groups, indices }) => {
      const index = device.createBuffer({ label: `${label}, ${error * 1000} mm`, size: Math.max(4, indices.byteLength), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(index, 0, indices as Uint32Array<ArrayBuffer>);
      return { error, triangles: { index, format: 'uint32', groups } };
    });
  }

  /** The lightest version that strays no farther than `allowed` metres. */
  within(allowed: number): Triangles {
    let best = this.real;
    for (const l of this.light) if (l.error <= allowed) best = l.triangles;
    return best;
  }
}

/** This much of a dot nobody can see. */
export const UNSEEN = 0.35;

/** How far a place is from a box that has been moved about, metres. */
export function fromBox(p: Vec3, box: Mat4, lo: Vec3, size: Vec3): number {
  const q = mat4.point(mat4.invert(box), p);
  return Math.hypot(...q.map((x, i) => Math.max(lo[i]! - x, 0, x - lo[i]! - size[i]!)));
}
