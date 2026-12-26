import type { Engine } from '../engine';
import { mat4, type Mat4, type Quat } from '../math/mat';
import { v3, type Vec3 } from '../math/vec';
import type { Geometry } from '../scene/geometry';
import type { MaterialParams } from '../scene/material';
import { Node } from '../scene/scene';

/** Picture slots hold an index into `images` until the model is added to an engine. */
export interface GltfMaterial extends MaterialParams {
  name?: string;
}
/** A file as it came, or a picture that is already open. */
export type GltfImage = { bytes: Uint8Array; type: string } | { source: ImageBitmapSource };
export interface GltfPart {
  name: string;
  geometry: Geometry;
  /** Index into `materials`. */
  material: number;
  matrix: Mat4;
}
export interface GltfModel {
  parts: GltfPart[];
  materials: GltfMaterial[];
  images: GltfImage[];
}

const SUPPORTED = new Set([
  'KHR_materials_transmission', 'KHR_materials_ior', 'KHR_materials_volume', 'KHR_materials_clearcoat',
  'KHR_materials_emissive_strength', 'KHR_materials_dispersion', 'KHR_mesh_quantization', 'EXT_texture_webp',
]);
const fail = (why: string): never => {
  throw new Error(`glTF: ${why}`);
};

/* Only what the loader reads. Every field is optional because files leave things out. */
interface Doc {
  asset?: { version?: string };
  extensionsRequired?: string[];
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  accessors?: Accessor[];
  images?: { uri?: string; bufferView?: number; mimeType?: string }[];
  textures?: { source?: number; extensions?: { EXT_texture_webp?: { source: number } } }[];
  materials?: RawMaterial[];
  meshes?: { primitives: Primitive[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: Vec3; rotation?: Quat; scale?: Vec3 }[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
}
interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: { count: number; indices: { bufferView: number; byteOffset?: number; componentType: number }; values: { bufferView: number; byteOffset?: number } };
}
interface Primitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}
interface Picture {
  index: number;
  scale?: number;
}
interface RawMaterial {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
    baseColorTexture?: Picture;
    metallicRoughnessTexture?: Picture;
  };
  normalTexture?: Picture;
  emissiveTexture?: Picture;
  emissiveFactor?: Vec3;
  alphaMode?: string;
  alphaCutoff?: number;
  extensions?: {
    KHR_materials_transmission?: { transmissionFactor?: number };
    KHR_materials_ior?: { ior?: number };
    KHR_materials_volume?: { attenuationColor?: Vec3; attenuationDistance?: number };
    KHR_materials_clearcoat?: { clearcoatFactor?: number; clearcoatRoughnessFactor?: number };
    KHR_materials_emissive_strength?: { emissiveStrength?: number };
    KHR_materials_dispersion?: { dispersion?: number };
  };
}

const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
type Reader = { bytes: number; get(v: DataView, at: number): number; unit(x: number): number };
const READ: Record<number, Reader> = {
  5120: { bytes: 1, get: (v, at) => v.getInt8(at), unit: (x) => Math.max(x / 127, -1) },
  5121: { bytes: 1, get: (v, at) => v.getUint8(at), unit: (x) => x / 255 },
  5122: { bytes: 2, get: (v, at) => v.getInt16(at, true), unit: (x) => Math.max(x / 32767, -1) },
  5123: { bytes: 2, get: (v, at) => v.getUint16(at, true), unit: (x) => x / 65535 },
  5125: { bytes: 4, get: (v, at) => v.getUint32(at, true), unit: (x) => x },
  5126: { bytes: 4, get: (v, at) => v.getFloat32(at, true), unit: (x) => x },
};

function split(file: Uint8Array): { doc: Doc; bin: Uint8Array | null } {
  const text = (b: Uint8Array): Doc => {
    try {
      return JSON.parse(new TextDecoder().decode(b)) as Doc;
    } catch {
      return fail('the file is neither a GLB nor valid JSON');
    }
  };
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 4 || view.getUint32(0, true) !== 0x46546c67) return { doc: text(file), bin: null };
  if (file.length < 20) fail('the GLB header is cut off');
  const version = view.getUint32(4, true);
  if (version !== 2) fail(`GLB version ${version} is not supported, only 2`);
  let doc: Doc | null = null;
  let bin: Uint8Array | null = null;
  for (let at = 12; at + 8 <= file.length; ) {
    const length = view.getUint32(at, true);
    const kind = view.getUint32(at + 4, true);
    if (at + 8 + length > file.length) fail('the GLB is cut off');
    const body = file.subarray(at + 8, at + 8 + length);
    if (kind === 0x4e4f534a) doc ??= text(body);
    else if (kind === 0x004e4942) bin ??= body;
    at += 8 + length;
  }
  return { doc: doc ?? fail('the GLB holds no scene'), bin };
}

/** Reads a .glb or .gltf. `open` fetches files that a .gltf refers to by name. */
export async function parseGLTF(file: ArrayBuffer | Uint8Array, open: (uri: string) => Promise<ArrayBuffer> = (u) => fail(`"${u}" is a separate file and no way to open it was given`)): Promise<GltfModel> {
  const { doc, bin } = split(file instanceof Uint8Array ? file : new Uint8Array(file));
  if (!doc.asset?.version?.startsWith('2')) fail(`version ${doc.asset?.version ?? 'unknown'} is not supported, only 2.0`);
  const missing = (doc.extensionsRequired ?? []).filter((e) => !SUPPORTED.has(e));
  if (missing.length) fail(`the file needs ${missing.join(', ')}, which this loader does not support`);

  const fetchUri = async (uri: string): Promise<Uint8Array> => {
    const inline = /^data:[^,]*?(;base64)?,(.*)$/s.exec(uri);
    if (!inline) return new Uint8Array(await open(decodeURIComponent(uri)));
    const raw = inline[1] ? atob(inline[2]!) : decodeURIComponent(inline[2]!);
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };
  const buffers = await Promise.all((doc.buffers ?? []).map(async (b, i) => {
    const bytes = b.uri === undefined ? (i === 0 && bin) || fail(`buffer ${i} has no data`) : await fetchUri(b.uri);
    return bytes.length >= b.byteLength ? bytes : fail(`buffer ${i} is shorter than it says`);
  }));
  const slice = (index: number) => {
    const v = doc.bufferViews?.[index] ?? fail(`buffer view ${index} does not exist`);
    const b = buffers[v.buffer] ?? fail(`buffer ${v.buffer} does not exist`);
    const from = v.byteOffset ?? 0;
    if (from + v.byteLength > b.length) fail(`buffer view ${index} runs past the end of its buffer`);
    return { bytes: b.subarray(from, from + v.byteLength), stride: v.byteStride ?? 0 };
  };

  const read = (index: number, width: number): Float64Array => {
    const a = doc.accessors?.[index] ?? fail(`accessor ${index} does not exist`);
    if (WIDTH[a.type] !== width) fail(`accessor ${index} is ${a.type}, not what this attribute needs`);
    const kind = READ[a.componentType] ?? fail(`accessor ${index} has unknown component type ${a.componentType}`);
    const out = new Float64Array(a.count * width);
    const copy = (view: number, offset: number, count: number, put: (i: number) => number) => {
      const { bytes, stride } = slice(view);
      const step = stride || kind.bytes * width;
      if (count > 0 && offset + step * (count - 1) + kind.bytes * width > bytes.length) fail(`accessor ${index} runs past the end of its data`);
      const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < count; i++)
        for (let k = 0; k < width; k++) {
          const x = kind.get(data, offset + i * step + k * kind.bytes);
          out[put(i) * width + k] = a.normalized ? kind.unit(x) : x;
        }
    };
    if (a.bufferView !== undefined) copy(a.bufferView, a.byteOffset ?? 0, a.count, (i) => i);
    if (a.sparse) {
      const { indices, values, count } = a.sparse;
      const at = READ[indices.componentType] ?? fail(`accessor ${index} has unknown sparse indices`);
      const { bytes } = slice(indices.bufferView);
      const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      copy(values.bufferView, values.byteOffset ?? 0, count, (i) => {
        const to = at.get(data, (indices.byteOffset ?? 0) + i * at.bytes);
        return to < a.count ? to : fail(`accessor ${index} has a sparse index out of range`);
      });
    }
    return out;
  };

  const geometry = (p: Primitive): Geometry | null => {
    const mode = p.mode ?? 4;
    if (mode < 4 || p.attributes['POSITION'] === undefined) return null;   // points and lines
    let positions = read(p.attributes['POSITION'], 3);
    let uvs = p.attributes['TEXCOORD_0'] === undefined ? null : read(p.attributes['TEXCOORD_0'], 2);
    const count = positions.length / 3;
    let raw: ArrayLike<number> = p.indices === undefined ? Array.from({ length: count }, (_, i) => i) : read(p.indices, 1);
    if (mode > 4) {
      const strip = raw;
      const t: number[] = [];
      for (let i = 2; i < strip.length; i++) {
        if (mode === 6) t.push(strip[0]!, strip[i - 1]!, strip[i]!);
        else t.push(strip[i - 2 + (i & 1)]!, strip[i - 1 - (i & 1)]!, strip[i]!);
      }
      raw = t;
    }
    let indices = Uint32Array.from(raw).subarray(0, raw.length - (raw.length % 3));
    if (indices.some((i) => i >= count)) fail('a triangle points at a vertex that does not exist');
    let normals = p.attributes['NORMAL'] === undefined ? null : read(p.attributes['NORMAL'], 3);
    if (!normals) {
      // The format asks for flat faces when a file has no normals, so corners stop being shared.
      const flat = new Float64Array(indices.length * 3);
      const n = new Float64Array(indices.length * 3);
      const t = uvs && new Float64Array(indices.length * 2);
      const at = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
      for (let i = 0; i < indices.length; i += 3) {
        const c = [0, 1, 2].map((k) => at(indices[i + k]!)) as [Vec3, Vec3, Vec3];
        const face = v3.cross(v3.sub(c[1], c[0]), v3.sub(c[2], c[0]));
        const unit: Vec3 = v3.len(face) > 0 ? v3.norm(face) : [0, 1, 0];
        for (let k = 0; k < 3; k++) {
          flat.set(c[k]!, (i + k) * 3);
          n.set(unit, (i + k) * 3);
          if (t) t.set(uvs!.subarray(indices[i + k]! * 2, indices[i + k]! * 2 + 2), (i + k) * 2);
        }
      }
      positions = flat;
      normals = n;
      uvs = t;
      indices = Uint32Array.from({ length: indices.length }, (_, i) => i);
    }
    if (normals.length !== positions.length || (uvs && uvs.length / 2 !== positions.length / 3)) fail('attributes of one shape have different lengths');
    return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: uvs ? Float32Array.from(uvs) : new Float32Array((positions.length / 3) * 2), indices };
  };

  const picture = (t?: Picture): number | undefined => {
    const texture = t && doc.textures?.[t.index];
    return texture ? (texture.extensions?.EXT_texture_webp?.source ?? texture.source) : undefined;
  };
  const materials = (doc.materials ?? []).map((m): GltfMaterial => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const x = m.extensions ?? {};
    const base = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const glow = x.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
    const out: GltfMaterial = {
      baseColor: [base[0]!, base[1]!, base[2]!],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: v3.scale(m.emissiveFactor ?? [0, 0, 0], glow),
      ior: x.KHR_materials_ior?.ior ?? 1.5,
    };
    if (m.name) out.name = m.name;
    if (x.KHR_materials_transmission) out.transmission = x.KHR_materials_transmission.transmissionFactor ?? 0;
    if (x.KHR_materials_volume?.attenuationDistance) {
      out.attenuation = x.KHR_materials_volume.attenuationColor ?? [1, 1, 1];
      out.attenuationDistance = x.KHR_materials_volume.attenuationDistance;
    }
    if (x.KHR_materials_clearcoat) {
      out.clearcoat = x.KHR_materials_clearcoat.clearcoatFactor ?? 0;
      out.clearcoatRoughness = x.KHR_materials_clearcoat.clearcoatRoughnessFactor ?? 0;
    }
    // The extension stores 20 divided by the Abbe number; the engine wants the spread of the index.
    if (x.KHR_materials_dispersion?.dispersion) out.dispersion = ((out.ior! - 1) * x.KHR_materials_dispersion.dispersion) / 20;
    // There is no see-through blending, so a blended surface is cut out at half.
    if (m.alphaMode === 'MASK' || m.alphaMode === 'BLEND') out.alphaCutoff = m.alphaMode === 'MASK' ? (m.alphaCutoff ?? 0.5) : 0.5;
    const maps = { colorMap: picture(pbr.baseColorTexture), ormMap: picture(pbr.metallicRoughnessTexture), normalMap: picture(m.normalTexture), emissiveMap: picture(m.emissiveTexture) };
    for (const [k, v] of Object.entries(maps)) if (v !== undefined) out[k as keyof typeof maps] = v;
    if (m.normalTexture?.scale !== undefined) out.normalScale = m.normalTexture.scale;
    return out;
  });

  const parts: GltfPart[] = [];
  const plain = () => {
    const found = materials.findIndex((m) => m.name === 'default material');
    return found >= 0 ? found : materials.push({ name: 'default material', baseColor: [1, 1, 1], metallic: 1, roughness: 1 }) - 1;
  };
  const shapes = new Map<Primitive, Geometry | null>();
  const visit = (index: number, parent: Mat4, path: number[]): void => {
    const n = doc.nodes?.[index] ?? fail(`node ${index} does not exist`);
    if (path.includes(index)) fail(`node ${index} is its own ancestor`);
    const own = n.matrix ? Float32Array.from(n.matrix) : mat4.compose(n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? 1);
    const matrix = mat4.mul(parent, own);
    if (n.mesh !== undefined)
      for (const p of (doc.meshes?.[n.mesh] ?? fail(`mesh ${n.mesh} does not exist`)).primitives) {
        if (!shapes.has(p)) shapes.set(p, geometry(p));
        const shape = shapes.get(p);
        if (!shape?.indices.length) continue;
        if (p.material !== undefined && !doc.materials?.[p.material]) fail(`material ${p.material} does not exist`);
        parts.push({ name: n.name ?? '', geometry: mirrored(matrix) ? flipped(shape) : shape, material: p.material ?? plain(), matrix });
      }
    for (const c of n.children ?? []) visit(c, matrix, [...path, index]);
  };
  const roots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? (doc.nodes ?? []).map((_, i) => i).filter((i) => !doc.nodes!.some((n) => n.children?.includes(i)));
  for (const r of roots) visit(r, mat4.identity(), []);

  const images = await Promise.all((doc.images ?? []).map(async (i): Promise<GltfImage> => {
    const bytes = i.bufferView !== undefined ? slice(i.bufferView).bytes : await fetchUri(i.uri ?? fail('an image has no data'));
    return { bytes, type: i.mimeType ?? /^data:([^;,]+)/.exec(i.uri ?? '')?.[1] ?? '' };
  }));
  return { parts, materials, images };
}

export const mirrored = (m: Mat4): boolean =>
  m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) < 0;
/** A mirroring transform turns triangles inside out; this turns them back. */
export function flipped(g: Geometry): Geometry {
  const indices = g.indices.slice();
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
  return { ...g, indices };
}

/** Puts a parsed model into the scene. `place` moves the whole model. */
export async function addModel(engine: Engine, model: GltfModel, place: Mat4 = mat4.identity()): Promise<Node[]> {
  const layers = new Map<string, Promise<number>>();
  const layer = (image: number, kind: 'color' | 'data'): Promise<number> => {
    const key = `${kind}${image}`;
    if (!layers.has(key)) {
      const i = model.images[image] ?? fail(`image ${image} does not exist`);
      layers.set(key, engine.textures.add('source' in i ? i.source : new Blob([i.bytes as Uint8Array<ArrayBuffer>], { type: i.type }), kind));
    }
    return layers.get(key)!;
  };
  const ids: number[] = [];
  for (const { name: _, ...m } of model.materials) {
    if (m.colorMap !== undefined) m.colorMap = await layer(m.colorMap, 'color');
    if (m.emissiveMap !== undefined) m.emissiveMap = await layer(m.emissiveMap, 'color');
    if (m.normalMap !== undefined) m.normalMap = await layer(m.normalMap, 'data');
    if (m.ormMap !== undefined) m.ormMap = await layer(m.ormMap, 'data');
    ids.push(engine.scene.material(m));
  }
  return model.parts.map((p) => {
    const node = engine.scene.add({ geometry: p.geometry, material: ids[p.material]! });
    node.matrix = mat4.mul(place, p.matrix);
    return node;
  });
}

/** Fetches a .glb or .gltf and adds it to the scene. */
export async function loadModel(engine: Engine, url: string, place?: Mat4): Promise<Node[]> {
  const get = async (u: string) => {
    const r = await fetch(u);
    return r.ok ? r.arrayBuffer() : fail(`${u} answered ${r.status}`);
  };
  const base = new URL(url, location.href);
  return addModel(engine, await parseGLTF(await get(base.href), (uri) => get(new URL(uri, base).href)), place);
}
