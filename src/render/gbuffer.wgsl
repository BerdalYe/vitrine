#include "surface"
struct V {
  @builtin(position) pos: vec4f,
  @location(0) P: vec3f,
  @location(1) N: vec3f,
  @location(2) O: vec3f,
  @location(3) uv: vec2f,
  @location(4) prev: vec4f,
  @location(5) @interpolate(flat) inst: u32,
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> V {
  let a = vertices[vi * 2u];
  let b = vertices[vi * 2u + 1u];
  var v: V;
  v.O = a.xyz;
  v.P = toWorld(inst, a.xyz);
  v.N = normalToWorld(inst, b.xyz);
  v.uv = vec2f(a.w, b.w);
  v.inst = inst;
  v.pos = frame.viewProj * vec4f(v.P, 1.0);
  v.prev = frame.prevViewProj * vec4f(toWorldPrev(inst, a.xyz), 1.0);
  return v;
}
struct G {
  @location(0) albedo: vec4f,     // sqrt-encoded colour, material id
  @location(1) normal: vec4f,     // octahedral normal, roughness, metallic
  @location(2) emissive: vec4f,   // emission, small-scale occlusion
  @location(3) velocity: vec2f,
}
@fragment fn fs(v: V, @builtin(front_facing) front: bool) -> G {
  let dx = dpdx(v.P);
  let dy = dpdy(v.P);
  let ux = dpdx(v.uv);
  let uy = dpdy(v.uv);
  let det = ux.x * uy.y - uy.x * ux.y;
  let k = select(-1.0, 1.0, det >= 0.0);
  let dist = distance(v.P, frame.camPos);
  let Ng = normalize(cross(dy, dx));
  let flip = select(-1.0, 1.0, front);
  let area = max(length(cross(dx, dy)), 1e-14);
  let s = SurfaceIn(v.P, v.O, Ng, normalize(v.N) * flip, (dx * uy.y - dy * ux.y) * k, (dy * ux.x - dx * uy.x) * k,
    v.uv, sqrt(abs(det) / area), dist * frame.lens.z, v.inst);
  let o = evalSurface(s);
  let id = instances[v.inst].material;
#if CUTOUT
  // Kept out of the usual pass: a shader that can discard stops the chip from skipping hidden pixels.
  if (o.alpha < materials[id].alphaCutoff) { discard; }
#endif
  // Fold normal variation smaller than a pixel into roughness, which stops highlights sparkling.
  let nx = dpdx(o.N);
  let ny = dpdy(o.N);
  let variance = min(0.18, 0.5 * (dot(nx, nx) + dot(ny, ny)));
  let a2 = sat(sq(o.roughness * o.roughness) + variance);
  let rough = sqrt(sqrt(a2));
  let ndc = v.pos.xy * frame.res.zw;
  let prev = projectNdc(v.prev);
  var g: G;
  g.albedo = vec4f(sqrt(sat3(o.albedo)), f32(id) / 255.0);
  g.normal = vec4f(octEncode(o.N), rough, o.metallic);
  g.emissive = vec4f(o.emissive, o.occlusion);
  g.velocity = unjitter(ndc) - prev;
  return g;
}
fn projectNdc(c: vec4f) -> vec2f { return vec2f(c.x, -c.y) / c.w * 0.5 + 0.5; }
