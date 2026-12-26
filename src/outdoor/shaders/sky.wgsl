#include "scene"
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}
struct Targets { @location(0) color: vec4f, @location(1) velocity: vec2f }

/// Smooth noise along a line, -1..1.
fn waves(x: f32, seed: u32) -> f32 {
  let c = floor(x);
  let f = x - c;
  let a = u2f(pcg(u32(i32(c) + 100000) + seed * 7919u));
  let b = u2f(pcg(u32(i32(c) + 100001) + seed * 7919u));
  return mix(a, b, f * f * (3.0 - 2.0 * f)) * 2.0 - 1.0;
}

#if !CUBE
/// Stars: one here and there on a fine net over the sky, few bright and many faint, trembling more the lower they stand.
fn stars(d: vec3f) -> vec3f {
  let a = abs(d);
  var q = vec3f(d.xz / a.y, 0.0);
  if (a.x >= a.y && a.x >= a.z) { q = vec3f(d.yz / a.x, select(2.0, 1.0, d.x > 0.0)); }
  else if (a.z >= a.y) { q = vec3f(d.xy / a.z, select(4.0, 3.0, d.z > 0.0)); }
  let net = 74.0;
  let c = floor(q.xy * net);
  let h = pcg(u32(i32(c.x) + 500) * 1009u + u32(i32(c.y) + 500) + u32(q.z) * 1000003u);
  let r = vec4f(u2f(h), u2f(pcg(h + 1u)), u2f(pcg(h + 2u)), u2f(pcg(h + 3u)));
  let off = (q.xy - (c + 0.15 + 0.7 * r.xy) / net) / (1.0 + dot(q.xy, q.xy) * 0.5) / frame.pixel;
  let spot = exp(-dot(off, off) * 1.3);
  if (spot < 0.002) { return vec3f(0.0); }
  let tremble = 1.0 + 0.5 * (1.0 - sat(d.y * 1.6)) * sin(frame.time * (5.0 + 9.0 * r.x) + r.y * 40.0);
  let tint = mix(vec3f(1.0, 0.78, 0.58), vec3f(0.72, 0.85, 1.0), r.w);
  return tint * spot * (0.05 * pow(r.z, 9.0) + 0.9 * pow(r.z, 80.0) + 3.0 * pow(r.z, 1200.0)) * tremble;
}
/// The band of our own galaxy, with dark lanes in it.
fn galaxy(d: vec3f) -> vec3f {
  let pole = vec3f(0.61, 0.33, -0.72);
  let b = dot(d, pole);
  let along = atan2(dot(d, vec3f(0.76, 0.0, 0.65)), d.y);
  let cloud = textureSampleLevel(snowTex, sWrap, vec2f(along * 0.42, b * 0.9), SNOW_SOFT, 3.0).z + 0.6 * textureSampleLevel(snowTex, sWrap, vec2f(along * 1.3, b * 2.6), SNOW_LUMPS, 3.0).z;
  let lane = smoothstep(0.02, 0.09, abs(b + 0.03 * sin(along * 5.0)));
  return vec3f(0.80, 0.86, 1.0) * exp(-sq(b / 0.17)) * sat(cloud * 1.6 - 0.7) * mix(0.35, 1.0, lane) * 0.018;
}
/// The full moon, a little larger than life, with its grey seas.
fn moonDisc(d: vec3f) -> vec3f {
  let l = frame.sunDir;
  let right = normalize(vec3f(l.z, 0.0, -l.x));
  let up = cross(l, right);
  let q = vec2f(dot(d, right), dot(d, up)) / 0.0062;
  let r = length(q);
  let seas = textureSampleLevel(snowTex, sWrap, q * 0.10 + 0.31, SNOW_SOFT, 3.0).z * 0.8 + textureSampleLevel(snowTex, sWrap, q * 0.21 + 0.62, SNOW_LUMPS, 3.0).z * 0.5;
  let grain = textureSampleLevel(snowTex, sWrap, q * 0.5, SNOW_GRIT, 2.0).z;
  let edge = max(frame.pixel / 0.0062, 0.02);
  return vec3f(1.0, 0.95, 0.87) * mix(0.42, 1.0, smoothstep(0.45, 0.78, seas)) * (0.85 + 0.3 * grain) * (1.0 - 0.25 * r * r) * smoothstep(1.0 + edge, 1.0 - edge, r);
}
#endif

/// How far north the k-th curtain hangs where it is `u` kilometres along, wandering and folding.
fn drape(u: f32, k: u32) -> f32 {
  let s = f32(k);
  let t = frame.time;
  return -30.0 + 105.0 * s + 40.0 * sin(u / (104.0 + 37.0 * s) + t * 0.017 + s * 2.3) + 26.0 * waves(u / 58.0 + t * 0.022, k * 3u + 1u) + 9.0 * waves(u / 17.0 - t * 0.06, k * 3u + 2u);
}
/// Northern lights: thin curtains of glowing air, a hundred kilometres up and more. North is where the sun never is.
fn curtains(d: vec3f, noise: f32) -> vec3f {
  if (d.y < 0.035) { return vec3f(0.0); }
  let t = frame.time;
  // Kilometres along the curtains and towards the north, for every kilometre up.
  let flat = vec2f(dot(d.xz, vec2f(0.819, -0.574)), dot(d.xz, vec2f(0.574, 0.819))) / d.y;
  const LOW = 96.0;
  const HIGH = 300.0;
  var sum = vec3f(0.0);
  for (var k = 0u; k < 3u; k++) {
    var h0 = LOW;
    var g0 = flat.y * LOW - drape(flat.x * LOW, k);
    for (var i = 1; i <= $AURORA; i++) {
      let f = (f32(i) - noise * step(f32(i), f32($AURORA) - 0.5)) / f32($AURORA);
      let h1 = LOW + (HIGH - LOW) * f * f;
      let g1 = flat.y * h1 - drape(flat.x * h1, k);
      let gap = h1 - h0;
      // The faint light around the curtain.
      let near = min(abs(g0), abs(g1));
      if (near < 60.0) { sum += vec3f(0.05, 0.60, 0.26) * exp(-near / 16.0) * exp(-sq((h1 - 118.0) / 45.0)) * gap * 0.0016; }
      if (g0 * g1 < 0.0) {
        // Here the line of sight goes through it. Seen along a fold there is more of it to look through.
        var a = vec2f(h0, g0);
        var b = vec2f(h1, g1);
        for (var n = 0; n < 4; n++) {
          let m = mix(a.x, b.x, clamp(a.y / (a.y - b.y), 0.1, 0.9));
          let q = vec2f(m, flat.y * m - drape(flat.x * m, k));
          if (q.y * a.y > 0.0) { a = q; } else { b = q; }
        }
        let h = mix(a.x, b.x, a.y / (a.y - b.y));
        let u = flat.x * h;
        let steep = abs(flat.y * 1.5 - drape(flat.x * (h + 0.75), k) + drape(flat.x * (h - 0.75), k)) / 1.5;
        let through = 1.0 / max(steep, 0.16);
        let green = smoothstep(97.0, 106.0, h) * exp(-max(h - 106.0, 0.0) / 34.0);
        let red = smoothstep(125.0, 190.0, h) * exp(-max(h - 170.0, 0.0) / 60.0);
        let hem = smoothstep(96.0, 100.0, h) * exp(-max(h - 99.0, 0.0) / 4.0);
        let tone = vec3f(0.08, 1.0, 0.36) * green + vec3f(0.55, 0.09, 0.42) * red * 0.34 + vec3f(0.85, 0.20, 0.60) * hem * 0.30;
        // Rays stand upright in it and run along it.
        let rays = 0.50 + 0.42 * waves(u / 7.0 + t * 0.35, k * 3u + 3u) + 0.34 * waves(u / 2.1 - t * 0.8, k * 3u + 5u) + 0.16 * waves(u / 0.8 + t * 1.5, k * 3u + 7u);
        let part = smoothstep(-0.55, 0.45, waves(u / 120.0 - t * 0.03, k + 20u));
        sum += tone * max(rays, 0.04) * part * through * (1.0 - 0.22 * f32(k)) * 0.42;
      }
      h0 = h1;
      g0 = g1;
    }
  }
  return sum / max(d.y, 0.22) * smoothstep(0.045, 0.23, d.y);
}

@fragment fn fs(v: Out) -> Targets {
  let d = normalize(viewRay(v.uv));
  let painted = skySharp(d);
  var c = painted.rgb;
  let open = painted.a;
  let s = dot(d, frame.sunDir);
  if (frame.sunLight.x > 0.0) {
    // The disc, a little larger than life because no lens is perfect, and the glow of ice crystals around it.
    let a = acos(clamp(s, -1.0, 1.0));
    if (frame.sky.z > 0.0) {
      c += frame.sunLight * (0.30 * exp(-a * 42.0) + 0.035 * exp(-a * 9.0)) * (0.3 + 0.7 * open);
#if !CUBE
      if (a < 0.02) { c += moonDisc(d) * 5.0 * frame.sky.z * open; }
#endif
    } else {
#if !CUBE
      // Mirrors leave it out: shiny things work out the sun's reflection for themselves.
      let disc = smoothstep(0.0082, 0.0058, a);
      c += (mix(frame.sunLight, vec3f(frame.sunLight.r), 0.8) * (disc * 300.0 + 2.2 * exp(-a * 95.0)) + frame.sunLight * 0.55 * exp(-a * 26.0)) * open;
#endif
      c += frame.sunLight * 0.09 * exp(-a * 7.0) * (0.3 + 0.7 * open);
    }
    // Ice crystals bend its light by 22 degrees, red a little less than blue: a ring, and on either side at the same height
    // a sun dog, where the flat ones among them lie level in still air. Others mirror it into a pillar.
    let ice = frame.sky.w;
    let bent = (vec3f(a) - vec3f(0.381, 0.385, 0.391)) / vec3f(0.011, 0.013, 0.019);
    let ring = exp(-bent * bent) * (0.006 + 0.012 * ice) + vec3f(0.004 * ice) * smoothstep(0.38, 0.40, a) * exp(-(a - 0.38) * 9.0);
    c += frame.sunLight * ring * smoothstep(0.0, 0.08, d.y) * (0.25 + 0.75 * open);
    if (ice > 0.0) {
      let level = d.y - frame.sunDir.y;
      let beside = max(dot(d.xz, frame.sunDir.xz), 0.0) / max(length(d.xz) * length(frame.sunDir.xz), 1e-4);
      let turn = acos(clamp(beside, 0.0, 1.0)) * sqrt(max(1.0 - sq(frame.sunDir.y), 0.0));
      let dog = (vec3f(turn) - vec3f(0.386, 0.394, 0.404)) / vec3f(0.011, 0.013, 0.02);
      let tail = smoothstep(0.39, 0.41, turn) * exp(-(turn - 0.39) * 16.0) * 0.35;
      c += frame.sunLight * (exp(-dog * dog) + vec3f(tail)) * exp(-sq(level / 0.016)) * 0.085 * ice * (0.2 + 0.8 * open);
      c += frame.sunLight * exp(-sq(turn / 0.012)) * exp(-abs(level) * 9.0) * 0.05 * ice * (0.3 + 0.7 * open);
    }
  }
  if (frame.sky.x > 0.0) { c += curtains(d, ign(v.pos.xy, frame.frame)) * frame.sky.x * open; }
#if !CUBE
  if (frame.sky.y > 0.0 && open > 0.01) { c += (stars(d) + galaxy(d)) * open * frame.sky.y * (1.0 - 0.65 * frame.sky.z) * smoothstep(0.0, 0.12, d.y); }
#endif
  // Haze lies thickest along the ground.
  let t = exp(-hazeDepth(frame.camPos, vec3f(d.x, max(d.y, 0.015), d.z), 2600.0));
  c = c * t + (hazeColor(d) + hazeGlow(d) * (1.0 - frame.hazeSun.w)) * (1.0 - t);
  let far = frame.prevViewProj * vec4f(d, 0.0);
  return Targets(vec4f(c, 1.0), motion(v.pos.xy, far));
}
