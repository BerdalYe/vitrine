#include "scene"
// The cable from one lamp post to the next. The posts themselves are models: see thing.wgsl.
struct Post { foot: vec3f, power: f32, head: vec3f, cable: f32 }
@group(1) @binding(0) var<storage, read> posts: array<Post>;
struct Out { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) prev: vec4f, @location(2) n: vec3f, @location(3) across: f32, @location(4) share: f32 }
const PIECES = 14u;
const THICK = 0.012;
/// Where it hangs on a post: on a hook at the back, away from the road.
fn hook(q: Post) -> vec3f { return q.foot + vec3f(0.0, 7.86, 0.0) - 0.17 * normalize(vec3f(q.head.x - q.foot.x, 0.0, q.head.z - q.foot.z)); }
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let q = posts[inst];
  let c = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1))[id % 6u];
  let k = (f32(id / 6u) + c.y) / f32(PIECES);
  let a = hook(q);
  let b = hook(posts[min(inst + 1u, arrayLength(&posts) - 1u)]);
  let m = mix(a, b, k) - vec3f(0.0, 1.05 * 4.0 * k * (1.0 - k), 0.0);
  let side = normalize(cross(b - a, frame.camPos - m) + vec3f(1e-4, 0.0, 0.0));
  let r = max(THICK, distance(m, frame.camPos) * frame.pixel * 0.6);
  let w = select(m + side * (c.x * 2.0 - 1.0) * r, q.foot, q.cable < 0.5);
  var o: Out;
  o.pos = frame.viewProj * vec4f(w, 1.0);
  o.world = w;
  o.prev = frame.prevViewProj * vec4f(w, 1.0);
  o.n = side;
  o.across = c.x * 2.0 - 1.0;
  o.share = THICK / r;
  return o;
}
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }
@fragment fn fs(v: Out) -> Targets {
  if (v.share < fract(ign(v.pos.xy, frame.frame) * 1.618 + 0.13)) { discard; }
  // A flat strip that is lit as if it were round, with a thin line of rime along its top.
  let eye = normalize(frame.camPos - v.world);
  let n = normalize(v.n * v.across + eye * sqrt(max(1.0 - v.across * v.across, 0.02)));
  let c = mix(vec3f(0.018), vec3f(0.84, 0.86, 0.90), smoothstep(0.55, 0.85, n.y));
  let sun = sunSeen(v.world, n, 0.5);
  var out = c * (frame.sunLight * sun * sat(dot(n, frame.sunDir)) + skyLight(n) * 0.85 + groundLight(n)) / PI;
  out += c * lampLight(v.world, n) / PI;
  return Targets(vec4f(throughAir(out, v.world), 1.0), motion(v.pos.xy, v.prev));
}
