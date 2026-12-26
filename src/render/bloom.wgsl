#include "common"
// Scatter inside the lens: a wide, energy-preserving blur built from a pyramid.
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
#if UP
@group(1) @binding(2) var base: texture_2d<f32>;
#endif
@group(1) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(dst));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let t = 1.0 / vec2f(textureDimensions(src));
  var c = vec3f(0.0);
#if UP
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let w = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
      c += textureSampleLevel(src, smp, uv + vec2f(f32(x), f32(y)) * t, 0.0).rgb * w;
    }
  }
  c = mix(textureLoad(base, id.xy, 0).rgb, c, 0.62);
#else
  var total = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let s = textureSampleLevel(src, smp, uv + vec2f(f32(x), f32(y)) * t * 1.33, 0.0).rgb;
      var w = f32((2 - abs(x)) * (2 - abs(y)));
#if FIRST
      w /= 1.0 + max3(s) * 0.25;
#endif
      c += s * w;
      total += w;
    }
  }
  c /= total;
#endif
  textureStore(dst, id.xy, vec4f(min(c, vec3f(2000.0)), 1.0));
}
