#include "scene"
// What moves across the picture while the shutter is open smears along its way.
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var velocityTex: texture_2d<f32>;
@group(1) @binding(2) var depthTex: texture_depth_2d;
@group(1) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
struct Params { shutter: f32, most: f32, pad: vec2f }
@group(1) @binding(4) var<uniform> params: Params;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(dst));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let res = frame.res.xy;
  let q = vec2i(uv * res);
  // The fastest neighbour decides the direction, so that moving things blur past their own edges.
  var vel = textureLoad(velocityTex, q, 0).xy;
  let own = length(vel);
  let zc = textureLoad(depthTex, q, 0);
  let color = textureLoad(src, id.xy, 0).rgb;
  let travel = vel * params.shutter;
  let pixels = length(travel * size);
  if (pixels < 1.0) { textureStore(dst, id.xy, vec4f(color, 1.0)); return; }
  let step = travel * min(1.0, params.most * size.x / pixels);
  let noise = ign(vec2f(id.xy), frame.frame);
  var sum = color * 0.35;
  var total = 0.35;
  for (var i = 0; i < $TAPS; i++) {
    let t = (f32(i) + noise) / f32($TAPS) - 0.5;
    let at = uv + step * t;
    if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) { continue; }
    let r = vec2i(at * res);
    let v = textureLoad(velocityTex, r, 0).xy;
    let z = textureLoad(depthTex, r, 0);
    // Something nearer that stands still on screen (the car) must not bleed into the moving ground.
    let still = 1.0 - sat(length(v) / max(own, 1e-6));
    let w = 1.0 - still * step01(zc, z);
    sum += textureSampleLevel(src, sClamp, at, 0.0).rgb * w;
    total += w;
  }
  textureStore(dst, id.xy, vec4f(sum / total, 1.0));
}
fn step01(back: f32, front: f32) -> f32 { return sat((front - back) / max(back, 1e-6) * 4.0); }
