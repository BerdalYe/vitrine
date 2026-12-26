#include "common"
// How bright the picture is on the whole, eased over time the way an eye gets used to light and dark.
struct Params { ease: f32, a: f32, b: f32, c: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var src: texture_2d<f32>;
@group(1) @binding(2) var<storage, read_write> seen: array<f32>;   // average light, in stops
@compute @workgroup_size(1) fn main() {
  let size = vec2f(textureDimensions(src));
  var sum = 0.0;
  var total = 0.0;
  for (var y = 0; y < 12; y++) {
    for (var x = 0; x < 16; x++) {
      let uv = (vec2f(f32(x), f32(y)) + 0.5) / vec2f(16.0, 12.0);
      let c = textureLoad(src, vec2i(uv * size), 0).rgb;
      // What one looks at counts more than the edges.
      let q = (uv - vec2f(0.5, 0.52)) * vec2f(1.5, 1.8);
      let w = exp(-dot(q, q) * 1.6) + 0.12;
      sum += log2(max(luminance(c), 1e-4)) * w;
      total += w;
    }
  }
  seen[0] = mix(seen[0], sum / total, params.ease);
}
