#include "trace"
#include "surface"
#include "lights"

struct SunLight { L: vec3f, E: vec3f }
const WATER_ABSORB = vec3f(0.42, 0.09, 0.055);

fn submerged(P: vec3f) -> bool { return frame.water.y > 0.5 && P.y < frame.water.x - 0.004; }

/// Sunlight arriving at a point: shadowed, bent and focused by water or glass on the way.
fn sunAt(P: vec3f, N: vec3f, samples: i32, phi: f32) -> SunLight {
  if (submerged(P)) {
    let w = sunBelowWater(P);
    let nl = dot(N, w.xyz);
    if (nl <= 0.0) { return SunLight(w.xyz, vec3f(0.0)); }
    let d = (frame.water.x - P.y) / max(w.y, 0.05);
    let entry = P + w.xyz * d;
    let lit = sunShadow(entry, vec3f(0.0, 1.0, 0.0), samples, phi);
    let through = 1.0 - fresnelDielectric(max(frame.sun.dir.y, 0.0), 1.333);
    return SunLight(w.xyz, frame.sun.irradiance * exp(-WATER_ABSORB * d) * (lit * through * w.w));
  }
  let nl = dot(N, frame.sun.dir);
  if (nl <= -0.3) { return SunLight(frame.sun.dir, vec3f(0.0)); }
  return SunLight(frame.sun.dir, frame.sun.irradiance * glassCaustic(P) * sunShadow(P, N, samples, phi));
}

/// Outgoing light at a surface found by a secondary ray. Diffuse is exact; highlights are broad ones only.
fn shadeSecondary(P: vec3f, V: vec3f, N: vec3f, s: Surface) -> vec3f {
  let nv = sat(dot(N, V));
  let f0 = mix(vec3f(0.04), s.albedo, s.metallic);
  let diffuse = s.albedo * (1.0 - s.metallic);
  let rough = max(s.roughness, 0.18);
  let ab = specAlbedo(rough, nv);
  let spec = f0 * ab.x + (1.0 - f0) * ab.y;
  let kd = diffuse * (1.0 - max3(spec));
  var L = s.emissive;

  let sun = sunAt(P, N, 1, 0.0);
  let nl = sat(dot(N, sun.L));
  if (nl > 0.0 && max3(sun.E) > 0.0) {
    let h = normalize(sun.L + V);
    let a = rough * rough;
    let f = schlick(f0, sat(dot(h, V))) * (ggxD(sat(dot(N, h)), a) * ggxV(nl, max(nv, 1e-3), a));
    L += (kd / PI + f) * sun.E * nl;
  }
  L += kd / PI * sunOffWater(P, N);
  let minv = ltcMatrix(rough, nv);
  for (var i = 0u; i < frame.lightCount; i++) {
    let d = ltcRect(N, V, P, IDENTITY3, i);
    if (d <= 0.0) { continue; }
    let vis = rectShadow(i, P, N, 1, vec2f(0.5));
    if (vis <= 0.0) { continue; }
    L += (kd * d + spec * ltcRect(N, V, P, minv, i)) * frame.lights[i].radiance * vis;
  }
  L += (kd + spec) * probeLight(P, N, V) * s.occlusion;
  return L;
}

fn surfaceAt(h: Hit, footprint: f32) -> SurfaceIn {
  let g = hitGeometry(h);
  return SurfaceIn(g.P, g.O, g.Ng, g.N, g.T, g.B, g.uv, g.uvDensity, footprint, h.inst);
}

struct Traced { L: vec3f, t: f32 }

/// What a ray sees: shaded geometry, a light, or the sky. `footprint` is the cone width in metres per metre.
fn radianceAlong(o: vec3f, d: vec3f, footprint: f32, seeLights: bool) -> Traced {
  let h = traceRay(o, d, 1e4, FLAG_OPAQUE);
  if (seeLights) {
    let l = hitLights(o, d, h.t);
    if (l.light >= 0) { return Traced(frame.lights[l.light].radiance, l.t); }
  }
  if (h.inst == 0xffffffffu) { return Traced(envLight(d, 0.0), 1e4); }
  var s = surfaceAt(h, footprint * h.t);
  if (dot(s.Ng, d) > 0.0) { s.Ng = -s.Ng; s.N = -s.N; }
  let surf = evalSurface(s);
  return Traced(shadeSecondary(s.P, -d, surf.N, surf), h.t);
}
