#include "common"
#include "bsdf"
struct Params { a: vec4f, zenith: vec4f, horizon: vec4f, ground: vec4f }
@group(1) @binding(0) var<uniform> params: Params;     // a: mip roughness, mode, source mips
@group(1) @binding(1) var srcCube: texture_cube<f32>;
@group(1) @binding(2) var equirect: texture_2d<f32>;
@group(1) @binding(3) var smp: sampler;
@group(1) @binding(4) var dst: texture_storage_2d_array<rgba16float, write>;

fn faceDir(uv: vec2f, face: u32) -> vec3f {
  let p = uv * 2.0 - 1.0;
  switch (face) {
    case 0u: { return vec3f(1.0, -p.y, -p.x); }
    case 1u: { return vec3f(-1.0, -p.y, p.x); }
    case 2u: { return vec3f(p.x, 1.0, p.y); }
    case 3u: { return vec3f(p.x, -1.0, -p.y); }
    case 4u: { return vec3f(p.x, -p.y, 1.0); }
    default: { return vec3f(-p.x, -p.y, -1.0); }
  }
}
fn sky(d: vec3f) -> vec3f {
  let up = params.horizon.rgb + (params.zenith.rgb - params.horizon.rgb) * pow(sat(d.y), 0.55);
  return mix(params.ground.rgb, up, smoothstep(-0.06, 0.02, d.y));
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst).xy;
  if (any(id.xy >= size)) { return; }
  let N = normalize(faceDir((vec2f(id.xy) + 0.5) / vec2f(size), id.z));
  let mode = u32(params.a.y);
  var c = vec3f(0.0);
  if (mode == 0u) {
    c = sky(N);
  } else if (mode == 1u) {
    let uv = vec2f(atan2(N.z, N.x) / (2.0 * PI) + 0.5, acos(clamp(N.y, -1.0, 1.0)) / PI);
    c = min(textureSampleLevel(equirect, smp, uv, 0.0).rgb, vec3f(2000.0));
  } else {
    let irradiance = mode == 3u;
    let a = sq(params.a.x);
    let b = basis(N);
    let count = 256u;
    var total = 0.0;
    let srcSize = f32(textureDimensions(srcCube).x);
    for (var i = 0u; i < count; i++) {
      let xi = r2(i);
      var l: vec3f;
      var pdf: f32;
      var w = 1.0;
      if (irradiance) {
        l = cosineHemisphere(xi);
        pdf = l.z / PI;
      } else {
        let h = sampleVndf(vec3f(0.0, 0.0, 1.0), a, xi);
        l = reflect(vec3f(0.0, 0.0, -1.0), h);
        if (l.z <= 0.0) { continue; }
        pdf = max(ggxD(h.z, a) * 0.25, 1e-4);
        w = l.z;
      }
      // Pick the mip whose texels cover the solid angle this sample stands for.
      let lod = clamp(0.5 * log2(6.0 * srcSize * srcSize / (4.0 * PI * f32(count) * pdf)) + 0.5, 0.0, params.a.z);
      c += textureSampleLevel(srcCube, smp, b * l, lod).rgb * w;
      total += w;
    }
    c /= max(total, 1e-4);
  }
  textureStore(dst, id.xy, id.z, vec4f(c, 1.0));
}
