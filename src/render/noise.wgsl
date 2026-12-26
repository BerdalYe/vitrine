#include "common"
@group(1) @binding(0) var dst: texture_storage_3d<rgba16float, write>;

fn grad(c: vec3i, period: i32) -> vec3f {
  let w = ((c % period) + period) % period;
  let h = hash3(vec3u(w) + vec3u(17u, 59u, u32(period)));
  let z = u2f(h) * 2.0 - 1.0;
  let a = u2f(pcg(h)) * 2.0 * PI;
  return vec3f(sqrt(max(0.0, 1.0 - z * z)) * vec2f(cos(a), sin(a)), z);
}
fn perlin(p: vec3f, period: i32) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var c: array<f32, 8>;
  for (var k = 0; k < 8; k++) {
    let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    c[k] = dot(grad(i + o, period), f - vec3f(o));
  }
  let a = mix(vec4f(c[0], c[2], c[4], c[6]), vec4f(c[1], c[3], c[5], c[7]), u.x);
  let b = mix(a.xz, a.yw, u.y);
  return mix(b.x, b.y, u.z) * 1.5;
}
fn cell(p: vec3f, period: i32) -> f32 {
  let i = vec3i(floor(p));
  var best = 8.0;
  for (var k = 0; k < 27; k++) {
    let c = i + vec3i(k % 3, (k / 3) % 3, k / 9) - 1;
    let w = ((c % period) + period) % period;
    let h = hash3(vec3u(w) + vec3u(3u));
    let q = vec3f(c) + vec3f(u2f(h), u2f(pcg(h)), u2f(pcg(h + 1u))) - p;
    best = min(best, dot(q, q));
  }
  return sqrt(best);
}
/// Tileable fields: broad cloud, cells, fine cloud, folded veins.
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + 0.5) / vec3f(textureDimensions(dst));
  var broad = 0.0;
  var fine = 0.0;
  var veins = 0.0;
  var amp = 0.5;
  for (var o = 0; o < 4; o++) {
    let f = 4 << u32(o);
    broad += perlin(p * f32(f), f) * amp;
    veins += (1.0 - 2.0 * abs(perlin(p * f32(f) + 0.37, f))) * amp;
    amp *= 0.5;
  }
  fine = perlin(p * 24.0, 24) * 0.65 + perlin(p * 48.0, 48) * 0.35;
  let cells = cell(p * 10.0, 10);
  textureStore(dst, id, vec4f(vec3f(broad, 1.0 - cells * 2.0, fine) * 0.5 + 0.5, veins * 0.5 + 0.5));
}
