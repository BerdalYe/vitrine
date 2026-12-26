#include "scene"
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@group(1) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let z = textureLoad(depthTex, vec2i(uv * frame.res.xy), 0);
  let d = select(1e3, linearDepth(z), z > 0.0);
  let s = frame.lens.y;
  // Thin lens: blur disc radius measured on the focal plane, then in half-resolution pixels.
  let perPixel = s * 2.0 * frame.tanY / f32(size.y);
  let coc = clamp(frame.lens.x * (d - s) / d / perPixel, -$RADIUS, $RADIUS);
  let t = 0.5 / vec2f(textureDimensions(src));
  var c = vec3f(0.0);
  var w = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let o = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
    let q = textureSampleLevel(src, sClamp, uv + o * t, 0.0).rgb;
    let k = 1.0 / (1.0 + max3(q) * 0.2);
    c += q * k;
    w += k;
  }
  textureStore(dst, id.xy, vec4f(c / w, coc));
}
