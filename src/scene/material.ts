import type { Vec3, Vec4 } from '../math/vec';

export interface MaterialParams {
  /** Linear reflectance. */
  baseColor?: Vec3;
  metallic?: number;
  roughness?: number;
  emissive?: Vec3;
  /** 1 = clear glass or liquid; light enters and refracts. */
  transmission?: number;
  ior?: number;
  /** Clear glass so thin that it does not bend the view: a watch crystal, a window pane. Cheap and sharp. */
  thin?: boolean;
  /** Colour that white light becomes after travelling `attenuationDistance` metres inside. */
  attenuation?: Vec3;
  attenuationDistance?: number;
  /** 0..1 share of diffuse light that scatters under the surface: skin, wax, marble, milk. */
  subsurface?: number;
  /** Mean free path per colour channel, metres. Skin is roughly [3.6e-3, 1.4e-3, 0.7e-3]. */
  scatter?: Vec3;
  /** Thin clear lacquer over the base. */
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** Spread of refraction across the spectrum; 0.02 is visible, 0.05 is a prism. */
  dispersion?: number;
  colorMap?: number;
  normalMap?: number;
  normalScale?: number;
  /** Occlusion, roughness, metallic in R, G, B. */
  ormMap?: number;
  emissiveMap?: number;
  alphaCutoff?: number;
  /** Name of a registered surface program. */
  program?: string;
  /** Free values for the surface program. */
  params?: Vec4;
}

export const MATERIAL_FLOATS = 32;

const programs = new Map<string, string>();

/**
 * Adds a procedural surface. The WGSL must define
 * `fn surface_<name>(s: SurfaceIn, m: Material, o: ptr<function, Surface>)`.
 * It runs in every renderer: raster, bounce light, reflections and path tracing.
 */
export function registerSurface(name: string, wgsl: string): void {
  if (!/^[a-z][a-z0-9_]*$/i.test(name)) throw new Error(`Bad surface name "${name}"`);
  if (!wgsl.includes(`fn surface_${name}(`)) throw new Error(`Surface "${name}" must define surface_${name}()`);
  programs.set(name, wgsl);
}

/** Splices registered programs into the surface chunk. */
export function assembleSurface(template: string): string {
  const cases = [...programs.keys()].map((n, i) => `case ${i + 1}u: { surface_${n}(s, m, &o); }`);
  return template.replace('//PROGRAMS', [...programs.values()].join('\n')).replace('//CASES', cases.join('\n    '));
}

export function packMaterial(m: MaterialParams, out: Float32Array, offset: number): void {
  const ints = new Int32Array(out.buffer, out.byteOffset, out.length);
  const program = m.program ? [...programs.keys()].indexOf(m.program) + 1 : 0;
  if (m.program && !program) throw new Error(`Surface program "${m.program}" is not registered`);
  out.set(m.baseColor ?? [0.8, 0.8, 0.8], offset);
  out[offset + 3] = m.metallic ?? 0;
  out.set(m.emissive ?? [0, 0, 0], offset + 4);
  out[offset + 7] = m.roughness ?? 0.5;
  out.set(m.attenuation ?? [1, 1, 1], offset + 8);
  out[offset + 11] = m.attenuationDistance ?? 1;
  out.set(m.scatter ?? [0.004, 0.0015, 0.0008], offset + 12);
  out[offset + 15] = m.subsurface ?? 0;
  out[offset + 16] = m.ior ?? 1.5;
  out[offset + 17] = m.transmission ?? 0;
  out[offset + 18] = m.clearcoat ?? 0;
  out[offset + 19] = m.clearcoatRoughness ?? 0.05;
  ints[offset + 20] = m.colorMap ?? -1;
  ints[offset + 21] = m.normalMap ?? -1;
  ints[offset + 22] = m.ormMap ?? -1;
  ints[offset + 23] = m.emissiveMap ?? -1;
  ints[offset + 24] = program;
  out[offset + 25] = m.normalScale ?? 1;
  out[offset + 26] = m.dispersion ?? 0;
  out[offset + 27] = m.alphaCutoff ?? 0;
  out.set(m.params ?? [0, 0, 0, 0], offset + 28);
}
