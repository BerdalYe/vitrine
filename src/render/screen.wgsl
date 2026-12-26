#include "scene"
// Copies the lit picture and marks pixels covered by things the ray tracer cannot see.
struct Params { material: u32, a: u32, b: u32, c: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var src: texture_2d<f32>;
@group(1) @binding(2) var depthTex: texture_depth_2d;
@group(1) @binding(3) var albedoTex: texture_2d<f32>;
@group(1) @binding(4) var colorOut: texture_storage_2d<rgba16float, write>;
@group(1) @binding(5) var depthOut: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(src))) { return; }
  let mark = f32(u32(textureLoad(albedoTex, id.xy, 0).a * 255.0 + 0.5) == params.material);
  let z = textureLoad(depthTex, id.xy, 0);
  textureStore(colorOut, id.xy, vec4f(textureLoad(src, id.xy, 0).rgb, 1.0));
  textureStore(depthOut, id.xy, vec4f(linearDepth(z), select(0.0, mark, z > 0.0), 0.0, 0.0));
}
