import type {
  BufferGeometry, Color, InstancedMesh, Material, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, SkinnedMesh, Texture, Vector3,
} from 'three';
import { mat4, type Mat4 } from '../math/mat';
import type { Vec3 } from '../math/vec';
import { flipped, mirrored, type GltfImage, type GltfMaterial, type GltfModel, type GltfPart } from '../loaders/gltf';
import type { Geometry } from '../scene/geometry';

/*
 * Turns objects made with three.js, or loaded by it, into models of this engine. Only types are taken from three.js: whoever
 * calls this brings their own copy, and the engine itself stays without dependencies.
 */

export interface ThreePart extends GltfPart {
  /** The object this came from, and which one of an `InstancedMesh`. */
  from: Mesh;
  instance: number;
  /** `userData.thin` of that object: half the width of a wire or a rod, metres. See `ThingModel`. */
  thin?: number;
  /** `userData.number` of that object. */
  number?: number;
}
export interface ThreeModel extends GltfModel {
  parts: ThreePart[];
  /** What each entry of `materials` was made from. */
  sources: Material[];
  /** What the engine has no way to show, in plain words. Empty when everything came across. */
  left: string[];
}

/** Everything a flag on an object or a material can tell. three.js marks its classes this way so that copies of it get along. */
type Marks = Partial<Record<
  'isMesh' | 'isInstancedMesh' | 'isSkinnedMesh' | 'isLine' | 'isPoints' | 'isSprite' | 'isMeshStandardMaterial' | 'isMeshPhysicalMaterial' | 'isMeshBasicMaterial', boolean>>;
const marks = (o: object) => o as Marks;

const rgb = (c: Color, by = 1): Vec3 => [c.r * by, c.g * by, c.b * by];

export function fromThree(root: Object3D): ThreeModel {
  const out: ThreeModel = { parts: [], materials: [], images: [], sources: [], left: [] };
  const leave = (what: string) => {
    if (!out.left.includes(what)) out.left.push(what);
  };
  root.updateWorldMatrix(true, true);

  const pictures = new Map<unknown, number>();
  const picture = (t: Texture | null | undefined): number | undefined => {
    const source = t?.image as ImageBitmapSource | undefined;
    if (!t || !source) return undefined;
    if ('isCompressedTexture' in t || 'isDataTexture' in t) return void leave('compressed and computed pictures');
    let at = pictures.get(source);
    if (at === undefined) pictures.set(source, (at = out.images.push({ source } satisfies GltfImage) - 1));
    return at;
  };

  const known = new Map<Material, number>();
  const material = (m: Material): number => {
    let at = known.get(m);
    if (at === undefined) {
      known.set(m, (at = out.materials.push(convert(m, picture, leave)) - 1));
      out.sources.push(m);
    }
    return at;
  };

  const shapes = new Map<string, Geometry[]>();
  root.traverse((o) => {
    const is = marks(o);
    if (is.isLine || is.isPoints || is.isSprite) return leave('lines, points and sprites');
    if (!is.isMesh) return;
    const mesh = o as Mesh;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const g = mesh.geometry as BufferGeometry;
    // Where a picture sits on a surface belongs to the material in three.js, and to the shape here.
    list.forEach((m, slot) => {
      const lead = leading(m);
      lead?.updateMatrix();
      const key = [g.id, slot, list.length, m.side, m.vertexColors, lead ? [lead.flipY, lead.channel, ...lead.matrix.elements] : '', is.isSkinnedMesh || mesh.morphTargetInfluences?.length ? o.id : ''].join();
      if (!shapes.has(key)) shapes.set(key, [shapeOf(mesh, list.length > 1 ? slot : -1, lead)]);
      const shape = shapes.get(key)![0]!;
      if (!shape.indices.length) return;
      if (m.vertexColors && g.getAttribute('color')) leave('colours painted on corners');
      const count = is.isInstancedMesh ? (o as InstancedMesh).count : 1;
      const own = { elements: new Array<number>(16) } as unknown as Matrix4;
      for (let i = 0; i < count; i++) {
        let matrix: Mat4 = Float32Array.from(o.matrixWorld.elements);
        if (is.isInstancedMesh) {
          const e = (o as InstancedMesh).instanceMatrix.array;
          for (let k = 0; k < 16; k++) own.elements[k] = e[i * 16 + k]!;
          matrix = mat4.mul(matrix, Float32Array.from(own.elements));
        }
        out.parts.push({ name: o.name, geometry: turned(shape, matrix), material: material(m), matrix, from: mesh, instance: i, ...tagged(o, 'thin'), ...tagged(o, 'number') });
      }
    });
  });
  return out;
}

/** A number that whoever built an object has left on it. */
const tagged = <K extends string>(o: Object3D, k: K): Partial<Record<K, number>> => (typeof o.userData[k] === 'number' ? ({ [k]: o.userData[k] } as Record<K, number>) : {});

const turns = new WeakMap<Geometry, Geometry>();
/** The shape itself, or, under a transform that mirrors it, one with its faces the right way out. */
function turned(shape: Geometry, matrix: Mat4): Geometry {
  if (!mirrored(matrix)) return shape;
  let other = turns.get(shape);
  if (!other) turns.set(shape, (other = flipped(shape)));
  return other;
}

/** The picture whose place on the surface counts for all pictures of a material. */
function leading(m: Material): Texture | null {
  const s = m as MeshStandardMaterial;
  return s.map ?? s.normalMap ?? s.roughnessMap ?? s.metalnessMap ?? s.emissiveMap ?? s.aoMap ?? null;
}

function shapeOf(mesh: Mesh, slot: number, lead: Texture | null): Geometry {
  const g = mesh.geometry as BufferGeometry;
  const at = g.getAttribute('position');
  const count = at.count;
  const positions = new Float32Array(count * 3);
  const posed = marks(mesh).isSkinnedMesh || (mesh.morphTargetInfluences?.some((x) => x !== 0) ?? false);
  if (marks(mesh).isSkinnedMesh) (mesh as SkinnedMesh).skeleton.update();
  // The attribute may be packed or lie among others, so every number is asked for.
  const v = { x: 0, y: 0, z: 0 };
  const spot = posed ? new (mesh.position.constructor as new () => Vector3)() : null;
  for (let i = 0; i < count; i++) {
    if (spot) mesh.getVertexPosition(i, spot);
    else [v.x, v.y, v.z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const p = spot ?? v;
    positions.set([p.x, p.y, p.z], i * 3);
  }

  const index = g.getIndex();
  const total = index ? index.count : count;
  const from = Math.max(g.drawRange.start, 0);
  const to = Math.min(total, from + g.drawRange.count);
  const runs = slot < 0 ? [[from, to] as const] : g.groups.filter((r) => (r.materialIndex ?? 0) === slot).map((r) => [Math.max(from, r.start), Math.min(to, r.start + r.count)] as const);
  const list: number[] = [];
  for (const [a, b] of runs) for (let i = a; i + 2 < b; i += 3) for (let k = 0; k < 3; k++) list.push(index ? index.getX(i + k) : i + k);
  const indices = Uint32Array.from(list);

  const given = posed ? undefined : g.getAttribute('normal');
  const normals = new Float32Array(count * 3);
  if (given) for (let i = 0; i < count; i++) normals.set([given.getX(i), given.getY(i), given.getZ(i)], i * 3);
  else smooth(positions, indices, normals);

  const uvs = new Float32Array(count * 2);
  const uv = g.getAttribute(lead?.channel ? `uv${lead.channel}` : 'uv');
  if (uv) {
    const m = lead?.matrix.elements ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let i = 0; i < count; i++) {
      const [x, y] = [uv.getX(i), uv.getY(i)];
      const down = m[1]! * x + m[4]! * y + m[7]!;
      uvs[i * 2] = m[0]! * x + m[3]! * y + m[6]!;
      // Pictures here start at the top. three.js turns them upside down on the way to the graphics chip unless told not to.
      uvs[i * 2 + 1] = !lead || lead.flipY ? 1 - down : down;
    }
  }
  return { positions, normals, uvs, indices };
}

function smooth(p: Float32Array, indices: Uint32Array, out: Float32Array): void {
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i]! * 3, indices[i + 1]! * 3, indices[i + 2]! * 3];
    const e = [0, 1, 2].map((k) => p[b + k]! - p[a + k]!) as Vec3;
    const f = [0, 1, 2].map((k) => p[c + k]! - p[a + k]!) as Vec3;
    const n: Vec3 = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    for (const at of [a, b, c]) for (let k = 0; k < 3; k++) out[at + k]! += n[k]!;
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!);
    if (l > 0) for (let k = 0; k < 3; k++) out[i + k]! /= l;
    else out[i + 1] = 1;
  }
}

function convert(m: Material, picture: (t: Texture | null | undefined) => number | undefined, leave: (what: string) => void): GltfMaterial {
  const out: GltfMaterial = {};
  if (m.name) out.name = m.name;
  if (m.alphaTest > 0) out.alphaCutoff = m.alphaTest;
  const is = marks(m);
  if (is.isMeshBasicMaterial) {
    // Shown as it is, whatever the light: a surface that glows in its own colour.
    const b = m as MeshStandardMaterial;
    return { ...out, baseColor: [0, 0, 0], roughness: 1, emissive: rgb(b.color), ...put({ emissiveMap: picture(b.map) }) };
  }
  const s = m as MeshStandardMaterial;
  Object.assign(out, { baseColor: s.color ? rgb(s.color) : [0.8, 0.8, 0.8], metallic: 0, roughness: 0.6 });
  if (!is.isMeshStandardMaterial) {
    leave(`${m.type} is shown as a plain dull surface`);
    return Object.assign(out, put({ colorMap: picture(s.map) }));
  }
  Object.assign(out, { metallic: s.metalness, roughness: s.roughness, emissive: rgb(s.emissive, s.emissiveIntensity) });
  Object.assign(out, put({ colorMap: picture(s.map), normalMap: picture(s.normalMap), emissiveMap: picture(s.emissiveMap) }));
  if (s.normalMap) out.normalScale = Math.abs(s.normalScale.x);
  // One picture holds all three here: hollows, roughness, metal.
  const orm = s.roughnessMap ?? s.metalnessMap ?? s.aoMap;
  if (orm) {
    if ([s.roughnessMap, s.metalnessMap, s.aoMap].some((t) => t && t.image !== orm.image)) leave('separate pictures for roughness, metal and hollows: only the first is used');
    else Object.assign(out, put({ ormMap: picture(orm) }));
  }
  if (is.isMeshPhysicalMaterial) {
    const p = m as MeshPhysicalMaterial;
    out.ior = p.ior;
    if (p.transmission > 0) {
      out.transmission = p.transmission;
      // Walls without thickness let light straight through.
      if (p.thickness === 0) out.thin = true;
      else if (Number.isFinite(p.attenuationDistance)) Object.assign(out, { attenuation: rgb(p.attenuationColor), attenuationDistance: p.attenuationDistance });
      if (p.dispersion > 0) out.dispersion = ((p.ior - 1) * p.dispersion) / 20;
    }
    if (p.clearcoat > 0) Object.assign(out, { clearcoat: p.clearcoat, clearcoatRoughness: p.clearcoatRoughness });
    if (p.sheen > 0 || p.iridescence > 0 || p.anisotropy > 0) leave('sheen, iridescence and brushed metal');
  }
  if (m.transparent && m.opacity < 1 && !out.transmission) leave('see-through surfaces that are not glass');
  return out;
}

/** Without the entries that have no value. */
function put<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
