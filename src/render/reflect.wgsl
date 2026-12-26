#include "radiance"
// One ray per reflection pixel, following the shape of the highlight.
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var albedoTex: texture_2d<f32>;
@group(1) @binding(2) var normalTex: texture_2d<f32>;
@group(1) @binding(3) var dst: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let full = vec2f(textureDimensions(depthTex));
  let sub = r2(frame.frame);
  let px = min(vec2i((vec2f(id.xy) + sub) * full / vec2f(size)), vec2i(full) - 1);
  let z = textureLoad(depthTex, px, 0);
  let g = textureLoad(normalTex, px, 0);
  let m = materials[u32(textureLoad(albedoTex, px, 0).a * 255.0 + 0.5)];
  var rough = g.z;
  if (m.clearcoat > 0.0) { rough = min(rough, m.clearcoatRoughness); }
  if (z <= 0.0 || rough > 0.5) { textureStore(dst, id.xy, vec4f(0.0, 0.0, 0.0, -1.0)); return; }
  let P = worldFromDepth((vec2f(px) + 0.5) / full, z);
  let N = octDecode(g.xy);
  let V = normalize(frame.camPos - P);
  let b = basis(N);
  let xi = fract(vec2f(ign(vec2f(id.xy), 0u), ign(vec2f(id.xy) + 37.0, 0u)) + r2(frame.frame * 7u + 1u));
  let wi = V * b;
  let h = b * sampleVndf(vec3f(wi.xy, max(wi.z, 0.02)), rough * rough, xi * vec2f(1.0, 0.9));
  var d = reflect(-V, h);
  let below = dot(d, N);
  if (below < 0.01) { d = normalize(d + N * (0.02 - below)); }
  let r = radianceAlong(offsetRay(P, N), d, frame.lens.z + rough * rough, false);
  textureStore(dst, id.xy, vec4f(min(r.L, vec3f(60.0)), r.t));
}
