#include "surface"
struct Grain { pos: vec3f, scale: f32, vel: vec3f, heat: f32 }
struct Seed { home: vec3f, tag: u32, goal: vec3f, chance: f32 }
struct Look { radius: f32, albedo: vec3f, roughness: f32, emissive: vec3f }

#if SIMULATE
struct Params { airMin: vec3f, dt: f32, airSize: vec3f, count: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read_write> grains: array<Grain>;
@group(1) @binding(2) var<storage, read> seeds: array<Seed>;
@group(1) @binding(3) var airTex: texture_3d<f32>;

/// Air velocity at a point, zero outside the box.
fn air(p: vec3f) -> vec3f {
  let q = (p - params.airMin) / params.airSize;
  if (any(q <= vec3f(0.0)) || any(q >= vec3f(1.0))) { return vec3f(0.0); }
  return textureSampleLevel(airTex, sClamp, q, 0.0).xyz;
}
//BEHAVIOR
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let i = gid.x + gid.y * nw.x * 256u;
  if (i >= u32(params.count)) { return; }
  var g = grains[i];
  behave(&g, seeds[i], i, params.dt);
  if (any(g.pos != g.pos) || any(g.vel != g.vel)) { g = Grain(seeds[i].home, 0.0, vec3f(0.0), 0.0); }
  grains[i] = g;
}
#else
struct Params { material: u32, stride: u32, light: i32, dt: f32, grow: f32, a: f32, b: f32, c: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> grains: array<Grain>;
@group(1) @binding(2) var<storage, read> seeds: array<Seed>;
//LOOK
struct V {
  @builtin(position) pos: vec4f,
  @location(0) q: vec2f,
  @location(1) @interpolate(flat) albedo: vec4f,
  @location(2) @interpolate(flat) emissive: vec3f,
  @location(3) @interpolate(flat) facet: vec3f,
  @location(4) prev: vec4f,
}
const CORNERS = array<vec2f, 3>(vec2f(0.0, 2.0), vec2f(-1.7320508, -1.0), vec2f(1.7320508, -1.0));

@vertex fn vs(@builtin(vertex_index) vi: u32) -> V {
  var v: V;
  let i = (vi / 3u) * params.stride;
  let g = grains[i];
  v.pos = vec4f(0.0, 0.0, -1.0, 1.0);   // behind everything: dropped before rasterising
  if (g.scale <= 0.0) { return v; }
  let look = grainLook(g, seeds[i], i);
  var r = look.radius * g.scale * params.grow;
  let q = CORNERS[vi % 3u];
  v.q = q;
#if SHADOW
  // Fewer, larger grains cast the same total shadow.
  r *= sqrt(f32(params.stride));
  let P = vec4f(g.pos, 1.0);
  if (params.light < 0) {
    v.pos = frame.sun.shadow * P;
    v.pos += vec4f(q * max(r * 2.0 / frame.sun.extent.x, 0.7 / f32($SIZE) * 2.0), 0.0, 0.0);
  } else {
    v.pos = frame.lights[params.light].shadow * P;
    v.pos += vec4f(q * max(r * 2.0 * frame.lights[params.light].shadowScale, v.pos.w * 1.4 / f32($SIZE)), 0.0, 0.0);
  }
#else
  let clip = frame.viewProj * vec4f(g.pos, 1.0);
  if (clip.w < frame.near) { return v; }
  // Grains thinner than a pixel are thinned out at random rather than drawn too big or flickering.
  let px = r / (clip.w * frame.lens.z);
  const MIN = 0.62;
  if (px < MIN) {
    if (u2f(pcg(i * 7u + 3u)) > sq(px / MIN)) { return v; }
    r = MIN * clip.w * frame.lens.z;
  }
  let P = g.pos + (frame.camRight * q.x + frame.camUp * q.y) * r;
  v.pos = frame.viewProj * vec4f(P, 1.0);
  v.prev = frame.prevViewProj * vec4f(P - g.vel * params.dt, 1.0);
  v.albedo = vec4f(sqrt(sat3(look.albedo)), look.roughness);
  v.emissive = look.emissive;
  let h = pcg(i);
  let z = u2f(h) * 2.0 - 1.0;
  let a = u2f(pcg(h)) * 2.0 * PI + g.pos.y * 3.0;   // turns as it falls
  v.facet = vec3f(sqrt(1.0 - z * z) * vec2f(cos(a), sin(a)), z);
#endif
  return v;
}
#if SHADOW
@fragment fn fs(v: V) { if (dot(v.q, v.q) > 1.0) { discard; } }
#else
struct G {
  @location(0) albedo: vec4f,
  @location(1) normal: vec4f,
  @location(2) emissive: vec4f,
  @location(3) velocity: vec2f,
}
@fragment fn fs(v: V) -> G {
  let r2 = dot(v.q, v.q);
  if (r2 > 1.0) { discard; }
  let n = v.q.x * frame.camRight + v.q.y * frame.camUp - frame.camFwd * sqrt(1.0 - r2);
  // Broken crystal, not a ball: lean the round normal towards one flat face.
  let lean = select(-v.facet, v.facet, dot(v.facet, n) > 0.0);
  let N = normalize(n + lean * 0.9);
  let ndc = v.pos.xy * frame.res.zw;
  var g: G;
  g.albedo = vec4f(v.albedo.rgb, f32(params.material) / 255.0);
  g.normal = vec4f(octEncode(N), v.albedo.a, 0.0);
  g.emissive = vec4f(v.emissive, 1.0);
  g.velocity = unjitter(ndc) - (vec2f(v.prev.x, -v.prev.y) / v.prev.w * 0.5 + 0.5);
  return g;
}
#endif
#endif
