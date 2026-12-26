#include "radiance"
// Glass and water. Rays are traced through the actual shape, so thickness, inner walls and total
// internal reflection come out right instead of being painted on.
struct V {
  @builtin(position) pos: vec4f,
  @location(0) P: vec3f,
  @location(1) N: vec3f,
  @location(2) O: vec3f,
  @location(3) uv: vec2f,
  @location(4) prev: vec4f,
  @location(5) @interpolate(flat) inst: u32,
}
#if GRAINS
@group(1) @binding(0) var sceneTex: texture_2d<f32>;
@group(1) @binding(1) var depthTex: texture_2d<f32>;
#endif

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
struct Out { @location(0) color: vec4f, @location(1) velocity: vec2f }

/// Things only the raster pass knows about (grains) are picked up from the picture itself.
fn onScreen(o: vec3f, d: vec3f, reach: f32, jitter: f32) -> vec4f {
#if GRAINS
  const STEPS = 20;
  for (var i = 0; i < STEPS; i++) {
    let s = (f32(i) + jitter) / f32(STEPS);
    let t = 0.03 + s * s * min(reach, 5.0);
    let uvw = projectUv(frame.viewProj, o + d * t);
    if (uvw.z <= 0.0 || any(uvw.xy <= vec2f(0.0)) || any(uvw.xy >= vec2f(1.0))) { break; }
    let g = textureLoad(depthTex, vec2i(uvw.xy * frame.res.xy), 0);
    // Alpha marks pixels that grains cover.
    if (g.y > 0.5 && g.x < uvw.z && uvw.z - g.x < 0.05 + t * 0.15) {
      return vec4f(textureLoad(sceneTex, vec2i(uvw.xy * frame.res.xy), 0).rgb, 1.0);
    }
  }
#endif
  return vec4f(0.0);
}
fn look(o: vec3f, d: vec3f, jitter: f32) -> Traced {
  let r = radianceAlong(o, d, frame.lens.z * 1.5, true);
  let g = onScreen(o, d, r.t, jitter);
  return Traced(mix(r.L, g.rgb, g.a), r.t);
}
fn glint(N: vec3f, V: vec3f, P: vec3f, rough: f32, ior: f32) -> vec3f {
  let nl = dot(N, frame.sun.dir);
  if (nl <= 0.0 || frame.sun.extent.w < 0.5) { return vec3f(0.0); }
  let h = normalize(frame.sun.dir + V);
  let a = max(rough * rough, 0.0015) + frame.sun.tanRadius * 0.5;
  let f = fresnelDielectric(sat(dot(h, V)), ior);
  return min(frame.sun.irradiance * (f * ggxD(sat(dot(N, h)), a) * ggxV(nl, max(dot(N, V), 0.01), a) * nl), vec3f(400.0))
    * sunShadow(P, N, 4, 0.0);
}

fn water(P: vec3f, V: vec3f, jitter: f32) -> vec3f {
  let far = distance(P, frame.camPos) * frame.lens.z;
  let w = waves(P.xz);
  let N = normalize(vec3f(-w.g.x, 1.0, -w.g.y));
  let nv = max(dot(N, V), 0.02);
  let F = fresnelDielectric(nv, 1.333);
  var r = reflect(-V, N);
  r.y = abs(r.y) + 0.003;
  let up = look(P + vec3f(0.0, 0.002, 0.0), normalize(r), jitter);
  let t = refract(-V, N, 1.0 / 1.333);
  let down = look(P - vec3f(0.0, 0.002, 0.0), t, jitter);
  let through = exp(-WATER_ABSORB * min(down.t, 30.0));
  let murk = vec3f(0.05, 0.12, 0.11) * probeLight(P, vec3f(0.0, 1.0, 0.0), V);
  return up.L * F + (down.L * through + murk * (1.0 - through)) * (1.0 - F)
    + glint(N, V, P, 0.03 + min(far * 2.0, 0.1), 1.333);
}

fn glass(inst: u32, m: Material, P0: vec3f, N0: vec3f, V: vec3f, jitter: f32) -> vec3f {
  let ior = m.ior;
  let absorb = -log(max(m.attenuation, vec3f(1e-3))) / max(m.attenuationDistance, 1e-4);
  let nv = max(dot(N0, V), 0.02);
  let F0 = fresnelDielectric(nv, ior);
  var L = look(offsetRay(P0, N0), reflect(-V, N0), jitter).L * F0 + glint(N0, V, P0, m.roughness, ior);
  var thr = vec3f(1.0 - F0);
  var d = refract(-V, N0, 1.0 / ior);
  var o = offsetRay(P0, -N0);
  var inside = true;
  for (var i = 0; i < $BOUNCES; i++) {
    let h = traceImpl(o, d, 1e4, FLAG_GLASS, false, i32(inst));
    if (h.inst == 0xffffffffu) { break; }
    let g = hitGeometry(h);
    if (inside) {
      thr *= exp(-absorb * h.t);
      let n = select(g.N, g.Ng, dot(g.N, d) <= 0.0);
      let c = sat(dot(d, n));
      let F = fresnelDielectric(c, 1.0 / ior);
      let out = refract(d, -n, ior);
      if (F > 0.98 || dot(out, out) < 0.5) {
        d = reflect(d, -n);
        o = offsetRay(g.P, -g.Ng);
      } else {
        // The reflected share keeps rattling around inside; bounce light is a good stand-in for it.
        L += thr * F * probeLight(g.P, reflect(d, -n), V);
        thr *= 1.0 - F;
        d = out;
        o = offsetRay(g.P, g.Ng);
        inside = false;
      }
    } else {
      let n = select(g.N, g.Ng, dot(g.N, d) >= 0.0);
      let F = fresnelDielectric(sat(-dot(d, n)), ior);
      let rd = reflect(d, n);
      let lit = hitLights(g.P, rd, 1e4);
      var side = probeLight(g.P, rd, V);
      if (lit.light >= 0) { side = frame.lights[lit.light].radiance; }
      L += thr * F * side;
      thr *= 1.0 - F;
      d = refract(d, n, 1.0 / ior);
      o = offsetRay(g.P, -g.Ng);
      inside = true;
    }
  }
  if (inside) { return L + thr * probeLight(o, d, V); }
  return L + thr * look(o, d, jitter).L;
}

#if THIN
/// Both faces of a thin pane at once. What lies behind stays as drawn and shows through; only lamps and the
/// room are reflected, so no ray has to be traced. Alpha is the share of what lies behind that is left.
@fragment fn fs(v: V) -> Out {
  let m = materials[instances[v.inst].material];
  let view = normalize(frame.camPos - v.P);
  let N = normalize(v.N);
  let f = fresnelDielectric(max(dot(N, view), 0.02), m.ior);
  let F = 2.0 * f / (1.0 + f);
  let r = reflect(-view, N);
  let lit = hitLights(v.P, r, 1e4);
  var L = probeLight(v.P, r, view);
  if (lit.light >= 0) {
    // A softbox is brightest in the middle and its cloth softens the edge.
    let q = v.P + r * lit.t - frame.lights[lit.light].center;
    let a = vec2f(dot(q, frame.lights[lit.light].u) / frame.lights[lit.light].halfU, dot(q, frame.lights[lit.light].v) / frame.lights[lit.light].halfV);
    let e = 1.0 - a * a;
    L = mix(L, frame.lights[lit.light].radiance * (0.45 + 0.55 * e.x * e.y), smoothstep(0.0, 0.12, min(e.x, e.y)));
  }
  var out: Out;
  out.color = vec4f(L * F + glint(N, view, v.P, m.roughness, m.ior), 1.0 - F);
  out.velocity = vec2f(0.0);
  return out;
}
#else
@fragment fn fs(v: V, @builtin(front_facing) front: bool) -> Out {
  let dx = dpdx(v.P);
  let dy = dpdy(v.P);
  let m = materials[instances[v.inst].material];
  let view = normalize(frame.camPos - v.P);
  let jitter = ign(v.pos.xy, frame.frame);
  var out: Out;
  if ((instances[v.inst].flags & FLAG_WATER) != 0u) {
    out.color = vec4f(water(v.P, view, jitter), 1.0);
  } else {
    let dist = distance(v.P, frame.camPos);
    let N = normalize(v.N);
    let s = evalSurface(SurfaceIn(v.P, v.O, N, N, dx, dy, v.uv, 0.0, dist * frame.lens.z, v.inst));
    var glow = s.emissive;
    if (s.alpha < 0.5) { discard; }
    out.color = vec4f(glass(v.inst, m, v.P, s.N, view, jitter) + glow, 1.0);
  }
  let uv = v.pos.xy * frame.res.zw;
  out.velocity = unjitter(uv) - (vec2f(v.prev.x, -v.prev.y) / v.prev.w * 0.5 + 0.5);
  return out;
}
#endif
