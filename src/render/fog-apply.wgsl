#include "scene"
#include "froxel"
@group(1) @binding(0) var fogTex: texture_3d<f32>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let z = textureLoad(depthTex, vec2i(v.pos.xy), 0);
  let d = select(FOG_FAR, min(linearDepth(z), FOG_FAR), z > 0.0);
  let n = vec2f(ign(v.pos.xy, frame.frame), ign(v.pos.yx + 5.0, frame.frame)) - 0.5;
  let size = vec3f(textureDimensions(fogTex));
  // Slices store the total up to their far edge, hence the half-slice shift.
  let w = froxelSlice(d) - 0.5 / size.z;
  let f = textureSampleLevel(fogTex, sClamp, vec3f(unjitter(v.uv) + n / size.xy, w), 0.0);
  return f;   // blended as rgb + dst * a
}
