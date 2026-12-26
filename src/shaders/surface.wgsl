#include "scene"

struct SurfaceIn {
  P: vec3f,          // world position
  O: vec3f,          // object position
  Ng: vec3f,         // geometric normal, world
  N: vec3f,          // interpolated normal, world
  T: vec3f,          // dP/du, for normal maps; need not be unit length
  B: vec3f,          // dP/dv
  uv: vec2f,
  uvDensity: f32,    // uv units per metre
  footprint: f32,    // width of a pixel at the surface, metres
  inst: u32,
}
struct Surface {
  albedo: vec3f,
  roughness: f32,
  metallic: f32,
  N: vec3f,
  emissive: vec3f,
  occlusion: f32,    // small-scale cavity darkening of indirect light
  alpha: f32,
}

/// Tilts a normal by a height field's world-space gradient.
fn bumpNormal(n: vec3f, grad: vec3f) -> vec3f {
  return normalize(n - (grad - n * dot(grad, n)));
}
/// Fades detail finer than a pixel so procedural patterns do not shimmer.
fn detailFade(wavelength: f32, footprint: f32) -> f32 {
  return sat(1.5 - 2.0 * footprint / wavelength);
}

//PROGRAMS

fn evalSurface(s: SurfaceIn) -> Surface {
  let id = instances[s.inst].material;
  let m = materials[id];
  var o: Surface;
  o.albedo = m.baseColor;
  o.roughness = m.roughness;
  o.metallic = m.metallic;
  o.emissive = m.emissive;
  o.N = s.N;
  o.occlusion = 1.0;
  o.alpha = 1.0;
  let lod = log2(max(f32(textureDimensions(colorMaps).x) * s.uvDensity * s.footprint, 1.0));
  if (m.colorMap >= 0) {
    let c = textureSampleLevel(colorMaps, sRepeat, s.uv, m.colorMap, lod);
    o.albedo *= c.rgb;
    o.alpha = c.a;
  }
  if (m.normalMap >= 0) {
    let c = textureSampleLevel(dataMaps, sRepeat, s.uv, m.normalMap, lod).xyz * 2.0 - 1.0;
    let t = normalize(s.T - s.N * dot(s.N, s.T) + vec3f(1e-9));
    let b = cross(s.N, t) * select(-1.0, 1.0, dot(cross(s.N, t), s.B) >= 0.0);
    // glTF normal maps have +Y up while v runs down the image.
    o.N = normalize(t * c.x * m.normalScale - b * c.y * m.normalScale + s.N * c.z);
  }
  if (m.ormMap >= 0) {
    let c = textureSampleLevel(dataMaps, sRepeat, s.uv, m.ormMap, lod);
    o.occlusion = c.r;
    o.roughness *= c.g;
    o.metallic *= c.b;
  }
  if (m.emissiveMap >= 0) { o.emissive *= textureSampleLevel(colorMaps, sRepeat, s.uv, m.emissiveMap, lod).rgb; }
  switch (m.program) {
    //CASES
    default: {}
  }
  o.roughness = clamp(o.roughness, 0.03, 1.0);
  return o;
}
