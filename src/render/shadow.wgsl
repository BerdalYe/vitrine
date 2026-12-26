#include "surface"
struct Params { light: i32 }
@group(1) @binding(0) var<uniform> params: Params;
struct V {
  @builtin(position) pos: vec4f,
  @location(0) O: vec3f,
  @location(1) P: vec3f,
  @location(2) @interpolate(flat) inst: u32,
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> V {
  let O = vertices[vi * 2u].xyz;
  let P = toWorld(inst, O);
  let q = vec4f(P, 1.0);
  var v: V;
  if (params.light < 0) { v.pos = frame.sun.shadow * q; } else { v.pos = frame.lights[params.light].shadow * q; }
  v.O = O; v.P = P; v.inst = inst;
  return v;
}
#if CUTOUT
@fragment fn fs(v: V) {
  let up = vec3f(0.0, 1.0, 0.0);
  let o = evalSurface(SurfaceIn(v.P, v.O, up, up, up, up, vec2f(0.0), 0.0, 0.004, v.inst));
  if (o.alpha < materials[instances[v.inst].material].alphaCutoff) { discard; }
}
#endif
