#include "scene"
#include "froxel"
@group(1) @binding(0) var src: texture_3d<f32>;
@group(1) @binding(1) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size.xy)) { return; }
  let stretch = length(viewRay((vec2f(id.xy) + 0.5) / vec2f(size.xy)));
  var L = vec3f(0.0);
  var T = 1.0;
  var z0 = 0.0;
  for (var k = 0u; k < size.z; k++) {
    let z1 = froxelDepth(f32(k + 1u) / f32(size.z));
    let s = textureLoad(src, vec3u(id.xy, k), 0);
    let step = (z1 - z0) * stretch;
    let t = exp(-s.a * step);
    // Exact integral over the slice, stable for any density.
    L += T * s.rgb * (1.0 - t) / max(s.a, 1e-5);
    T *= t;
    textureStore(dst, vec3u(id.xy, k), vec4f(L, T));
    z0 = z1;
  }
}
