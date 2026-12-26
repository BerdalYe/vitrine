#include "common"
// Incompressible air on a grid: velocity in metres per second, dust density, temperature in kelvin.
struct Params {
  size: vec3f, dt: f32,            // box size in metres
  origin: vec3f, time: f32,
  stirA: vec3f, stirRadius: f32,   // segment swept by the pointer this frame
  stirB: vec3f, stirForce: f32,
  stirV: vec3f, turbulence: f32,
  drag: f32, dustDecay: f32, heatDecay: f32, buoyancy: f32,
  source: vec4f,                   // centre and radius of the dust source
  sourceRate: f32, sourceHeat: f32, swirl: f32, lift: f32,
}
@group(1) @binding(0) var<uniform> params: Params;
#if STEP
@group(1) @binding(1) var velocity: texture_3d<f32>;
@group(1) @binding(2) var dust: texture_3d<f32>;
@group(1) @binding(3) var smp: sampler;
@group(1) @binding(4) var velocityOut: texture_storage_3d<rgba16float, write>;
@group(1) @binding(5) var dustOut: texture_storage_3d<rgba16float, write>;

fn wobble(p: vec3f, t: f32) -> vec3f {
  // Curl of three sine fields: stirs without creating or destroying air.
  let q = p * 2.6 + vec3f(t * 0.31, -t * 0.23, t * 0.19);
  let r = p * 5.3 - vec3f(t * 0.42, t * 0.37, -t * 0.28);
  return vec3f(cos(q.y) * sin(q.z), cos(q.z) * sin(q.x), cos(q.x) * sin(q.y))
    + 0.55 * vec3f(cos(r.y) * sin(r.z), cos(r.z) * sin(r.x), cos(r.x) * sin(r.y));
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let dim = vec3f(textureDimensions(velocityOut));
  if (any(vec3f(id) >= dim)) { return; }
  let uvw = (vec3f(id) + 0.5) / dim;
  let P = params.origin + uvw * params.size;
  let here = textureLoad(velocity, id, 0).xyz;
  let back = uvw - here * params.dt / params.size;
  var v = textureSampleLevel(velocity, smp, back, 0.0).xyz;
  var d = textureSampleLevel(dust, smp, back, 0.0);
  v *= exp(-params.drag * params.dt);
  d.x *= exp(-params.dustDecay * params.dt);
  d.y = mix(300.0, d.y, exp(-params.heatDecay * params.dt));

  // The pointer drags air along the path it swept.
  let ab = params.stirB - params.stirA;
  let t = sat(dot(P - params.stirA, ab) / max(dot(ab, ab), 1e-6));
  let near = distance(P, params.stirA + ab * t) / params.stirRadius;
  v += (params.stirV - v) * sat(params.stirForce * exp(-near * near * 2.0));

  let c = params.source;
  let r = distance(P, c.xyz) / c.w;
  let s = exp(-r * r * 2.0);
  d.x += params.sourceRate * s * params.dt;
  d.y += (params.sourceHeat - d.y) * sat(s * params.dt * 2.0) * step(1.0, params.sourceHeat);

  let out = P.xz - c.xz;
  let ring = exp(-dot(out, out) / (c.w * c.w * 2.0));
  v += vec3f(-out.y, 0.0, out.x) * params.swirl * ring * params.dt;
  v.y += (params.lift * ring + params.buoyancy * max(d.y - 300.0, 0.0) * 1e-3) * params.dt;
  v += wobble(P, params.time) * params.turbulence * params.dt * (0.35 + ring);

  // Walls of the box: no flow through the floor, fading out towards the open sides.
  let edge = min(uvw, 1.0 - uvw) * dim;
  let open = sat(min(edge.x, edge.z) / 4.0) * sat((dim.y - 0.5 - f32(id.y)) / 4.0);
  v *= mix(0.9, 1.0, open);
  if (id.y == 0u) { v.y = max(v.y, 0.0); }
  d.x *= mix(0.92, 1.0, open);
  let speed = length(v);
  v *= min(1.0, 9.0 / max(speed, 1e-4));
  if (any(v != v)) { v = vec3f(0.0); }
  if (any(d != d)) { d = vec4f(0.0, 300.0, 0.0, 0.0); }
  textureStore(velocityOut, id, vec4f(v, 0.0));
  textureStore(dustOut, id, vec4f(clamp(d.x, 0.0, 60.0), clamp(d.y, 0.0, 3000.0), 0.0, 0.0));
}
#endif
#if DIVERGENCE
@group(1) @binding(1) var velocity: texture_3d<f32>;
@group(1) @binding(2) var pressureOut: texture_storage_3d<rg32float, write>;
@group(1) @binding(3) var pressure: texture_3d<f32>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = vec3i(textureDimensions(velocity));
  let p = vec3i(id);
  if (any(p >= n)) { return; }
  let h = params.size / vec3f(n);
  let a = vec3i(0);
  let b = n - 1;
  let dx = textureLoad(velocity, clamp(p + vec3i(1, 0, 0), a, b), 0).x - textureLoad(velocity, clamp(p - vec3i(1, 0, 0), a, b), 0).x;
  var down = -textureLoad(velocity, p, 0).y;
  if (p.y > 0) { down = textureLoad(velocity, p - vec3i(0, 1, 0), 0).y; }
  let dy = textureLoad(velocity, clamp(p + vec3i(0, 1, 0), a, b), 0).y - down;
  let dz = textureLoad(velocity, clamp(p + vec3i(0, 0, 1), a, b), 0).z - textureLoad(velocity, clamp(p - vec3i(0, 0, 1), a, b), 0).z;
  // Last frame's pressure is a good first guess and saves iterations.
  textureStore(pressureOut, id, vec4f(textureLoad(pressure, p, 0).x * 0.9, 0.5 * (dx / h.x + dy / h.y + dz / h.z), 0.0, 0.0));
}
#endif
#if JACOBI
@group(1) @binding(1) var pressure: texture_3d<f32>;
@group(1) @binding(2) var pressureOut: texture_storage_3d<rg32float, write>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = vec3i(textureDimensions(pressure));
  let p = vec3i(id);
  if (any(p >= n)) { return; }
  let w = 1.0 / sqv(params.size / vec3f(n));
  let a = vec3i(0);
  let b = n - 1;
  let c = textureLoad(pressure, p, 0);
  let x = textureLoad(pressure, clamp(p + vec3i(1, 0, 0), a, b), 0).x + textureLoad(pressure, clamp(p - vec3i(1, 0, 0), a, b), 0).x;
  let y = textureLoad(pressure, clamp(p + vec3i(0, 1, 0), a, b), 0).x + textureLoad(pressure, clamp(p - vec3i(0, 1, 0), a, b), 0).x;
  let z = textureLoad(pressure, clamp(p + vec3i(0, 0, 1), a, b), 0).x + textureLoad(pressure, clamp(p - vec3i(0, 0, 1), a, b), 0).x;
  let next = (x * w.x + y * w.y + z * w.z - c.y) / (2.0 * (w.x + w.y + w.z));
  textureStore(pressureOut, id, vec4f(next, c.y, 0.0, 0.0));
}
fn sqv(v: vec3f) -> vec3f { return v * v; }
#endif
#if PROJECT
@group(1) @binding(1) var pressure: texture_3d<f32>;
@group(1) @binding(2) var velocity: texture_3d<f32>;
@group(1) @binding(3) var velocityOut: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = vec3i(textureDimensions(pressure));
  let p = vec3i(id);
  if (any(p >= n)) { return; }
  let h = params.size / vec3f(n);
  let a = vec3i(0);
  let b = n - 1;
  let g = vec3f(
    textureLoad(pressure, clamp(p + vec3i(1, 0, 0), a, b), 0).x - textureLoad(pressure, clamp(p - vec3i(1, 0, 0), a, b), 0).x,
    textureLoad(pressure, clamp(p + vec3i(0, 1, 0), a, b), 0).x - textureLoad(pressure, clamp(p - vec3i(0, 1, 0), a, b), 0).x,
    textureLoad(pressure, clamp(p + vec3i(0, 0, 1), a, b), 0).x - textureLoad(pressure, clamp(p - vec3i(0, 0, 1), a, b), 0).x);
  let v = textureLoad(velocity, p, 0).xyz - 0.5 * g / h;
  textureStore(velocityOut, id, vec4f(v, 0.0));
}
#endif
