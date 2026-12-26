#include "radiance"
#include "froxel"
// The reference: follows light paths with no screen-space shortcuts. Shares surfaces, lights and water
// with the real-time renderer, so the two agree and one can fade into the other.
struct Params { sample: u32, row: u32, bounces: u32, pad: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read_write> accum: array<vec4f>;
@group(1) @binding(2) var fogTex: texture_3d<f32>;

var<private> pixelSeed: u32;
var<private> dimension: u32;

fn owen(x0: u32, seed: u32) -> u32 {
  var x = reverseBits(x0) + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return reverseBits(x);
}
fn sobol1(i: u32) -> u32 {
  var x = i;
  x ^= (x >> 16u) & 0x0000ffffu;
  x ^= (x >> 8u) & 0x00ff00ffu;
  x ^= (x >> 4u) & 0x0f0f0f0fu;
  x ^= (x >> 2u) & 0x33333333u;
  x ^= (x >> 1u) & 0x55555555u;
  return reverseBits(x);
}
/// Scrambled Sobol pairs: samples spread evenly instead of clumping, so noise falls faster.
fn rand2() -> vec2f {
  let s = pcg(pixelSeed + dimension * 0x9e3779b9u);
  dimension++;
  let i = owen(params.sample, s);
  return vec2f(u2f(owen(reverseBits(i), pcg(s + 1u))), u2f(owen(sobol1(i), pcg(s + 2u))));
}

struct Bsdf { N: vec3f, kd: vec3f, f0: vec3f, ms: vec3f, a: f32, coat: f32, ac: f32, pD: f32, pS: f32, pC: f32, dim: f32 }

fn makeBsdf(m: Material, s: Surface, V: vec3f) -> Bsdf {
  var b: Bsdf;
  b.N = s.N;
  let nv = clamp(dot(s.N, V), 0.001, 1.0);
  b.a = s.roughness * s.roughness;
  b.f0 = mix(vec3f(sq((m.ior - 1.0) / (m.ior + 1.0))), s.albedo, s.metallic);
  let ab = specAlbedo(s.roughness, nv);
  b.ms = 1.0 + b.f0 * (1.0 / max(ab.x, 0.05) - 1.0);
  let spec = (b.f0 * ab.x + (1.0 - b.f0) * ab.y) * b.ms;
  b.coat = m.clearcoat;
  b.ac = sq(m.clearcoatRoughness);
  var coat = 0.0;
  if (m.clearcoat > 0.0) {
    let cab = specAlbedo(m.clearcoatRoughness, nv);
    coat = m.clearcoat * (0.04 * cab.x + 0.96 * cab.y);
  }
  b.dim = 1.0 - coat;
  b.kd = s.albedo * (1.0 - s.metallic) * (1.0 - max3(spec)) * b.dim;
  let wd = luminance(b.kd);
  let ws = luminance(spec) * b.dim;
  let sum = max(wd + ws + coat, 1e-5);
  b.pD = wd / sum; b.pS = ws / sum; b.pC = coat / sum;
  return b;
}
/// rgb = BRDF times cosine, a = density of `sampleBsdf` in that direction.
fn evalBsdf(b: Bsdf, V: vec3f, L: vec3f) -> vec4f {
  let nl = dot(b.N, L);
  let nv = max(dot(b.N, V), 0.001);
  if (nl <= 0.0) { return vec4f(0.0); }
  let h = normalize(V + L);
  let nh = sat(dot(b.N, h));
  let hv = sat(dot(h, V));
  let D = ggxD(nh, b.a);
  var f = b.kd / PI + schlick(b.f0, hv) * b.ms * (D * ggxV(nl, nv, b.a) * b.dim);
  var pdf = b.pD * nl / PI + b.pS * D * smithG1(nv, b.a) / (4.0 * nv);
  if (b.coat > 0.0) {
    let Dc = ggxD(nh, b.ac);
    f += b.coat * schlick(vec3f(0.04), hv) * Dc * ggxV(nl, nv, b.ac);
    pdf += b.pC * Dc * smithG1(nv, b.ac) / (4.0 * nv);
  }
  return vec4f(f * nl, pdf);
}
fn sampleBsdf(b: Bsdf, V: vec3f, pick: f32, xi: vec2f) -> vec3f {
  let t = basis(b.N);
  if (pick < b.pD) { return t * cosineHemisphere(xi); }
  let a = select(b.ac, b.a, pick < b.pD + b.pS);
  let wi = V * t;
  return reflect(-V, t * sampleVndf(vec3f(wi.xy, max(wi.z, 0.001)), a, xi));
}

struct LightSample { L: vec3f, dist: f32, radiance: vec3f, pdf: f32 }
fn sampleRect(i: u32, P: vec3f, xi: vec2f) -> LightSample {
  let s = xi * 2.0 - 1.0;
  let q = frame.lights[i].center + frame.lights[i].u * (s.x * frame.lights[i].halfU) + frame.lights[i].v * (s.y * frame.lights[i].halfV) - P;
  let d2 = dot(q, q);
  let d = sqrt(d2);
  let L = q / d;
  let c = -dot(L, frame.lights[i].n);
  return LightSample(L, d, frame.lights[i].radiance, select(0.0, d2 / (max(c, 1e-5) * 4.0 * frame.lights[i].halfU * frame.lights[i].halfV), c > 0.0));
}
fn sunDirection(xi: vec2f) -> vec3f {
  let r = sqrt(xi.x) * frame.sun.tanRadius;
  let p = 2.0 * PI * xi.y;
  return normalize(basis(frame.sun.dir) * vec3f(r * cos(p), r * sin(p), 1.0));
}
/// Unblocked sunlight at a point, with traced shadows.
fn tracedSun(P: vec3f, N: vec3f, xi: vec2f) -> SunLight {
  if (frame.sun.extent.w < 0.5) { return SunLight(vec3f(0.0, 1.0, 0.0), vec3f(0.0)); }
  if (submerged(P)) {
    let w = sunBelowWater(P);
    if (dot(N, w.xyz) <= 0.0) { return SunLight(w.xyz, vec3f(0.0)); }
    let d = (frame.water.x - P.y) / max(w.y, 0.05);
    let entry = P + w.xyz * d + vec3f(0.0, 0.01, 0.0);
    if (occluded(P + N * 1e-3, w.xyz, d, FLAG_OPAQUE) || occluded(entry, sunDirection(xi), 1e3, FLAG_OPAQUE)) { return SunLight(w.xyz, vec3f(0.0)); }
    return SunLight(w.xyz, frame.sun.irradiance * exp(-WATER_ABSORB * d) * ((1.0 - fresnelDielectric(max(frame.sun.dir.y, 0.0), 1.333)) * w.w));
  }
  let L = sunDirection(xi);
  if (dot(N, L) <= 0.0 || sunWindow(P, L, 0.0) <= 0.0 || occluded(offsetRay(P, N), L, 1e3, FLAG_OPAQUE)) { return SunLight(L, vec3f(0.0)); }
  return SunLight(L, frame.sun.irradiance * glassCaustic(P));
}
fn mis(a: f32, b: f32) -> f32 { return a * a / max(a * a + b * b, 1e-12); }

/// Diffuse transport parameters to a random-walk medium (Chiang et al. 2016).
fn walkAlbedo(A: vec3f) -> vec3f { return 1.0 - exp(-5.09406 * A + 2.61188 * A * A - 4.31805 * A * A * A); }

fn path(o0: vec3f, d0: vec3f, uv: vec2f) -> vec3f {
  var o = o0;
  var d = d0;
  var L = vec3f(0.0);
  var beta = vec3f(1.0);
  var bsdfPdf = -1.0;                 // -1: the last event was a mirror, so lights it meets count in full
  var absorb = vec3f(0.0);
  var depth = 0u;
  for (var step = 0; step < 24; step++) {
    let h = traceRay(o, d, 1e4, FLAG_OPAQUE | FLAG_GLASS);
    // The first ray is the camera's own, and some lamps are kept out of the shot.
    let lamp = hitLightsFor(o, d, h.t, select(0.5, 1.5, step == 0));

    if (step == 0) {
      // Haze between the lens and the first surface comes ready-made from the haze grid, noise-free.
      let far = min(min(h.t, lamp.t) * dot(d, frame.camFwd), FOG_FAR);
      let f = textureSampleLevel(fogTex, sClamp, vec3f(uv, froxelSlice(far) - 0.5 / f32(textureDimensions(fogTex).z)), 0.0);
      let on = f32(frame.fogDensity > 0.0 && textureDimensions(fogTex).x > 1u);
      L += f.rgb * on;
      beta *= mix(1.0, f.a, on);
    }

    if (lamp.light >= 0) {
      let i = u32(lamp.light);
      var w = 1.0;
      if (bsdfPdf >= 0.0) {
        let c = -dot(d, frame.lights[i].n);
        let pl = lamp.t * lamp.t / (max(c, 1e-5) * 4.0 * frame.lights[i].halfU * frame.lights[i].halfV) / f32(frame.lightCount);
        w = mis(bsdfPdf, pl);
      }
      return L + beta * frame.lights[i].radiance * w;
    }
    if (h.inst == 0xffffffffu) { return L + beta * envLight(d, 0.0); }
    beta *= exp(-absorb * h.t);

    var s = surfaceAt(h, frame.lens.z * h.t);
    let outside = dot(s.Ng, d) < 0.0;
    let flags = instances[h.inst].flags;
    let m = materials[instances[h.inst].material];

    if ((flags & (FLAG_GLASS | FLAG_WATER)) != 0u) {
      let isWater = (flags & FLAG_WATER) != 0u;
      var n = s.N;
      if (isWater) { let w = waves(s.P.xz); n = normalize(vec3f(-w.g.x, 1.0, -w.g.y)); }
      else { n = evalSurface(s).N; }
      if (dot(n, s.Ng) <= 0.0) { n = s.Ng; }
      if (!outside) { n = -n; s.Ng = -s.Ng; }
      if (dot(n, d) > -0.01) { n = normalize(n - d * (dot(n, d) + 0.02)); }
      let x = rand2();
      var ior = select(m.ior, 1.333, isWater);
      if (m.dispersion > 0.0 && !isWater) {
        // Send one colour at a time and weight it up; the three average back to white.
        let c = min(u32(rand2().x * 3.0), 2u);
        ior += m.dispersion * (f32(c) - 1.0);
        if (outside) { beta *= vec3f(vec3u(c) == vec3u(0u, 1u, 2u)) * 3.0; }
      }
      let eta = select(1.0 / ior, ior, outside);
      let F = fresnelDielectric(sat(-dot(d, n)), eta);
      if (outside && depth < 3u) {
        // The sun is far too small to be hit by chance, so its glint is added directly.
        let nl = dot(n, frame.sun.dir);
        if (nl > 0.0 && frame.sun.extent.w > 0.5) {
          let hv = normalize(frame.sun.dir - d);
          let a = max(m.roughness * m.roughness, 0.0015) + frame.sun.tanRadius * 0.5;
          let f = fresnelDielectric(sat(dot(hv, -d)), ior) * ggxD(sat(dot(n, hv)), a) * ggxV(nl, max(-dot(n, d), 0.01), a) * nl;
          if (f > 1e-4 && sunWindow(s.P, frame.sun.dir, 0.0) > 0.0 && !occluded(offsetRay(s.P, n), frame.sun.dir, 1e3, FLAG_OPAQUE)) { L += beta * min(frame.sun.irradiance * f, vec3f(400.0)); }
        }
      }
      if (x.x < F) {
        d = reflect(d, n);
        if (dot(d, s.Ng) <= 0.0) { d = normalize(d + s.Ng * (0.01 - dot(d, s.Ng))); }
        o = offsetRay(s.P, s.Ng);
      } else {
        d = refract(d, n, 1.0 / eta);
        o = offsetRay(s.P, -s.Ng);
        if (outside) { absorb = select(-log(max(m.attenuation, vec3f(1e-3))) / max(m.attenuationDistance, 1e-4), WATER_ABSORB, isWater) + 1e-6; }
        else { absorb = vec3f(0.0); }
      }
      bsdfPdf = -1.0;
      continue;
    }

    if (!outside) { s.Ng = -s.Ng; s.N = -s.N; }
    let surf = evalSurface(s);
    if (m.alphaCutoff > 0.0 && surf.alpha < m.alphaCutoff) { o = offsetRay(s.P, -s.Ng); continue; }
    L += beta * surf.emissive;
    var b = makeBsdf(m, surf, -d);
    var P = s.P;
    var Ng = s.Ng;
    var pick = rand2();

    if (m.subsurface > 0.0 && pick.x < b.pD && pick.y < m.subsurface) {
      // Walk inside until the light finds its way out somewhere else.
      let A = clamp(b.kd / max(1.0 - max3(b.f0), 0.1), vec3f(0.001), vec3f(0.999));
      let alpha = walkAlbedo(A);
      let q = 1.9 - A + 3.5 * (A - 0.8) * (A - 0.8);
      let sigma = 1.0 / max(m.scatter * q, vec3f(1e-5));
      var wd = -(basis(Ng) * cosineHemisphere(rand2()));
      var wo = offsetRay(P, -Ng);
      var wt = vec3f(1.0);
      var out = false;
      for (var k = 0; k < 48; k++) {
        let x = rand2();
        let c = min(u32(x.x * 3.0), 2u);
        let t = -log(1.0 - x.y) / sigma[c];
        let e = traceImpl(wo, wd, t, FLAG_OPAQUE, false, i32(h.inst));
        let run = min(t, e.t);
        let tr = exp(-sigma * run);
        if (e.inst != 0xffffffffu) {
          wt *= tr / max(dot(tr, vec3f(1.0 / 3.0)), 1e-8);
          let g = hitGeometry(e);
          P = g.P; Ng = g.Ng; out = true;
          b.N = g.N;
          break;
        }
        wt *= sigma * alpha * tr / max(dot(sigma * tr, vec3f(1.0 / 3.0)), 1e-8);
        wo += wd * run;
        let y = rand2();
        let z = 1.0 - 2.0 * y.x;
        let r = sqrt(max(0.0, 1.0 - z * z));
        wd = vec3f(r * cos(2.0 * PI * y.y), r * sin(2.0 * PI * y.y), z);
        if (max3(wt) < 0.01) { break; }
      }
      if (!out) { return L; }
      beta *= wt * (1.0 - max3(b.f0)) / 1.0;
      beta /= b.pD;
      b.kd = vec3f(1.0); b.f0 = vec3f(0.0); b.ms = vec3f(0.0); b.coat = 0.0;
      b.pD = 1.0; b.pS = 0.0; b.pC = 0.0;
      beta *= b.dim;
    } else if (m.subsurface > 0.0 && pick.x < b.pD) {
      pick.y = (pick.y - m.subsurface) / max(1.0 - m.subsurface, 1e-4);
    }

    // Lights, sampled directly.
    let sun = tracedSun(P, b.N, rand2());
    if (max3(sun.E) > 0.0) { L += beta * evalBsdf(b, -d, sun.L).rgb * sun.E; }
    L += beta * b.kd / PI * sunOffWater(P, b.N);
    if (frame.lightCount > 0u) {
      let x = rand2();
      let i = min(u32(x.x * f32(frame.lightCount)), frame.lightCount - 1u);
      let l = sampleRect(i, P, rand2());
      if (l.pdf > 0.0) {
        let f = evalBsdf(b, -d, l.L);
        if (max3(f.rgb) > 0.0 && !occluded(offsetRay(P, Ng), l.L, l.dist - 2e-3, FLAG_OPAQUE | FLAG_GLASS)) {
          let pl = l.pdf / f32(frame.lightCount);
          L += beta * f.rgb * l.radiance / pl * select(1.0, mis(pl, f.a), frame.lights[i].visible > 0.5);
        }
      }
    }

    depth++;
    if (depth >= params.bounces) {
      // Hand the rest of the journey to the probes: no more noise, no lost light.
      return L + beta * (b.kd * probeLight(P, b.N, -d) + (b.f0 * b.pS) * probeLight(P, reflect(d, b.N), -d));
    }
    let next = sampleBsdf(b, -d, rand2().x, rand2());
    let f = evalBsdf(b, -d, next);
    if (f.a <= 1e-8 || dot(next, Ng) <= 0.0) { return L; }
    beta *= f.rgb / f.a;
    bsdfPdf = f.a;
    if (depth > 2u) {
      let keep = clamp(max3(beta), 0.05, 0.95);
      if (rand2().x > keep) { return L; }
      beta /= keep;
    }
    o = offsetRay(P, Ng);
    d = next;
  }
  return L;
}

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = vec2u(frame.outRes.xy);
  let id = gid.xy + vec2u(0u, params.row * 8u);
  if (any(id >= size)) { return; }
  pixelSeed = pcg(id.x + pcg(id.y));
  dimension = 0u;
  let j = rand2();
  // Tent filter for smooth edges.
  let tent = select(1.0 - sqrt(2.0 - 2.0 * j), sqrt(2.0 * j) - 1.0, j < vec2f(0.5));
  let uv = (vec2f(id) + 0.5 + tent * 0.8) / vec2f(size);
  let ray = viewRay(uv);
  let x = rand2();
  let r = sqrt(x.x) * frame.lens.x;
  let a = 2.0 * PI * x.y;
  let o = frame.camPos + frame.camRight * (r * cos(a)) + frame.camUp * (r * sin(a));
  let focus = frame.camPos + ray * frame.lens.y;
  var c = path(o, normalize(focus - o), uv);
  if (any(c != c)) { c = vec3f(0.0); }
  c *= min(1.0, 40.0 / max(max3(c), 1e-4));
  let k = id.y * size.x + id.x;
  let old = select(accum[k], vec4f(0.0), params.sample == 0u);
  accum[k] = old + vec4f(c, 1.0);
}
