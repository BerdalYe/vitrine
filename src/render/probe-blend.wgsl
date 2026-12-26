#include "lights"
struct Params { rotation: vec4f, first: u32, stride: u32, pad0: u32, pad1: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> rays: array<vec4f>;
@group(1) @binding(2) var dst: texture_storage_2d<rgba16float, write>;

fn fib(i: u32, n: u32) -> vec3f {
  let z = 1.0 - (2.0 * f32(i) + 1.0) / f32(n);
  let a = f32(i) * 2.399963229728653;
  return vec3f(sqrt(max(0.0, 1.0 - z * z)) * vec2f(cos(a), sin(a)), z);
}
fn rotate(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }

const TILE = $TILE;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dst))) { return; }
  let n = frame.probeCount;
  let tile = id.xy / u32(TILE);
  let c = vec3u(tile.x % n.x, tile.x / n.x, tile.y);
  let probe = c.x + c.y * n.x + c.z * n.x * n.y;
#if DISTANCE
  let old = textureLoad(probeVis, id.xy, 0);
#else
  let old = textureLoad(probeIrr, id.xy, 0);
#endif
  if (probe % params.stride != params.first) { textureStore(dst, id.xy, old); return; }

  // Border texels hold the direction that wraps around from the opposite edge.
  var e = (vec2f(id.xy % u32(TILE)) - 0.5) / f32(TILE - 2) * 2.0 - 1.0;
  if (abs(e.x) > 1.0) { e = vec2f(sign(e.x) * 2.0 - e.x, -e.y); }
  if (abs(e.y) > 1.0) { e = vec2f(-e.x, sign(e.y) * 2.0 - e.y); }
  let N = octDecode(e);

  var sum = vec4f(0.0);
  var total = 0.0;
  let reach = length(frame.probeSpacing) * 1.5;
  for (var i = 0u; i < frame.probeRays; i++) {
    let r = rays[probe * frame.probeRays + i];
    let d = rotate(params.rotation, fib(i, frame.probeRays));
#if DISTANCE
    let w = pow(sat(dot(N, d)), 48.0);
    let t = min(abs(r.w), reach);
    sum += vec4f(t, t * t, 0.0, 0.0) * w;
    total += w;
#else
    let w = sat(dot(N, d));
    if (r.w < 0.0) { continue; }
    sum += vec4f(r.rgb * w, 0.0);
    total += w;
#endif
  }
  if (total < 1e-4) { textureStore(dst, id.xy, old); return; }
  let now = sum / total;
  var k = frame.probeBlend;
#if !DISTANCE
  // React quickly when the light really changed, slowly when it is only noise.
  let change = max3(abs(now.rgb - old.rgb)) / max(max3(max(now.rgb, old.rgb)), 1e-3);
  if (change > 0.6) { k = max(k, 0.12); }
#endif
  textureStore(dst, id.xy, mix(old, now, k));
}
