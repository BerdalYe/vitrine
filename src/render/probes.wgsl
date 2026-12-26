#include "radiance"
// Bounce light: every probe looks around with a handful of rays and remembers what it sees.
struct Params { rotation: vec4f, first: u32, stride: u32, pad0: u32, pad1: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read_write> rays: array<vec4f>;   // light, distance

fn fib(i: u32, n: u32) -> vec3f {
  let z = 1.0 - (2.0 * f32(i) + 1.0) / f32(n);
  let a = f32(i) * 2.399963229728653;
  return vec3f(sqrt(max(0.0, 1.0 - z * z)) * vec2f(cos(a), sin(a)), z);
}
fn rotate(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }

@compute @workgroup_size(32) fn main(@builtin(global_invocation_id) id: vec3u) {
  let probe = id.y * params.stride + params.first;
  let n = frame.probeCount;
  if (id.x >= frame.probeRays || probe >= n.x * n.y * n.z) { return; }
  let c = vec3u(probe % n.x, (probe / n.x) % n.y, probe / (n.x * n.y));
  let o = probePosition(c);
  let d = rotate(params.rotation, fib(id.x, frame.probeRays));
  let h = traceRay(o, d, 1e4, FLAG_OPAQUE | FLAG_GLOW);
  var L = vec3f(0.0);
  var t = min(h.t, 1e3);
  // Area lights are sampled directly at every surface, so a ray that meets one adds nothing here.
  var blocked = false;
  for (var i = 0u; i < frame.lightCount; i++) {
    let ln = frame.lights[i].n;
    let dn = dot(d, ln);
    if (dn >= 0.0) { continue; }
    let lt = dot(frame.lights[i].center - o, ln) / dn;
    let q = o + d * lt - frame.lights[i].center;
    if (lt > 0.0 && lt < h.t && abs(dot(q, frame.lights[i].u)) <= frame.lights[i].halfU && abs(dot(q, frame.lights[i].v)) <= frame.lights[i].halfV) { blocked = true; }
  }
  if (h.inst == 0xffffffffu) {
    if (!blocked) { L = envLight(d, 2.0); }
  } else {
    var s = surfaceAt(h, 0.05 * h.t + 0.02);
    if (dot(s.Ng, d) > 0.0) { t = -t * 0.2; }        // inside a solid: mark it, contribute nothing
    else {
      let surf = evalSurface(s);
      L = shadeSecondary(s.P, -d, surf.N, surf);
    }
  }
  rays[probe * frame.probeRays + id.x] = vec4f(min(L, vec3f(200.0)), t);
}
