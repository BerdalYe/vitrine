#include "common"
// Made once: a cube of patterns that fits onto itself on all sides. rgb: eddies, a flow that neither gathers nor thins out.
// a: billows, round and full on one side, thin and frayed on the other.
@group(1) @binding(0) var dst: texture_storage_3d<rgba8unorm, write>;
#if HALF
// And smaller versions of it, for what is far off or looked at in long steps.
@group(1) @binding(1) var src: texture_3d<f32>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  var sum = vec4f(0.0);
  for (var k = 0; k < 8; k++) { sum += textureLoad(src, vec3i(id) * 2 + vec3i(k & 1, (k >> 1) & 1, k >> 2), 0); }
  textureStore(dst, vec3i(id), sum / 8.0);
}
#else
const SIDE = 64.0;
fn rnd3(p: vec3i, period: i32, seed: u32) -> vec3f {
  let q = vec3u((p % period + period) % period);
  let a = pcg(q.x + pcg(q.y + pcg(q.z + seed * 101u)));
  let b = pcg(a + 17u);
  return vec3f(u2f(a), u2f(b), u2f(pcg(b + 31u)));
}
fn smoothly(p: vec3f, period: i32, seed: u32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var sum = 0.0;
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, k >> 2);
    let w = mix(1.0 - u, u, vec3f(o));
    sum += dot(rnd3(i + o, period, seed) * 2.0 - 1.0, f - vec3f(o)) * w.x * w.y * w.z;
  }
  return sum;
}
fn potential(p: vec3f) -> vec3f {
  var a = vec3f(0.0);
  for (var k = 0u; k < 3u; k++) { a[k] = smoothly(p * 4.0, 4, k + 1u) + 0.4 * smoothly(p * 8.0, 8, k + 4u) + 0.16 * smoothly(p * 16.0, 16, k + 7u); }
  return a;
}
/// Distance to the nearest of a cloud of points, 0..1.
fn cells(p: vec3f, period: i32, seed: u32) -> f32 {
  let q = p * f32(period);
  let i = vec3i(floor(q));
  var least = 1.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let o = i + vec3i(x, y, z);
    let d = vec3f(o) + rnd3(o, period, seed) - q;
    least = min(least, dot(d, d));
  } } }
  return sqrt(least);
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + 0.5) / SIDE;
  let e = 0.5 / SIDE;
  let dx = potential(p + vec3f(e, 0.0, 0.0)) - potential(p - vec3f(e, 0.0, 0.0));
  let dy = potential(p + vec3f(0.0, e, 0.0)) - potential(p - vec3f(0.0, e, 0.0));
  let dz = potential(p + vec3f(0.0, 0.0, e)) - potential(p - vec3f(0.0, 0.0, e));
  let curl = vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e) / 11.0;
  let round = 1.0 - (cells(p, 4, 21u) * 0.58 + cells(p, 8, 22u) * 0.28 + cells(p, 16, 23u) * 0.14);
  let soft = smoothly(p * 4.0, 4, 31u) * 0.5 + smoothly(p * 8.0, 8, 32u) * 0.3 + smoothly(p * 16.0, 16, 33u) * 0.2;
  textureStore(dst, vec3i(id), vec4f(clamp(curl, vec3f(-1.0), vec3f(1.0)) * 0.5 + 0.5, sat((round + soft * 0.55 - 0.32) * 2.1)));
}
#endif
