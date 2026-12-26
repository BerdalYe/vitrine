#include "scene"
// Horizon-based ambient occlusion: how much of the cosine-weighted hemisphere nearby geometry hides.
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var normalTex: texture_2d<f32>;
@group(1) @binding(2) var dst: texture_storage_2d<rgba16float, write>;

fn posAt(px: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(depthTex));
  let p = clamp(px, vec2f(0.0), size - 1.0);
  let z = textureLoad(depthTex, vec2i(p), 0);
  return worldFromDepth((floor(p) + 0.5) / size, max(z, 1e-6));
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let full = vec2f(textureDimensions(depthTex));
  let px = (vec2f(id.xy) + 0.5) * full / vec2f(size);
  let z = textureLoad(depthTex, vec2i(px), 0);
  if (z <= 0.0) { textureStore(dst, id.xy, vec4f(1.0, 0.0, 0.0, 0.0)); return; }
  let P = posAt(px);
  let N = octDecode(textureLoad(normalTex, vec2i(px), 0).xy);
  let V = normalize(frame.camPos - P);
  let dist = linearDepth(z);
  let radius = 0.55;
  let rpx = min(radius / (dist * frame.lens.z), 0.25 * full.y);
  let n0 = ign(vec2f(id.xy), frame.frame);
  let n1 = fract(n0 * 7.31 + 0.41);
  var vis = 0.0;
  const SLICES = 2;
  for (var s = 0; s < SLICES; s++) {
    let phi = (f32(s) + n0) * PI / f32(SLICES);
    let dir = vec2f(cos(phi), sin(phi));
    let world = frame.camRight * dir.x - frame.camUp * dir.y;
    let plane = normalize(cross(world, V));
    let tangent = cross(V, plane);
    let nProj = N - plane * dot(N, plane);
    let len = max(length(nProj), 1e-4);
    let gamma = sign(dot(nProj, tangent)) * acos(clamp(dot(nProj, V) / len, -1.0, 1.0));
    var h = vec2f(-1.0);
    for (var side = 0; side < 2; side++) {
      let sg = select(-1.0, 1.0, side == 1);
      for (var i = 0; i < $STEPS; i++) {
        let t = (f32(i) + n1) / f32($STEPS);
        let q = posAt(px + dir * sg * max(t * t * rpx, f32(i) + 1.5));
        let d = q - P;
        let l = length(d);
        let c = dot(d, V) / max(l, 1e-5);
        let fall = sat(l / radius * 1.6 - 0.6);
        h[side] = max(h[side], mix(c, -1.0, fall));
      }
    }
    let h0 = gamma + max(-acos(h.x) - gamma, -PI * 0.5);
    let h1 = gamma + min(acos(h.y) - gamma, PI * 0.5);
    let sinG = sin(gamma);
    let cosG = cos(gamma);
    vis += len * 0.25 * ((cosG + 2.0 * h0 * sinG - cos(2.0 * h0 - gamma)) + (cosG + 2.0 * h1 * sinG - cos(2.0 * h1 - gamma)));
  }
  textureStore(dst, id.xy, vec4f(sat(vis / f32(SLICES)), dist, 0.0, 0.0));
}
