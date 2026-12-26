#include "radiance"
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var albedoTex: texture_2d<f32>;
@group(1) @binding(2) var normalTex: texture_2d<f32>;
@group(1) @binding(3) var emissiveTex: texture_2d<f32>;
@group(1) @binding(4) var aoTex: texture_2d<f32>;
@group(1) @binding(5) var reflTex: texture_2d<f32>;
@group(1) @binding(6) var dst: texture_storage_2d<rgba16float, write>;

fn aoAt(uv: vec2f, dist: f32) -> f32 {
  let size = vec2f(textureDimensions(aoTex));
  let p = uv * size - 0.5;
  let b = floor(p);
  let f = p - b;
  var s = 0.0;
  var w = 1e-4;
  for (var i = 0u; i < 4u; i++) {
    let o = vec2f(f32(i & 1u), f32(i >> 1u));
    let c = textureLoad(aoTex, vec2i(clamp(b + o, vec2f(0.0), size - 1.0)), 0).xy;
    let k = mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y) * exp(-abs(c.y - dist) / (0.03 * dist + 0.01)) + 1e-4;
    s += c.x * k;
    w += k;
  }
  return s / w;
}
fn reflectionAt(uv: vec2f, dist: f32) -> vec4f {
  let size = vec2f(textureDimensions(reflTex));
  let full = vec2f(textureDimensions(depthTex));
  let p = uv * size - 0.5;
  let b = floor(p);
  let f = p - b;
  var s = vec4f(0.0);
  var w = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let o = vec2f(f32(i & 1u), f32(i >> 1u));
    let q = clamp(b + o, vec2f(0.0), size - 1.0);
    let c = textureLoad(reflTex, vec2i(q), 0);
    if (c.a < 0.0) { continue; }
    let d = linearDepth(textureLoad(depthTex, vec2i((q + 0.5) / size * full), 0));
    let k = mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y) * exp(-abs(d - dist) / (0.02 * dist)) + 1e-5;
    s += c * k;
    w += k;
  }
  return select(vec4f(0.0, 0.0, 0.0, -1.0), s / max(w, 1e-6), w > 0.0);
}
/// How sharply the surface bends, from neighbouring normals: 1 / radius in metres.
fn curvature(px: vec2i, N: vec3f, P: vec3f, uv: vec2f) -> f32 {
  var c = 0.0;
  let full = vec2f(textureDimensions(depthTex));
  for (var i = 0; i < 4; i++) {
    let o = vec2i(vec4i(2, -2, 0, 0)[i], vec4i(0, 0, 2, -2)[i]);
    let q = clamp(px + o, vec2i(0), vec2i(full) - 1);
    let z = textureLoad(depthTex, q, 0);
    if (z <= 0.0) { continue; }
    let d = worldFromDepth((vec2f(q) + 0.5) / full, z) - P;
    let l = length(d);
    if (l < 0.15) { c = max(c, length(octDecode(textureLoad(normalTex, q, 0).xy) - N) / max(l, 1e-4)); }
  }
  return min(c, 80.0);
}
/// Shadow filtered light wraps around curved translucent surfaces, more for red than for blue.
fn wrap(cosine: f32, w: vec3f) -> vec3f { return max((vec3f(cosine) + w) / ((1.0 + w) * (1.0 + w)), vec3f(0.0)); }

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let px = vec2i(id.xy);
  let uv = (vec2f(id.xy) + 0.5) * frame.res.zw;
  let z = textureLoad(depthTex, px, 0);
  let ray = viewRay(unjitter(uv));
  let dist = select(1e4, linearDepth(z), z > 0.0);
  let seen = hitLightsSeen(frame.camPos, ray, dist);
  if (seen.light >= 0) { textureStore(dst, px, vec4f(frame.lights[seen.light].radiance, 1.0)); return; }
  if (z <= 0.0) { textureStore(dst, px, vec4f(envLight(normalize(ray), 0.0), 1.0)); return; }

  let g0 = textureLoad(albedoTex, px, 0);
  let g1 = textureLoad(normalTex, px, 0);
  let g2 = textureLoad(emissiveTex, px, 0);
  let m = materials[u32(g0.a * 255.0 + 0.5)];
  let albedo = g0.rgb * g0.rgb;
  let P = frame.camPos + ray * dist;
  let N = octDecode(g1.xy);
  let V = -normalize(ray);
  let rough = g1.z;
  let metal = g1.w;
  let nv = clamp(dot(N, V), 0.001, 1.0);
  let a = rough * rough;

  let dielectricF0 = sq((m.ior - 1.0) / (m.ior + 1.0));
  let f0 = mix(vec3f(dielectricF0), albedo, metal);
  let ab = specAlbedo(rough, nv);
  // Light that bounces more than once between microfacets, which single-scatter GGX loses.
  let spec = (f0 * ab.x + (1.0 - f0) * ab.y) * (1.0 + f0 * (1.0 / max(ab.x, 0.05) - 1.0));
  var coat = 0.0;
  var coatDim = 1.0;
  if (m.clearcoat > 0.0) {
    let cab = specAlbedo(m.clearcoatRoughness, nv);
    coat = m.clearcoat * (0.04 * cab.x + 0.96 * cab.y);
    coatDim = 1.0 - coat;
  }
  let kd = albedo * (1.0 - metal) * (1.0 - max3(spec)) * coatDim;

  let n0 = ign(vec2f(id.xy), frame.frame);
  let phi = n0 * 2.0 * PI;
  let xi = fract(vec2f(n0, ign(vec2f(id.xy) + 71.0, frame.frame)));

  var soft = vec3f(0.0);
  if (m.subsurface > 0.0) { soft = sat3(m.scatter * curvature(px, N, P, uv) * 1.6) * m.subsurface; }

  let ao = aoAt(uv, dist) * g2.a;
  var L = g2.rgb;

  // Sun
  let sun = sunAt(P, N, $SHADOW, phi);
  let nlRaw = dot(N, sun.L);
  let nl = sat(nlRaw);
  if (max3(sun.E) > 0.0) {
    var diffuse = vec3f(nl);
    if (m.subsurface > 0.0) { diffuse = wrap(nlRaw, soft); }
    L += kd / PI * sun.E * diffuse;
    if (nl > 0.0) {
      let h = normalize(sun.L + V);
      let nh = sat(dot(N, h));
      let hv = sat(dot(h, V));
      // The sun is a small disc rather than a point, which sets the smallest possible highlight.
      let aSun = min(1.0, a + frame.sun.tanRadius * 0.5);
      let ms = 1.0 + f0 * (1.0 / max(ab.x, 0.05) - 1.0);
      L += schlick(f0, hv) * ms * (ggxD(nh, aSun) * sq(a / aSun) * ggxV(nl, nv, a)) * sun.E * nl * coatDim;
      if (m.clearcoat > 0.0) {
        let ac = sq(m.clearcoatRoughness);
        let acSun = min(1.0, ac + frame.sun.tanRadius * 0.5);
        L += m.clearcoat * schlick(vec3f(0.04), hv) * (ggxD(nh, acSun) * sq(ac / acSun) * ggxV(nl, nv, ac)) * sun.E * nl;
      }
    }
  }
  L += kd / PI * sunOffWater(P, N);

  // Area lights
  let minv = ltcMatrix(rough, nv);
  for (var i = 0u; i < frame.lightCount; i++) {
    var d = vec3f(ltcRect(N, V, P, IDENTITY3, i));
    if (m.subsurface > 0.0) {
      let c = normalize(frame.lights[i].center - P);
      let back = max(ltcRect(c, V, P, IDENTITY3, i), 0.0);   // brightness if we faced the light squarely
      d = mix(d, wrap(dot(N, c), soft) * back, m.subsurface);
    }
    if (max3(d) <= 0.0) { continue; }
    let vis = rectShadow(i, P, N, $SHADOW, xi);
    if (vis <= 0.0) { continue; }
    var s = spec * coatDim * ltcRect(N, V, P, minv, i);
    if (m.clearcoat > 0.0) { s += coat * ltcRect(N, V, P, ltcMatrix(m.clearcoatRoughness, nv), i); }
    L += (kd * d + s) * frame.lights[i].radiance * vis;
  }

  // Bounce light
  let R = reflect(-V, N);
  // Dark crevices of a bright material still glow with their own inter-reflected colour.
  let tint = kd;
  let aoColor = max(vec3f(ao), ((ao * (2.0404 * tint - 0.3324) - (4.7951 * tint - 0.6417)) * ao + (2.7552 * tint + 0.6903)) * ao);
  L += kd * probeLight(P, N, V) * aoColor;
  let specOcc = sat(pow(nv + ao, exp2(-16.0 * a - 1.0)) - 1.0 + ao);
  let broad = probeLight(P, normalize(mix(R, N, a)), V) * specOcc;
  var mirror = broad;
  let refl = reflectionAt(uv, dist);
  if (refl.a >= 0.0) { mirror = mix(refl.rgb, broad, smoothstep(0.35, 0.5, rough)); }
  if (m.clearcoat > 0.0) {
    L += spec * coatDim * broad + coat * select(broad, refl.rgb, refl.a >= 0.0);
  } else {
    L += spec * mirror;
  }
  textureStore(dst, px, vec4f(L, 1.0));
}
