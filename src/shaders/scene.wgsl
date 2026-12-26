#include "common"

struct RectLight {
  center: vec3f, halfU: f32,
  u: vec3f, halfV: f32,
  v: vec3f, visible: f32,
  n: vec3f, layer: f32,          // shadow map layer, or -1
  radiance: vec3f, near: f32,
  shadow: mat4x4f,
  shadowRight: vec3f, shadowScale: f32,  // 1 / (2 tan(half fov))
  shadowUp: vec3f, subjectNear: f32,
}
struct Sun {
  dir: vec3f, tanRadius: f32,    // towards the sun
  irradiance: vec3f, layer: f32,
  shadow: mat4x4f,
  extent: vec4f,                 // map width in metres, depth range, texel size, enabled
  winMid: vec4f, winRight: vec4f, winUp: vec4f,   // window: centre and on, axes and half sizes
  bars: vec4f,                   // panes across, panes up, half width of a bar
}
struct Frame {
  viewProj: mat4x4f,             // with sub-pixel jitter
  viewProjClean: mat4x4f,
  prevViewProj: mat4x4f,
  camPos: vec3f, time: f32,
  camRight: vec3f, tanX: f32,
  camUp: vec3f, tanY: f32,
  camFwd: vec3f, near: f32,
  res: vec4f,                    // render width, height, 1/width, 1/height
  outRes: vec4f,
  jitter: vec2f, shift: vec2f,   // NDC
  frame: u32, lightCount: u32, instanceCount: u32, probesReady: u32,
  fogAlbedo: vec3f, fogDensity: f32,
  fog: vec4f,                    // phase g, height falloff, base height, dust scale
  lens: vec4f,                   // aperture radius, focus distance, pixel angle, exposure
  env: vec4f,                    // intensity, spec mips, camera sees env, dt
  probeOrigin: vec3f, probeBlend: f32,
  probeSpacing: vec3f, probeNormalBias: f32,
  probeCount: vec3u, probeRays: u32,
  water: vec4f,                  // level, enabled, amplitude, depth
  caustic: vec4f,                // patch centre xz, half size, receiver height
  causticOn: vec4f,              // enabled, glass instance
  dustMin: vec3f, padA: f32,
  dustSize: vec3f, padB: f32,
  user: array<vec4f, 4>,         // free for surface programs, set from script
  sun: Sun,
  lights: array<RectLight, 3>,
}
struct Instance {
  m0: vec4f, m1: vec4f, m2: vec4f,      // object to world, rows
  i0: vec4f, i1: vec4f, i2: vec4f,      // world to object, rows
  p0: vec4f, p1: vec4f, p2: vec4f,      // last frame's object to world
  material: u32, firstIndex: u32, bvhRoot: u32, flags: u32,
  params: vec4f,
}
struct Material {
  baseColor: vec3f, metallic: f32,
  emissive: vec3f, roughness: f32,
  attenuation: vec3f, attenuationDistance: f32,
  scatter: vec3f, subsurface: f32,
  ior: f32, transmission: f32, clearcoat: f32, clearcoatRoughness: f32,
  colorMap: i32, normalMap: i32, ormMap: i32, emissiveMap: i32,
  program: u32, normalScale: f32, dispersion: f32, alphaCutoff: f32,
  params: vec4f,
}
struct BvhNode { lo: vec3f, left: u32, hi: vec3f, count: u32 }

const FLAG_OPAQUE = 1u;
const FLAG_GLASS = 2u;
const FLAG_NO_SHADOW = 4u;
const FLAG_WATER = 8u;
const FLAG_CUTOUT = 16u;
const FLAG_GLOW = 32u;
const FLAG_THIN = 64u;

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> vertices: array<vec4f>;
@group(0) @binding(2) var<storage, read> indices: array<u32>;
@group(0) @binding(3) var<storage, read> bvh: array<BvhNode>;
@group(0) @binding(4) var<storage, read> instances: array<Instance>;
@group(0) @binding(5) var<storage, read> materials: array<Material>;
@group(0) @binding(6) var noiseTex: texture_3d<f32>;
@group(0) @binding(7) var envSpec: texture_cube<f32>;
@group(0) @binding(8) var envIrr: texture_cube<f32>;
@group(0) @binding(9) var ltcTex: texture_2d_array<f32>;
@group(0) @binding(10) var colorMaps: texture_2d_array<f32>;
@group(0) @binding(11) var dataMaps: texture_2d_array<f32>;
@group(0) @binding(12) var shadowMaps: texture_depth_2d_array;
@group(0) @binding(13) var probeIrr: texture_2d<f32>;
@group(0) @binding(14) var probeVis: texture_2d<f32>;
@group(0) @binding(15) var causticTex: texture_2d<f32>;
@group(0) @binding(16) var sClamp: sampler;
@group(0) @binding(17) var sRepeat: sampler;
@group(0) @binding(18) var sShadow: sampler_comparison;

fn toWorld(i: u32, p: vec3f) -> vec3f {
  let q = vec4f(p, 1.0);
  return vec3f(dot(instances[i].m0, q), dot(instances[i].m1, q), dot(instances[i].m2, q));
}
fn toWorldPrev(i: u32, p: vec3f) -> vec3f {
  let q = vec4f(p, 1.0);
  return vec3f(dot(instances[i].p0, q), dot(instances[i].p1, q), dot(instances[i].p2, q));
}
fn toObject(i: u32, p: vec3f) -> vec3f {
  let q = vec4f(p, 1.0);
  return vec3f(dot(instances[i].i0, q), dot(instances[i].i1, q), dot(instances[i].i2, q));
}
fn dirToObject(i: u32, d: vec3f) -> vec3f {
  return vec3f(dot(instances[i].i0.xyz, d), dot(instances[i].i1.xyz, d), dot(instances[i].i2.xyz, d));
}
/// Normals transform by the inverse transpose.
fn normalToWorld(i: u32, n: vec3f) -> vec3f {
  return normalize(instances[i].i0.xyz * n.x + instances[i].i1.xyz * n.y + instances[i].i2.xyz * n.z);
}

/// Unnormalised view ray with unit depth along the camera axis, for a [0,1] screen position.
fn viewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) - frame.shift;
  return frame.camFwd + frame.camRight * (ndc.x * frame.tanX) + frame.camUp * (ndc.y * frame.tanY);
}
/// Screen position with this frame's jitter removed.
fn unjitter(uv: vec2f) -> vec2f { return uv - frame.jitter * vec2f(0.5, -0.5); }
fn linearDepth(z: f32) -> f32 { return frame.near / max(z, 1e-7); }
fn worldFromDepth(uv: vec2f, z: f32) -> vec3f {
  return frame.camPos + viewRay(unjitter(uv)) * linearDepth(z);
}
fn projectUv(m: mat4x4f, p: vec3f) -> vec3f {
  let c = m * vec4f(p, 1.0);
  return vec3f(c.x / c.w * 0.5 + 0.5, 0.5 - c.y / c.w * 0.5, c.w);
}

fn noise(p: vec3f, lod: f32) -> vec4f {
  return textureSampleLevel(noiseTex, sRepeat, p, lod) * 2.0 - 1.0;
}
