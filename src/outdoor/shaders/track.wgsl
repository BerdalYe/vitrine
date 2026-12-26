// Presses wheels and the belly of the car into a picture of the snow around it. The picture repeats every 64 m and
// follows the car. Red: how deep, green: how much is pushed up, blue: how hard it is packed. See trail.ts for the scales.
const SIZE = 64.0;
const DEEPEST = 0.5;
const HIGHEST = 0.25;
struct Out { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) inst: u32 }

#if SNOW
// New snow falls in: everything gets a little shallower, and what is packed is covered much sooner than it is filled.
@vertex fn vs(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(f32(id & 1u) * 4.0 - 1.0, f32(id >> 1u) * 4.0 - 1.0, 0.5, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 1.0, 4.0, 1.0) / 255.0; }
#else
#if ERASE
@group(1) @binding(0) var<storage, read> rects: array<vec4f, 2>;
@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f {
  let r = rects[inst / 4u];
  let copy = vec2f(f32(inst & 1u), f32((inst >> 1u) & 1u));
  let c = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1))[id];
  let t = mix(r.xy, r.zw, c) / SIZE - floor(r.xy / SIZE + 1e-4) - copy;
  return vec4f(t.x * 2.0 - 1.0, 1.0 - t.y * 2.0, 0.5, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }
#else
struct Mark { a: vec2f, b: vec2f, depth: f32, heap: f32, along: f32, half: f32, pack: f32, body: f32, lean: f32, spare: f32 }
@group(1) @binding(0) var<storage, read> marks: array<Mark>;
#if !FLAT
#include "swept"
// What it is pressed into, see landInfo in outdoor.ts and snow.wgsl.
@group(1) @binding(2) var landTex: texture_2d<f32>;
@group(1) @binding(3) var snowTex: texture_2d_array<f32>;
@group(1) @binding(4) var sClamp: sampler;
@group(1) @binding(5) var sWrap: sampler;
const LAND = 3200.0;
/// Snow on a lake is no deeper than this, metres.
const ON_ICE = 0.045;
#endif
#if CLIP
@group(1) @binding(1) var<storage, read> rects: array<vec4f, 2>;
fn inside(r: vec4f, p: vec2f) -> bool { return all(p >= r.xy) && all(p < r.zw); }
#endif
/// How far beside it the snow is pushed up.
fn verge(m: Mark) -> f32 { return mix(0.17, 0.34, m.body); }

@vertex fn vs(@builtin(vertex_index) id: u32, @builtin(instance_index) inst: u32) -> Out {
  let m = marks[inst / 4u];
  let copy = vec2f(f32(inst & 1u), f32((inst >> 1u) & 1u));
  let c = array<vec2f, 6>(vec2f(-1, 0), vec2f(1, 0), vec2f(1, 1), vec2f(-1, 0), vec2f(1, 1), vec2f(-1, 1))[id];
  let run = m.b - m.a;
  let len = length(run);
  let dir = select(vec2f(1.0, 0.0), run / max(len, 1e-5), len > 1e-4);
  let side = vec2f(-dir.y, dir.x);
  let p = m.a + dir * mix(-m.half, len + m.half, c.y) + side * c.x * (m.half * 1.15 + verge(m));
  let home = floor((min(m.a, m.b) - 1.0) / SIZE);
  // Whatever hangs over the far edge comes back in on the near one.
  let t = p / SIZE - home - copy;
  var o: Out;
  o.pos = vec4f(t.x * 2.0 - 1.0, 1.0 - t.y * 2.0, 0.5, 1.0);
  o.p = p;
  o.inst = inst / 4u;
  return o;
}

fn dice(c: vec2f) -> f32 {
  var h = bitcast<vec2u>(vec2i(c)) * vec2u(1597334677u, 3812015801u);
  let n = (h.x ^ h.y) * 1597334677u;
  return f32((n ^ (n >> 15u)) >> 8u) / 16777216.0;
}
fn grain(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(dice(i), dice(i + vec2f(1, 0)), u.x), mix(dice(i + vec2f(0, 1)), dice(i + vec2f(1, 1)), u.x), u.y);
}

@fragment fn fs(v: Out) -> @location(0) vec4f {
  let m = marks[v.inst];
#if CLIP
  if (!inside(rects[0], v.p) && !inside(rects[1], v.p)) { discard; }
#endif
  let run = m.b - m.a;
  let len = length(run);
  let dir = select(vec2f(1.0, 0.0), run / max(len, 1e-5), len > 1e-4);
  let q = v.p - m.a;
  let s = dot(q, dir);
  let d = dot(q, vec2f(-dir.y, dir.x));
  let past = max(max(-s, s - len), 0.0);
  // Broken edges: snow does not tear along a line.
  let coarse = grain(v.p * 9.0);
  let fine = grain(v.p * 27.0 + 7.3);
  let ragged = (coarse - 0.5) * mix(0.035, 0.09, m.body) * smoothstep(0.02, 0.1, m.depth) + (fine - 0.5) * 0.012;
  // A round tyre ends round, a flat belly ends flat.
  let x = length(vec2f(d, past)) + ragged;
  let wall = mix(0.022, 0.085, m.body);
  let floorish = 1.0 - smoothstep(m.half - wall * 0.6, m.half + wall * 0.4, x);
#if FLAT
  return vec4f(0.0, 0.0, 0.0, floorish * step(past, 0.02));
#else
  // Winter tread: slanted blocks, a groove down the middle.
  let across = abs(d) / m.half;
  let lug = abs(fract((m.along + s) / 0.115 + across * 0.55) - 0.5) * 2.0;
  let tread = mix(smoothstep(0.25, 0.5, lug) * smoothstep(0.05, 0.16, across), 1.0, m.body);
  let depth = max(m.depth - (1.0 - tread) * min(0.013, m.depth * 0.45) - m.body * (coarse - 0.3) * 0.02, 0.0) * floorish;
  // Pushed up beside it: steep towards the track, running out in clods.
  let out = (abs(d) + ragged - m.half) / verge(m);
  let ridge = smoothstep(-0.12, 0.16, out) * pow(clamp(1.0 - out, 0.0, 1.0), 1.4);
  let clods = 0.35 + 1.1 * smoothstep(0.25, 0.85, coarse * 0.65 + fine * 0.35);
  let share = clamp(1.0 + m.lean * sign(d) * 1.0, 0.0, 1.7) * step(past, 0.012);
  let pack = m.pack * floorish * mix(0.75, 1.0, tread);
  let heap = m.heap * ridge * clods * share;
  // On a lake a wheel goes through the little snow there is, and bare ice takes no mark at all.
  let lake = clamp((textureSampleLevel(landTex, sClamp, v.p / LAND + 0.5, 0.0).w - 1.0) * 1.4, 0.0, 1.0);
  let bare = swept(lake, textureSampleLevel(snowTex, sWrap, streak(v.p), 0, 1.0).z, textureSampleLevel(snowTex, sWrap, v.p / 7.3, 2, 1.0).z,
    textureSampleLevel(snowTex, sWrap, v.p / 2.7, 0, 1.0).z);
  let snow = 1.0 - smoothstep(0.1, 0.7, bare);
  return vec4f(min(depth, mix(1.0, ON_ICE, lake)) * snow / DEEPEST, min(heap, mix(1.0, ON_ICE * 0.5, lake)) * snow / HIGHEST, pack * snow, 0.0);
#endif
}
#endif
#endif
