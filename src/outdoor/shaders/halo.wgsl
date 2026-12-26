#include "scene"
// The air around street lamps, lit by them; with STAR, what the lens and the dirty windscreen make of the bright spot.
struct Post { foot: vec3f, power: f32, head: vec3f, cable: f32 }
@group(1) @binding(0) var<storage, read> posts: array<Post>;
@group(1) @binding(1) var depthTex: texture_depth_2d;
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) head: vec4f, @location(2) c: vec2f, @location(3) @interpolate(flat) light: vec3f }
#if STAR
// The car's lamps in the world; their colour, and how many posts come first; how much of a film camera the lens is.
struct Own { at: array<vec4f, 4>, light: vec4f, film: vec4f }
@group(1) @binding(2) var<uniform> own: Own;
fn seen(at: vec2f, depth: f32) -> f32 {
  let size = vec2f(textureDimensions(depthTex));
  let r = max(0.16 / depth / frame.tanY * 0.5, 1.5 / size.y);
  var sum = 0.0;
  for (var i = 0; i < 9; i++) {
    let o = vogel(f32(i), 9.0, 0.7) * r * vec2f(frame.tanY / frame.tanX, 1.0);
    let uv = at + o;
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { continue; }
    sum += select(0.0, 1.0, linearDepth(textureLoad(depthTex, vec2i(uv * size), 0)) > depth - 0.7);
  }
  return sum / 9.0;
}
#endif
const REACH = 19.0;
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
#if STAR
  let mine = f32(inst) >= own.light.w;
  var q: Post;
  if (mine) { q.head = own.at[inst - u32(own.light.w)].xyz; q.power = own.at[inst - u32(own.light.w)].w; } else { q = posts[inst]; }
#else
  let mine = false;
  let q = posts[inst];
#endif
  let c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1))[id];
  let rel = q.head - frame.camPos;
  let dist = length(rel);
  var o: Out;
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  o.head = vec4f(q.head, q.power);
  o.c = c;
  o.light = frame.street.rgb;
  if ((!mine && frame.street.w <= 0.0) || dist > 900.0) { return o; }
#if STAR
  let s = frame.viewProjClean * vec4f(q.head, 1.0);
  if (s.w < 0.5) { return o; }
  let at = s.xy / s.w;
  if (max(abs(at.x), abs(at.y)) > 1.05) { return o; }
  let share = seen(vec2f(at.x, -at.y) * 0.5 + 0.5, s.w);
  if (share <= 0.0) { return o; }
  // Seen from the side or from above the lamp is dark.
  let down = -rel.y / dist;
  var shine = lampShape(max(-down, 0.12));
  if (mine) {
    // Straight into the beam they dazzle; a few steps to the side they are only bright glass.
    let into = sat(dot(-rel / dist, frame.lampDir.xyz));
    shine = 0.012 + 0.10 * pow(into, 8.0) + 0.9 * pow(into, 60.0);
    o.light = own.light.rgb;
  }
  shine *= exp(-hazeDepth(frame.camPos, rel / dist, dist));
  o.head.w = q.power * share * shine / (1.0 + sq(dist / 26.0));
  let size = vec2f(1.15, 0.8) * mix(1.0, 1.5, frame.forest.z);
  o.pos = vec4f(at + c * size * vec2f(1.0, 1.0), 0.0, 1.0);
  o.uv = c * size * vec2f(frame.tanX, frame.tanY);
#else
  if (dist < REACH * 1.5) {
    o.pos = vec4f(c, 0.0, 1.0);          // close by, the glow may be anywhere in the picture
  } else {
    let s = frame.viewProjClean * vec4f(q.head + (frame.camRight * c.x + frame.camUp * c.y) * REACH * 1.12, 1.0);
    if (s.w < 0.5) { return o; }
    o.pos = vec4f(s.xy / s.w, 0.0, 1.0);
  }
  o.uv = vec2f(o.pos.x, -o.pos.y) * 0.5 + 0.5;
#endif
  return o;
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
#if STAR
  // Angles from the middle of the lamp, radians.
  let p = v.uv;
  let r = length(p);
  let edge = sq(sat(1.0 - max(abs(v.c.x), abs(v.c.y))));
  // An eye, or a good lens, sees a round glow that is strong at the lamp and soon faint; dirt on the windscreen spreads it.
  let glass = frame.forest.z;
  var k = 0.00055 / (0.0006 + r * r) * (0.13 + 0.15 * glass);
  k += exp(-r * 22.0) * 0.022 + exp(-r * 6.0) * (0.008 + 0.020 * glass);
  // Rays from the blades of the aperture and a level streak belong to film cameras. They are there only for those who ask.
  if (own.film.x > 0.0) {
    let a = atan2(p.y, p.x) + 0.35;
    // Rays are never alike: some long, some hardly there.
    let uneven = 0.55 + 0.45 * sin(a * 2.0 + v.head.x) * sin(a * 5.0 + v.head.z);
    k += own.film.x * pow(abs(cos(a * 3.0)), 40.0) * uneven * exp(-r * 34.0) * 0.10;
    k += own.film.x * 0.0010 / (0.0010 + p.y * p.y * 900.0) * exp(-abs(p.x) * 6.0) * 0.02;
  }
  return vec4f(v.light * v.head.w * k * edge * 0.055, 0.0);
#else
  let ray = viewRay(v.uv);
  let long = length(ray);
  let d = ray / long;
  let z = textureLoad(depthTex, vec2i(v.uv * vec2f(textureDimensions(depthTex))), 0);
  let end = select(linearDepth(z), 3000.0, z <= 0.0) * long;
  let o = v.head.xyz - frame.camPos;
  let mid = dot(o, d);
  let h = sqrt(max(dot(o, o) - mid * mid, 0.0025));
  if (h > REACH) { discard; }
  // Steps of equal angle as seen from the lamp put the work where the light is.
  let a0 = atan(-mid / h);
  let a1 = atan((end - mid) / h);
  if (a1 <= a0) { discard; }
  let noise = ign(v.pos.xy, frame.frame);
  var sum = 0.0;
  for (var i = 0; i < 6; i++) {
    let a = mix(a0, a1, (f32(i) + noise) / 6.0);
    let t = mid + h * tan(a);
    let q = frame.camPos + d * t - v.head.xyz;
    let r = h / cos(a);
    let way = q / r;
    // Light that goes on nearly the way it came is stronger than what turns back.
    let phase = 0.55 + 0.9 * pow(sat(0.5 - 0.5 * dot(way, d)), 3.0) ;
    let window = sq(sat(1.0 - sq(r / REACH)));
    sum += (lampShape(-way.y) + 0.10) * phase * window * exp(-hazeDepth(frame.camPos, d, max(t, 0.0)));
  }
  let glow = frame.street.rgb * v.head.w * sum / 6.0 * (a1 - a0) / h * frame.night.x / (4.0 * PI);
  return vec4f(glow, 1.0);
#endif
}
