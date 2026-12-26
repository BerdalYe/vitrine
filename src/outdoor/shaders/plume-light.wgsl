#include "scene"
#include "plume"
// How much light arrives inside the cloud, for blocks of eight cells: from the sky, the snow and all lamps in rgb; in alpha
// the share of sunlight that comes through the cloud itself and past the trees.
@group(1) @binding(0) var<uniform> plume: Plume;
@group(1) @binding(1) var airTex: texture_3d<f32>;
@group(1) @binding(2) var smp: sampler;
@group(1) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
fn dustAt(p: vec3f) -> f32 {
  let q = p - vec3f(plume.low.x, 0.0, plume.low.y);
  if (any(q.xz < vec2f(plume.cell)) || any(q.xz > plume.size.xz - plume.cell) || q.y > plume.size.y) { return 0.0; }
  return textureSampleLevel(airTex, smp, vec3f(p.x, max(p.y, plume.rise * 0.5), p.z) / plume.size, 0.0).w;
}
/// Dust on the way from a place, along a direction, over the next few metres.
fn dustAlong(p: vec3f, d: vec3f) -> f32 {
  var sum = 0.0;
  var t = plume.cell * 0.8;
  var s = plume.cell * 1.2;
  for (var k = 0; k < 5; k++) {
    sum += dustAt(p + d * t) * s;
    t += s;
    s *= 1.65;
  }
  return sum;
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = vec3i(id);
  let xz = cellPlace(i.xz * 2) + plume.cell * 0.5;
  let h = (f32(i.y) * 2.0 + 1.0) * plume.rise;
  let p = vec3f(xz.x, h, xz.y);
  let place = vec3f(xz.x, groundAt(xz) + h, xz.y);
  if (any(place < plume.lo - 1.0) || any(place > plume.hi + 1.0)) { textureStore(dst, i, vec4f(0.0, 0.0, 0.0, 1.0)); return; }
  let above = dustAlong(p, vec3f(0.0, 1.0, 0.0));
  // Snow swallows hardly any light, it only sends it round: even deep inside a cloud it does not get dark.
  let under = 0.35 + 0.65 * exp(-0.55 * above);
  let open = min(textureSampleLevel(landTex, sClamp, landUv(xz), 0.0).w, 1.0);
  var c = (skyLight(vec3f(0.0, 1.0, 0.0)) * open * under + frame.bounce * 0.8 * (0.5 + 0.5 * under)) * 0.62 / PI;
  c += lampLight(place, vec3f(0.0)) * (0.4 + 0.6 * under) * 1.1 / PI;
  // Where the car keeps a street lamp off, the lit snow all round still shines in.
  c += fromLitSnow(place, vec3f(0.0, -1.0, 0.0)) * (0.5 + 0.5 * under) * 1.1 / PI;
  // The tail lamps shine towards whoever follows, and the crystals pass that on.
  if (frame.pool.w > 0.0) { c += tailLight(place, vec3f(0.0)) * 0.42 / PI; }
  let red = place - plume.tail.xyz;
  c += vec3f(1.0, 0.05, 0.02) * plume.tail.w * 0.13 * exp(-dot(red, red) / 1.1);
  // Fine crystals send most of the light onwards: a cloud glows when the lamp stands behind it.
  let eye = normalize(place - frame.camPos);
  for (var k = 0; k < i32(frame.street.w); k++) {
    let to = frame.heads[k].xyz - place;
    let r2 = dot(to, to);
    if (r2 > 3600.0) { continue; }
    let s = to / sqrt(r2);
    c += frame.street.rgb * frame.heads[k].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * min(phaseHG(dot(eye, s), 0.6), 0.5) * 1.5 * (0.3 + 0.7 * exp(-0.5 * dustAlong(p, s)));
  }
  var sun = 0.0;
  if (frame.sunLight.x > 0.0) {
    let through = dustAlong(p, frame.sunDir);
    sun = sunSeen(place, vec3f(0.0), 0.5) * (0.72 * exp(-through) + 0.28 * exp(-0.22 * through));
  }
  textureStore(dst, i, vec4f(c, sun));
}
