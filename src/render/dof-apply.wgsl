#include "common"
@group(1) @binding(0) var sharp: texture_2d<f32>;
@group(1) @binding(1) var blurred: texture_2d<f32>;
@group(1) @binding(2) var smp: sampler;
@group(1) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(dst));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let t = 1.0 / vec2f(textureDimensions(blurred));
  var b = textureSampleLevel(blurred, smp, uv, 0.0) * 0.4;
  for (var i = 0u; i < 4u; i++) {
    let o = (vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0) * 0.75;
    b += textureSampleLevel(blurred, smp, uv + o * t, 0.0) * 0.15;
  }
  let s = textureLoad(sharp, id.xy, 0).rgb;
  textureStore(dst, id.xy, vec4f(mix(s, b.rgb, smoothstep(0.02, 0.45, b.a)), 1.0));
}
