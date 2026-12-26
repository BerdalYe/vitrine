#include "scene"
#include "bsdf"

// --- Linearly transformed cosines ---------------------------------------------------------------
fn ltcUv(roughness: f32, nv: f32) -> vec2f {
  return vec2f(roughness, sqrt(1.0 - nv)) * (63.0 / 64.0) + 0.5 / 64.0;
}
/// (E, F) so that the directional albedo is F0 * E.x + (1 - F0) * E.y.
fn specAlbedo(roughness: f32, nv: f32) -> vec2f {
  return textureSampleLevel(ltcTex, sClamp, ltcUv(roughness, nv), 1, 0.0).xy;
}
fn ltcMatrix(roughness: f32, nv: f32) -> mat3x3f {
  let t = textureSampleLevel(ltcTex, sClamp, ltcUv(roughness, nv), 0, 0.0);
  return mat3x3f(vec3f(t.x, 0.0, t.y), vec3f(0.0, 1.0, 0.0), vec3f(t.z, 0.0, t.w));
}
fn ltcEdge(a: vec3f, b: vec3f) -> vec3f {
  let x = dot(a, b);
  let y = abs(x);
  let p = 0.8543985 + (0.4965155 + 0.0145206 * y) * y;
  let q = 3.4175940 + (4.1616724 + y) * y;
  let v = p / q;
  let k = select(0.5 * inverseSqrt(max(1.0 - x * x, 1e-7)) - v, v, x > 0.0);
  return cross(a, b) * k;
}
/// Fraction of a clamped-cosine lobe covered by the rectangle, 0 to 1.
fn ltcRect(N: vec3f, V: vec3f, P: vec3f, minv: mat3x3f, light: u32) -> f32 {
  let c = frame.lights[light].center - P;
  let u = frame.lights[light].u * frame.lights[light].halfU;
  let v = frame.lights[light].v * frame.lights[light].halfV;
  if (dot(c, frame.lights[light].n) >= 0.0) { return 0.0; }
  let t1 = normalize(V - N * dot(V, N) + vec3f(1e-6, 0.0, 0.0));
  let t2 = cross(N, t1);
  let m = minv * transpose(mat3x3f(t1, t2, N));
  let a = normalize(m * (c - u - v));
  let b = normalize(m * (c + u - v));
  let d = normalize(m * (c + u + v));
  let e = normalize(m * (c - u + v));
  var f = ltcEdge(a, b) + ltcEdge(b, d) + ltcEdge(d, e) + ltcEdge(e, a);
  // The rectangle faces the point, so its solid angle is positive; fix the winding here.
  f *= select(-1.0, 1.0, dot(f, a + b + d + e) >= 0.0);
  let l = length(f);
  return max((l * l + f.z) / (l + 1.0), 0.0);
}
const IDENTITY3 = mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));

// --- Shadows ------------------------------------------------------------------------------------
fn shadowDepth(uv: vec2f, layer: i32) -> f32 {
  let size = vec2f(textureDimensions(shadowMaps));
  return textureLoad(shadowMaps, vec2i(clamp(uv, vec2f(0.0), vec2f(0.9999)) * size), layer, 0);
}
fn insideMap(uv: vec2f) -> bool { return all(uv > vec2f(0.002)) && all(uv < vec2f(0.998)); }

/// Share of a soft-edged row of openings that lies over x.
fn slits(x: f32, half: f32, count: f32, bar: f32, soft: f32) -> f32 {
  let pitch = 2.0 * half / count;
  var sum = 0.0;
  for (var i = 0.0; i < count; i += 1.0) {
    let lo = x + half - pitch * i - bar;
    sum += smoothstep(-soft, soft, lo) - smoothstep(-soft, soft, lo - pitch + 2.0 * bar);
  }
  return sum;
}
/// Sunlight that finds its way through the window, 0..1. Edges soften with distance from the glass.
fn sunWindow(P: vec3f, L: vec3f, tanRadius: f32) -> f32 {
  if (frame.sun.winMid.w < 0.5) { return 1.0; }
  let n = cross(frame.sun.winRight.xyz, frame.sun.winUp.xyz);
  let t = dot(frame.sun.winMid.xyz - P, n) / dot(L, n);
  if (t <= 0.0) { return 1.0; }
  let h = P + L * t - frame.sun.winMid.xyz;
  let soft = max(t * tanRadius, 1e-4);
  return slits(dot(h, frame.sun.winRight.xyz), frame.sun.winRight.w, frame.sun.bars.x, frame.sun.bars.z, soft)
    * slits(dot(h, frame.sun.winUp.xyz), frame.sun.winUp.w, frame.sun.bars.y, frame.sun.bars.z, soft);
}
/// Sun visibility with a penumbra that widens with distance from the blocker.
fn sunShadow(P: vec3f, N: vec3f, samples: i32, phi: f32) -> f32 {
  let open = sunWindow(P, frame.sun.dir, frame.sun.tanRadius);
  if (open <= 0.0) { return 0.0; }
  return open * sunBlocked(P, N, samples, phi);
}
fn sunBlocked(P: vec3f, N: vec3f, samples: i32, phi: f32) -> f32 {
  if (frame.sun.extent.w < 0.5) { return 1.0; }
  let nl = dot(N, frame.sun.dir);
  let texel = frame.sun.extent.z;
  let q = P + N * texel * (1.2 + 2.0 * sqrt(max(0.0, 1.0 - nl * nl)));
  let c = frame.sun.shadow * vec4f(q, 1.0);
  let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (!insideMap(uv) || c.z <= 0.0) { return 1.0; }
  let layer = i32(frame.sun.layer);
  let range = frame.sun.extent.y;
  let bias = 1.5 * texel / range;
  if (samples <= 1) { return textureSampleCompareLevel(shadowMaps, sShadow, uv, layer, c.z + bias); }

  // Reverse-Z: a larger stored depth is closer to the sun.
  // Wide enough for blockers 12 m up the beam; any narrower and a soft edge ends in a hard step.
  let search = frame.sun.tanRadius * 12.0 / frame.sun.extent.x;
  var sum = 0.0;
  var n = 0.0;
  for (var i = 0; i < 12; i++) {
    let z = shadowDepth(uv + vogel(f32(i), 12.0, phi) * max(search, 1.5 * texel / frame.sun.extent.x), layer);
    if (z > c.z + bias * 2.0) { sum += z; n += 1.0; }
  }
  if (n < 0.5) { return 1.0; }
  if (n > 11.5) { return 0.0; }        // every path to the sun is blocked
  let gap = (sum / n - c.z) * range;
  let radius = max(gap * frame.sun.tanRadius, texel * 1.5) / frame.sun.extent.x;
  var lit = 0.0;
  for (var i = 0; i < samples; i++) {
    let o = vogel(f32(i), f32(samples), phi + 1.7) * radius;
    lit += textureSampleCompareLevel(shadowMaps, sShadow, uv + o, layer, c.z + bias * (1.0 + radius * 600.0));
  }
  return lit / f32(samples);
}

/// Rectangle-light visibility. Sample points on the light are back-projected through the average blocker.
fn rectShadow(li: u32, P: vec3f, N: vec3f, samples: i32, xi: vec2f) -> f32 {
  let layer = i32(frame.lights[li].layer);
  if (layer < 0) { return 1.0; }
  let L = normalize(frame.lights[li].center - P);
  let nl = sat(dot(N, L));
  let dist = distance(frame.lights[li].center, P);
  let texel = dist / (frame.lights[li].shadowScale * f32(textureDimensions(shadowMaps).x));
  let q = P + N * texel * (1.5 + 3.0 * sqrt(1.0 - nl * nl));
  let c = frame.lights[li].shadow * vec4f(q, 1.0);
  if (c.w <= 0.0) { return 1.0; }
  let ndc = c.xyz / c.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  if (!insideMap(uv)) { return 1.0; }
  let near = frame.lights[li].near;
  let ref0 = ndc.z * 1.004;
  if (samples <= 1) { return textureSampleCompareLevel(shadowMaps, sShadow, uv, layer, ref0); }

  let r = frame.lights[li].shadowRight;
  let up = frame.lights[li].shadowUp;
  let U = frame.lights[li].u * frame.lights[li].halfU;
  let W = frame.lights[li].v * frame.lights[li].halfV;
  let ax = vec2f(dot(U, r), -dot(U, up)) * frame.lights[li].shadowScale;
  let ay = vec2f(dot(W, r), -dot(W, up)) * frame.lights[li].shadowScale;
  let zr = ndc.z / near;                            // 1 / receiver distance
  let search = max(1.0 / frame.lights[li].subjectNear - zr, 0.0);
  var sum = 0.0;
  var n = 0.0;
  for (var i = 0u; i < 16u; i++) {
    // Tightly spaced near the middle, wide outside: blockers may be close to the surface or to the light.
    let s = (fract(r2(i) + xi) * 2.0 - 1.0) * search * sq((f32(i) + 1.0) / 16.0);
    let at = uv + ax * s.x + ay * s.y;
    if (!insideMap(at)) { continue; }
    let z = shadowDepth(at, layer);
    // Something at this depth and this far off-centre covers a point of the light only if that point
    // lies inside the rectangle. Without this test the floor beside a light would shade everything.
    if (z > ref0 * 1.004 && max(abs(s.x), abs(s.y)) <= z / near - zr) { sum += z; n += 1.0; }
  }
  if (n < 0.5) { return 1.0; }
  let spread = max(sum / n / near - zr, 0.0);
  var lit = 0.0;
  for (var i = 0u; i < u32(samples); i++) {
    let s = fract(r2(i + 16u) + xi.yx) * 2.0 - 1.0;
    let at = uv + (ax * s.x + ay * s.y) * spread;
    if (!insideMap(at)) { lit += 1.0; continue; }
    lit += textureSampleCompareLevel(shadowMaps, sShadow, at, layer, ref0 * (1.0 + spread * 0.02));
  }
  return lit / f32(samples);
}

// --- Water waves and the light they focus --------------------------------------------------------
struct Wave { h: f32, g: vec2f, hxx: f32, hyy: f32, hxy: f32 }

/// Sum of travelling sines with deep-water dispersion. Returns height, slope and curvature exactly.
fn waves(p: vec2f) -> Wave { return wavesSoft(p, 0.0); }
/// The same surface averaged over a spot of the given size: waves shorter than the spot disappear.
fn wavesSoft(p: vec2f, spot: f32) -> Wave {
  var w = Wave(0.0, vec2f(0.0), 0.0, 0.0, 0.0);
  let amp = frame.water.z;
  for (var i = 0u; i < 9u; i++) {
    let f = f32(i);
    let a = f * 2.399 + 0.7;
    let d = vec2f(cos(a), sin(a));
    let k = 5.2 * pow(1.42, f);
    let speed = sqrt(9.81 * k + 7.3e-5 * k * k * k);
    let A = amp * pow(0.56, f) * exp(-0.5 * sq(k * spot));
    let ph = dot(d, p) * k - speed * frame.time + f * 1.93;
    let s = sin(ph);
    let c = cos(ph);
    w.h += A * s;
    w.g += A * k * c * d;
    let kk = -A * k * k * s;
    w.hxx += kk * d.x * d.x;
    w.hyy += kk * d.y * d.y;
    w.hxy += kk * d.x * d.y;
  }
  return w;
}
/// Brightening where a curved water surface focuses parallel light at distance `d`.
/// `k` is how strongly slope turns the ray: 2 for reflection, about 0.25 for refraction.
fn waveFocus(w: Wave, d: f32, k: f32) -> f32 {
  let s = d * k;
  let det = (1.0 + s * w.hxx) * (1.0 + s * w.hyy) - s * s * w.hxy * w.hxy;
  return min(1.0 / max(abs(det), 0.09), 7.0);
}
/// Sun reaching a point by way of the water: refracted below it, mirrored above it.
/// Returns a factor on the sun's irradiance along the given effective direction.
fn sunBelowWater(P: vec3f) -> vec4f {
  let level = frame.water.x;
  let r = refract(-frame.sun.dir, vec3f(0.0, 1.0, 0.0), 1.0 / 1.333);
  let d = (level - P.y) / max(-r.y, 0.05);
  let w0 = P - r * d;
  let w = waves(w0.xz);
  let shifted = w0.xz + w.g * d * 0.25;
  return vec4f(-r, waveFocus(wavesSoft(shifted, d * frame.sun.tanRadius * 0.8), d, 0.25));
}
fn sunOffWater(P: vec3f, N: vec3f) -> vec3f {
  let level = frame.water.x;
  if (frame.water.y < 0.5 || P.y <= level + 0.01) { return vec3f(0.0); }
  let up = vec3f(-frame.sun.dir.x, frame.sun.dir.y, -frame.sun.dir.z);  // mirrored sunlight travels this way
  let nl = dot(N, -up);
  if (nl <= 0.0) { return vec3f(0.0); }
  let d = (P.y - level) / max(up.y, 0.05);
  let hit = P - up * d;
  let lit = sunShadow(vec3f(hit.x, level, hit.z), vec3f(0.0, 1.0, 0.0), 1, 0.0);
  if (lit <= 0.0 || d > 14.0) { return vec3f(0.0); }
  let w = waves(hit.xz);
  // The sun is a disc, so its image spreads with distance and washes out the finest ripples.
  let focus = waveFocus(wavesSoft(hit.xz + w.g * d * 1.2, 0.006 + d * frame.sun.tanRadius * 0.8), d, 2.0);
  return frame.sun.irradiance * (nl * lit * focus * fresnelDielectric(frame.sun.dir.y, 1.333));
}

/// Sunlight redistributed by glass onto its receiving plane: 1 where nothing interferes.
fn glassCaustic(P: vec3f) -> vec3f {
  if (frame.causticOn.x <= 0.0 || abs(P.y - frame.caustic.w) > 0.02) { return vec3f(1.0); }
  let q = (P.xz - frame.caustic.xy) / frame.caustic.z;
  if (any(abs(q) > vec2f(0.98))) { return vec3f(1.0); }
  return mix(vec3f(1.0), textureSampleLevel(causticTex, sClamp, q * 0.5 + 0.5, 0.0).rgb, frame.causticOn.x);
}

// --- Bounce light from probes ---------------------------------------------------------------------
const PROBE_IRR = 8.0;    // texels per probe side, including a one-texel border
const PROBE_VIS = 16.0;

fn probeTile(c: vec3u) -> vec2f {
  return vec2f(f32(c.x + c.y * frame.probeCount.x), f32(c.z));
}
fn probePosition(c: vec3u) -> vec3f { return frame.probeOrigin + vec3f(c) * frame.probeSpacing; }
fn probeUv(c: vec3u, dir: vec3f, tile: f32) -> vec2f {
  let grid = vec2f(f32(frame.probeCount.x * frame.probeCount.y), f32(frame.probeCount.z));
  let o = octEncode(dir) * 0.5 + 0.5;
  return (probeTile(c) * tile + 1.0 + o * (tile - 2.0)) / (grid * tile);
}
/// Average incoming light over the cosine lobe around N (irradiance / pi).
fn probeLight(P: vec3f, N: vec3f, V: vec3f) -> vec3f {
  if (frame.probesReady == 0u) { return textureSampleLevel(envIrr, sClamp, N, 0.0).rgb * frame.env.x; }
  let biased = P + (N * 0.7 + V * 0.3) * frame.probeNormalBias;
  // What lies outside the probes' box is lit as the nearest spot inside it. How far it is says nothing about its light.
  let inside = clamp(biased, frame.probeOrigin, frame.probeOrigin + frame.probeSpacing * vec3f(frame.probeCount - 1u));
  let nearest = P + inside - biased;
  let g = clamp((biased - frame.probeOrigin) / frame.probeSpacing, vec3f(0.0), vec3f(frame.probeCount) - 1.001);
  let base = vec3u(g);
  let f = fract(g);
  var sum = vec3f(0.0);
  var total = 0.0;
  var open = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let o = vec3u(i & 1u, (i >> 1u) & 1u, (i >> 2u) & 1u);
    let c = min(base + o, frame.probeCount - 1u);
    let pp = probePosition(c);
    let tri = mix(1.0 - f, f, vec3f(o));
    var w = tri.x * tri.y * tri.z + 1e-4;
    let toProbe = normalize(pp - nearest);
    w *= sq(dot(toProbe, N) * 0.5 + 0.5) + 0.2;
    open += w;
    let r = inside - pp;
    let dist = length(r);
    let m = textureSampleLevel(probeVis, sClamp, probeUv(c, r / max(dist, 1e-4), PROBE_VIS), 0.0).xy;
    if (dist > m.x) {
      let variance = abs(m.x * m.x - m.y) + 1e-4;
      let k = variance / (variance + sq(dist - m.x));
      w *= max(k * k * k, 0.02);
    }
    let e = textureSampleLevel(probeIrr, sClamp, probeUv(c, N, PROBE_IRR), 0.0).rgb;
    sum += sqrt(max(e, vec3f(0.0))) * w;
    total += w;
  }
  let s = sum / max(total, 1e-5);
  // A nook that no probe can see into, such as the gap under a bowl, is darker than any of them would have it.
  return s * s * mix(0.3, 1.0, smoothstep(0.02, 0.3, total / open));
}

/// One probe picked at random by its blend weight: an eighth of the cost, right on average. For callers
/// that already smooth over time.
fn probeLightFast(P: vec3f, N: vec3f, xi: vec3f) -> vec3f {
  if (frame.probesReady == 0u) { return textureSampleLevel(envIrr, sClamp, N, 0.0).rgb * frame.env.x; }
  let g = clamp((P - frame.probeOrigin) / frame.probeSpacing, vec3f(0.0), vec3f(frame.probeCount) - 1.001);
  let c = vec3u(floor(g + xi));
  return textureSampleLevel(probeIrr, sClamp, probeUv(min(c, frame.probeCount - 1u), N, PROBE_IRR), 0.0).rgb;
}

// --- Emission a ray can see directly ----------------------------------------------------------------
struct LightHit { t: f32, light: i32 }
fn hitLights(o: vec3f, d: vec3f, tmax: f32) -> LightHit { return hitLightsFor(o, d, tmax, 0.5); }
/// The same for a ray from the camera, which some lamps are hidden from.
fn hitLightsSeen(o: vec3f, d: vec3f, tmax: f32) -> LightHit { return hitLightsFor(o, d, tmax, 1.5); }
fn hitLightsFor(o: vec3f, d: vec3f, tmax: f32, least: f32) -> LightHit {
  var best = LightHit(tmax, -1);
  for (var i = 0u; i < frame.lightCount; i++) {
    if (frame.lights[i].visible < least) { continue; }
    let n = frame.lights[i].n;
    let dn = dot(d, n);
    if (dn >= 0.0) { continue; }
    let t = dot(frame.lights[i].center - o, n) / dn;
    if (t <= 0.0 || t >= best.t) { continue; }
    let q = o + d * t - frame.lights[i].center;
    if (abs(dot(q, frame.lights[i].u)) <= frame.lights[i].halfU && abs(dot(q, frame.lights[i].v)) <= frame.lights[i].halfV) {
      best = LightHit(t, i32(i));
    }
  }
  return best;
}
fn envLight(d: vec3f, lod: f32) -> vec3f {
  return textureSampleLevel(envSpec, sClamp, d, lod).rgb * frame.env.x;
}
