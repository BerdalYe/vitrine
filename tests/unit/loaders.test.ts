import { describe, expect, it } from 'vitest';
import { parseGLTF } from '../../src/loaders/gltf';
import { parseHDR, toHalf } from '../../src/loaders/hdr';

/** One triangle with everything the format can say about it. */
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
const indices = new Uint16Array([0, 1, 2]);
type Json = Record<string, any>;
function base(): Json {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'tri', mesh: 0, translation: [1, 2, 3], scale: [2, 2, 2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: { baseColorFactor: [0.1, 0.2, 0.3, 1], metallicFactor: 0.4, roughnessFactor: 0.6 },
      emissiveFactor: [1, 0.5, 0],
      extensions: { KHR_materials_transmission: { transmissionFactor: 0.9 }, KHR_materials_ior: { ior: 1.4 }, KHR_materials_emissive_strength: { emissiveStrength: 4 } },
    }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 6 },
    ],
    buffers: [{ byteLength: 78 }],
  };
}
function glb(doc: Json): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const a = (n: number) => (n + 3) & ~3;
  const out = new Uint8Array(12 + 8 + a(json.length) + 8 + 80).fill(32, 20, 20 + a(json.length));
  const v = new DataView(out.buffer);
  [0x46546c67, 2, out.length, a(json.length), 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true));
  out.set(json, 20);
  const b = 20 + a(json.length);
  v.setUint32(b, 80, true);
  v.setUint32(b + 4, 0x004e4942, true);
  for (const [at, d] of [[0, positions], [36, normals], [72, indices]] as const) out.set(new Uint8Array(d.buffer), b + 8 + at);
  return out;
}
const near = (a: ArrayLike<number>, b: number[]) => b.forEach((x, i) => expect(a[i]).toBeCloseTo(x, 5));

describe('glTF', () => {
  it('reads shape, material and placement from a GLB', async () => {
    const m = await parseGLTF(glb(base()));
    expect(m.parts).toHaveLength(1);
    const { geometry: g, matrix } = m.parts[0]!;
    expect([...g.positions]).toEqual([...positions]);
    expect([...g.normals]).toEqual([...normals]);
    expect([...g.indices]).toEqual([0, 1, 2]);
    expect(g.uvs).toHaveLength(6);
    near([...matrix].slice(12, 15), [1, 2, 3]);
    expect(matrix[0]).toBeCloseTo(2);
    const k = m.materials[0]!;
    near(k.baseColor!, [0.1, 0.2, 0.3]);
    near(k.emissive!, [4, 2, 0]);
    expect([k.metallic, k.roughness, k.transmission, k.ior]).toEqual([0.4, 0.6, 0.9, 1.4]);
  });

  it('makes flat normals when there are none', async () => {
    const d = base();
    delete d.meshes[0].primitives[0].attributes.NORMAL;
    near((await parseGLTF(glb(d))).parts[0]!.geometry.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  });

  it('uses the format\'s defaults for whatever is left out', async () => {
    const d = base();
    delete d.meshes[0].primitives[0].material;
    delete d.meshes[0].primitives[0].indices;
    delete d.materials;
    delete d.scenes;
    delete d.scene;
    d.nodes[0] = { mesh: 0 };
    const m = await parseGLTF(glb(d));
    expect(m.parts).toHaveLength(1);
    expect(m.materials[m.parts[0]!.material]).toMatchObject({ baseColor: [1, 1, 1], metallic: 1, roughness: 1 });
  });

  it('multiplies nested transforms and keeps mirrored shapes facing out', async () => {
    const d = base();
    d.nodes = [{ children: [1], translation: [0, 5, 0] }, { mesh: 0, scale: [-1, 1, 1], translation: [1, 0, 0] }];
    const p = (await parseGLTF(glb(d))).parts[0]!;
    near([...p.matrix].slice(12, 15), [1, 5, 0]);
    expect([...p.geometry.indices]).toEqual([0, 2, 1]);
  });

  it('rejects required extensions it lacks, by name', async () => {
    await expect(parseGLTF(glb({ ...base(), extensionsRequired: ['KHR_draco_mesh_compression'] }))).rejects.toThrow('KHR_draco_mesh_compression');
  });

  it('explains damaged files instead of crashing', async () => {
    const good = glb(base());
    const break_ = (f: (d: Json) => void) => { const d = base(); f(d); return parseGLTF(glb(d)); };
    await expect(parseGLTF(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow('neither a GLB nor valid JSON');
    await expect(parseGLTF(new Uint8Array(0))).rejects.toThrow(/^glTF:/);
    await expect(parseGLTF(good.subarray(0, 60))).rejects.toThrow('cut off');
    await expect(break_((d) => { d.accessors[0].count = 9999; })).rejects.toThrow('past the end');
    await expect(break_((d) => { d.bufferViews[0].byteLength = 5000; })).rejects.toThrow('past the end');
    await expect(break_((d) => { d.nodes[0].children = [0]; })).rejects.toThrow('own ancestor');
    await expect(break_((d) => { d.meshes[0].primitives[0].material = 7; })).rejects.toThrow('material 7');
    await expect(break_((d) => { d.accessors[2].bufferView = 0; d.accessors[2].componentType = 5125; d.accessors[2].byteOffset = 12; })).rejects.toThrow('does not exist');
    await expect(break_((d) => { d.asset.version = '1.0'; })).rejects.toThrow('version 1.0');
  });
});

describe('HDR', () => {
  const file = (w: number, h: number, body: number[]) => new Uint8Array([...new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`), ...body]);
  const half = (h: number) => { const e = (h >> 10) & 31; return e ? 2 ** (e - 15) * (1 + (h & 1023) / 1024) : 2 ** -14 * ((h & 1023) / 1024); };

  it('converts to half floats and back', () => {
    for (const x of [0, 1, 0.5, 3.140625, 1000, 65504, 2 ** -14, 2 ** -20]) expect(half(toHalf(x))).toBe(x);
    expect(half(toHalf(1e9))).toBe(65504);
  });
  it('reads plain pixels', () => {
    const p = parseHDR(file(2, 1, [128, 64, 0, 129, 128, 128, 128, 132]));
    expect([p.width, p.height]).toEqual([2, 1]);
    near([...p.data].map(half), [1, 0.5, 0, 1, 8, 8, 8, 1]);
  });
  it('reads run-length rows', () => {
    // Eight pixels: red counts up, green and blue are runs, exponent is a run.
    const p = parseHDR(file(8, 1, [2, 2, 0, 8, 8, 128, 129, 130, 131, 132, 133, 134, 135, 136, 64, 136, 0, 136, 129]));
    near([...p.data.subarray(28)].map(half), [135 / 128, 0.5, 0, 1]);
  });
  it('explains damaged files', () => {
    expect(() => parseHDR(new Uint8Array([1, 2, 3, 10, 10]))).toThrow('not a Radiance');
    expect(() => parseHDR(file(8, 1, [2, 2, 0, 8, 8, 128]))).toThrow('cut off');
    expect(() => parseHDR(file(8, 1, [2, 2, 0, 8, 137, 5, 5, 5, 5]))).toThrow('damaged');
  });
});
