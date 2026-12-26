#include "common"
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(dst));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let c = textureLoad(src, p, 0).xy;
  var sum = c.x;
  var w = 1.0;
  for (var y = -2; y <= 1; y++) {
    for (var x = -2; x <= 1; x++) {
      if (x == 0 && y == 0) { continue; }
      let s = textureLoad(src, clamp(p + vec2i(x, y), vec2i(0), size - 1), 0).xy;
      let k = exp(-abs(s.y - c.y) / (0.03 * c.y + 0.01));
      sum += s.x * k;
      w += k;
    }
  }
  textureStore(dst, id.xy, vec4f(sum / w, c.y, 0.0, 0.0));
}
