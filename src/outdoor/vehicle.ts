import type { Vec3 } from '../math/vec';

/** A packed car, in metres: x to its right, y up, z to its tail. The engine brings none; `unpackCar` shows the order of the bytes. */
export interface CarModel {
  lo: Vec3;
  size: Vec3;
  /** Middle of each wheel: front right, front left, rear right, rear left. */
  hubs: Vec3[];
  radius: number;
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** Number of indices: body, four wheels, punched grille, glass. The front wheels have none; they are drawn with the rear ones. */
  groups: number[];
  shell: Uint32Array<ArrayBuffer>;
  shellIndices: Uint16Array<ArrayBuffer>;
  /** The same car in fewer triangles, over the same corners: enough for as long as it is whole. */
  /** Rims with a tyre that has a real tread, right and left, for whoever stands close. */
  wheels?: { indices: Uint32Array<ArrayBuffer>; groups: [number, number] };
  plain?: { indices: Uint32Array<ArrayBuffer>; groups: number[] };
}

export async function unpackCar(packed: ArrayBuffer): Promise<CarModel> {
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  const n = new DataView(raw).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 4, n))) as {
    lo: Vec3; size: Vec3; hubs: Vec3[]; radius: number; groups: number[]; bytes: number[];
  };
  let at = 4 + n;
  const [vertices, indices, shell, shellIndices] = head.bytes.map((b) => {
    const part = raw.slice(at, at + b + (-b & 3));
    at += part.byteLength;
    return part;
  }) as [ArrayBuffer, ArrayBuffer, ArrayBuffer, ArrayBuffer];
  return {
    lo: head.lo, size: head.size, hubs: head.hubs, radius: head.radius, groups: head.groups,
    vertices: new Uint32Array(vertices), indices: new Uint32Array(indices),
    shell: new Uint32Array(shell), shellIndices: new Uint16Array(shellIndices),
  };
}
