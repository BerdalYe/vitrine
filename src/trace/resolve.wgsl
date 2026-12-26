#include "common"
struct Params { size: vec2u, samples: f32, pad: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> accum: array<vec4f>;
@group(1) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
fn at(p: vec2i) -> vec3f {
  let q = clamp(p, vec2i(0), vec2i(params.size) - 1);
  let c = accum[u32(q.y) * params.size.x + u32(q.x)];
  return c.rgb / max(c.a, 1.0);
}
/// Averages the noise that is left, only across neighbours whose brightness already agrees, and less as
/// samples add up.
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= params.size)) { return; }
  let p = vec2i(id.xy);
  var c = at(p);
  var local = vec3f(0.0);
  var top = vec3f(0.0);
  for (var i = 0; i < 9; i++) {
    if (i == 4) { continue; }
    let s = at(p + vec2i(i % 3, i / 3) - 1);
    local += s;
    top = max(top, s);
  }
  // A lone pixel brighter than everything around it is a rare light path, not a detail.
  c = min(c, top * 1.05);
  local = (local + c) / 9.0;
  let ref0 = luminance(local);
  let tolerance = 1.1 / sqrt(max(params.samples, 1.0)) + 0.012;
  var sum = c;
  var w = 1.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      if (x == 0 && y == 0) { continue; }
      let s = at(p + vec2i(x, y));
      let d = abs(luminance(s) - ref0) / (ref0 + 0.02);
      let k = exp(-sq(d / tolerance)) * exp(-f32(x * x + y * y) * 0.22);
      sum += s * k;
      w += k;
    }
  }
  textureStore(dst, id.xy, vec4f(sum / w, 1.0));
}
