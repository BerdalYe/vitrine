#include "hull"
// Thousands of wisps and crumbs of snow, moved on the graphics chip: thrown up, slowed by the air, carried by the wind,
// and kept out of the car.
struct Grain { p: vec3f, size: f32, v: vec3f, left: f32, age: f32, wisp: f32, seed: f32, life: f32 }
struct Burst {
  at: vec3f, first: f32,        // where from, and which of this frame's new grains is its first
  v: vec3f, count: f32,
  spread: vec3f, size: f32,     // how far apart they begin, and how large the largest are
  scatter: vec3f, life: f32,    // how much their speeds differ, metres a second
}
struct Params {
  dt: f32, head: u32, fresh: u32, bursts: u32,
  wind: vec3f, time: f32,
  max: u32, seed: u32, a: u32, b: u32,
  car: mat4x4f,                 // world to car
  carV: vec3f, c: f32,
}
@group(1) @binding(0) var<storage, read_write> grains: array<Grain>;
@group(1) @binding(1) var<storage, read> bursts: array<Burst>;
@group(1) @binding(2) var<uniform> params: Params;
@group(1) @binding(3) var heightTex: texture_2d<f32>;
@group(1) @binding(4) var hullTex: texture_3d<f32>;
@group(1) @binding(5) var smp: sampler;

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
var<private> dice: u32;
fn rnd() -> f32 { dice = pcg(dice); return f32(dice >> 8u) / 16777216.0; }
/// The share of all that are wisps of powder; the others are crumbs.
const WISPS = 0.36;
/// More of them near the middle than far out.
fn bell() -> vec3f { return vec3f(rnd() + rnd() - 1.0, rnd() + rnd() - 1.0, rnd() + rnd() - 1.0); }

// As in outdoor.wgsl and land.ts.
const GRID = 1280.0;
const STEP = 2.5;
fn groundAt(p: vec2f) -> f32 {
  let q = clamp(p / STEP + GRID * 0.5, vec2f(0.0), vec2f(GRID - 1.01));
  let i = vec2i(q);
  let f = q - vec2f(i);
  let a = textureLoad(heightTex, i, 0).x;
  let b = textureLoad(heightTex, i + vec2i(1, 0), 0).x;
  let c = textureLoad(heightTex, i + vec2i(0, 1), 0).x;
  let d = textureLoad(heightTex, i + vec2i(1, 1), 0).x;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
/// Air is never still: it turns in eddies a metre or two across.
fn eddies(p: vec3f, t: f32) -> vec3f {
  let q = p * 1.7;
  return vec3f(
    sin(q.y * 1.3 + t * 1.9) + cos(q.z * 1.1 - t * 1.4),
    sin(q.z * 1.2 + t * 1.6) * 0.7 + cos(q.x * 1.5 + t * 1.2) * 0.7,
    sin(q.x * 1.4 - t * 1.7) + cos(q.y * 0.9 + t * 1.3)) * 0.5;
}

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= params.max) { return; }
  let k = (i + params.max - params.head) % params.max;
  if (k < params.fresh) {
    dice = pcg(i ^ (params.seed * 1973u));
    for (var j = 0u; j < params.bursts; j++) {
      let b = bursts[j];
      let n = f32(k) - b.first;
      if (n < 0.0 || n >= b.count) { continue; }
      // Snow does not leave one by one: it goes in strands, a dozen and more the same way, some faster and some slower.
      let own = dice;
      dice = pcg(u32(n) / 16u + params.seed * 7919u + j * 131u);
      let strand = bell() * b.scatter;
      let start = bell() * b.spread;
      let push = 0.75 + 0.5 * rnd();
      dice = own;
      var g: Grain;
      g.v = (b.v + strand) * push * (0.6 + 0.65 * rnd()) + bell() * b.scatter * 0.3;
      // They leave all through the frame, not in rows.
      g.p = b.at + start + bell() * b.spread * 0.6 + g.v * params.dt * rnd();
      let r = rnd();
      g.seed = rnd();
      g.wisp = select(0.0, 1.0, rnd() < WISPS);
      if (g.wisp > 0.5) {
        g.size = b.size * (1.7 + 4.3 * r * r);
        g.life = b.life * (0.3 + 0.45 * rnd());
      } else {
        // Most are a millimetre or two across, and one in thirty is a crumb that can be seen as such.
        g.size = b.size * (0.07 + 0.2 * r * r) * select(1.0, 2.6, rnd() < 0.03);
        g.life = b.life * (0.45 + 0.55 * rnd());
      }
      g.left = g.life;
      g.age = 0.0;
      grains[i] = g;
      return;
    }
    grains[i].left = 0.0;
    return;
  }
  var g = grains[i];
  if (g.left <= 0.0) { return; }
  // The smaller, the more it does what the air does. A wisp starts as a heavy lump and ends as dust.
  let wisp = g.wisp > 0.5;
  let loose = smoothstep(0.0, 0.4, g.age);
  let light = select(1.0 - smoothstep(0.0005, 0.0028, g.size), loose, wisp);
  let hold = exp(-select(mix(0.4, 3.6, light), mix(1.2, 4.6, light), wisp) * params.dt);
  let air = params.wind + eddies(g.p, params.time) * (0.35 + 0.12 * length(params.wind));
  g.v = mix(air, g.v, hold);
  g.v.y -= 9.81 * params.dt * select(1.0, 1.0 - 0.85 * loose, wisp);
  g.p += g.v * params.dt;
  // Before the car the air turns aside and takes what is light along with it. What hits the car all the same bounces off if
  // it is a crumb, slides along if it is dust, and stays lying where the car is flat.
  let hull = hullAt((params.car * vec4f(g.p, 1.0)).xyz);
  if (hull.w < 0.4) {
    let out = hull.xyz * mat3x3f(params.car[0].xyz, params.car[1].xyz, params.car[2].xyz);
    let into = min(dot(g.v - params.carV, out), 0.0);
    let gap = hull.w - 0.015;
    if (gap < 0.0) {
      g.p -= out * gap;
      g.v -= out * into * select(1.0, 1.3, light < 0.6);
      g.v = mix(params.carV, g.v, exp(-6.0 * params.dt));
      if (out.y > 0.7 && into > -1.5) { g.left = min(g.left, 0.2); }
    } else { g.v -= out * into * light * (1.0 - gap / 0.4) * (1.0 - exp(-16.0 * params.dt)); }
  }
  g.left -= params.dt;
  g.age += params.dt;
  let low = groundAt(g.p.xz) + 0.03;
  if (g.p.y < low && wisp) {
    // Dust runs along the ground until it has settled.
    g.p.y = low;
    g.v = vec3f(g.v.x * 0.8, 0.25, g.v.z * 0.8);
    g.left = min(g.left, 0.3 * g.life);
  } else if (g.p.y < low) {
    // Hard crumbs hop on once or twice; fine snow stays where it lands.
    if (light < 0.6 && g.v.y < -1.2) {
      g.p.y = low;
      g.v *= vec3f(0.45, -0.28, 0.45);
    } else { g.left = 0.0; }
  }
  grains[i] = g;
}
