#include "bsdf"
// Paints the whole sky, all around and from the horizon up: clear air as worked out beforehand, and clouds in front of it.
// Alpha is how much of what lies beyond the clouds is seen: stars, moon, the sun's disc.
struct Params {
  toward: vec4f,   // to the sun or moon; share of the sky that is covered
  low: vec4f,      // its light at the low clouds; how full the sky is of high, thin ones
  high: vec4f,     // and at those; drift with the wind, x, kilometres
  above: vec4f,    // off the open sky; drift, z
  below: vec4f,    // back up from the snow
}
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var domeTex: texture_2d<f32>;
@group(1) @binding(2) var smp: sampler;

fn way(c: vec2i) -> vec2f {
  let a = u2f(pcg(u32(c.x + 40000) * 7919u + u32(c.y + 40000))) * 6.2831853;
  return vec2f(cos(a), sin(a));
}
/// Smooth noise, about -0.7..0.7.
fn rolling(p: vec2f) -> f32 {
  let c = floor(p);
  let i = vec2i(c);
  let f = p - c;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = mix(dot(way(i), f), dot(way(i + vec2i(1, 0)), f - vec2f(1.0, 0.0)), u.x);
  let b = mix(dot(way(i + vec2i(0, 1)), f - vec2f(0.0, 1.0)), dot(way(i + vec2i(1, 1)), f - vec2f(1.0, 1.0)), u.x);
  return mix(a, b, u.y);
}
/// Heaped noise, 0..1: round tops with creases between them.
fn heaped(p: vec2f) -> f32 {
  let c = floor(p);
  var near = 1.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let k = c + vec2f(f32(x), f32(y));
      let h = pcg(u32(i32(k.x) + 40000) * 6151u + u32(i32(k.y) + 40000));
      let d = k + vec2f(u2f(h), u2f(pcg(h))) - p;
      near = min(near, dot(d, d));
    }
  }
  return 1.0 - sqrt(near);
}
/// How much cloud there is above a spot, as optical depth. `fine` adds what only the eye needs.
fn lowCloud(p: vec2f, fine: bool) -> f32 {
  let cover = params.toward.w;
  if (cover <= 0.0) { return 0.0; }
  let bend = vec2f(rolling(p * 0.13 + 3.1), rolling(p * 0.13 + 17.7)) * 1.9;
  let q = p + bend;
  // The more of the sky is covered, the less it heaps up: snow falls out of a soft, wide layer and not out of round lumps.
  let closed = smoothstep(0.55, 0.92, cover);
  let round = mix(0.34, 0.05, closed);
  var n = rolling(q * 0.085 + 9.0) * 0.95 + rolling(q * 0.21) * 0.55 + rolling(q * 0.5 + 5.0) * 0.26;
  n += (heaped(q * 0.55) - 0.55) * round + (heaped(q * 1.4 + 3.7) - 0.55) * round * 0.5;
  if (fine) { n += rolling(q * 2.6) * 0.11 + (heaped(q * 3.6) - 0.55) * 0.075 + rolling(q * 7.0) * 0.05 + rolling(q * 17.0) * 0.028; }
  let edge = mix(0.62, -0.62, cover);
  let body = max(n - edge, 0.0);
  // A closed sky is a thick, even blanket with little in it.
  return body * mix(13.0, 6.5, closed) * (1.0 - exp(-body * 5.0)) + 9.0 * smoothstep(0.72, 1.0, cover);
}
fn highCloud(p: vec2f) -> f32 {
  let much = params.low.w;
  if (much <= 0.0) { return 0.0; }
  // Ice falling out of it is drawn into long threads by the wind.
  let t = vec2f(p.x * 0.85 + p.y * 0.53, p.y * 0.85 - p.x * 0.53);
  let bend = vec2f(rolling(t * 0.034), rolling(t * 0.034 + 8.0)) * 8.0 + vec2f(rolling(t * 0.13 + 4.0), rolling(t * 0.13 + 1.0)) * 1.6;
  let q = t + bend;
  let patches = rolling(q * 0.028 + 2.0) + 0.5 * rolling(q * 0.07);
  var n = rolling(q * vec2f(0.05, 0.16)) * 0.6 + rolling(q * vec2f(0.12, 0.42) + 4.0) * 0.42 + rolling(q * vec2f(0.42, 1.2)) * 0.22;
  n += (rolling(q * vec2f(0.9, 4.1)) * 0.15 + rolling(q * vec2f(2.6, 8.0)) * 0.09) * sat(0.5 + rolling(q * 0.3 + 6.0) * 1.8);
  n = n * 0.75 + patches * 1.15 + mix(-0.5, 0.2, much);
  return sq(max(n, 0.0)) * 1.5;
}
/// Kilometres to a layer at height `h`, over a round Earth.
fn wayTo(up: f32, h: f32) -> f32 {
  let r = 6360.0;
  return sqrt(r * r * up * up + 2.0 * r * h + h * h) - r * up;
}
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let el = pow(v.uv.y, 1.5) * 0.5 * PI;
  let az = v.uv.x * 2.0 * PI;
  let d = vec3f(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  // The picture without clouds is small and runs round: its first and last column meet.
  let x = v.uv.x * 64.0 - 0.5;
  let at = vec2i(i32(floor(x)) & 63, (i32(floor(x)) + 1) & 63);
  let y = clamp(v.uv.y * 32.0 - 0.5, 0.0, 30.999);
  let r = i32(floor(y));
  let clear = mix(mix(textureLoad(domeTex, vec2i(at.x, r), 0), textureLoad(domeTex, vec2i(at.y, r), 0), fract(x)),
    mix(textureLoad(domeTex, vec2i(at.x, r + 1), 0), textureLoad(domeTex, vec2i(at.y, r + 1), 0), fract(x)), fract(y)).rgb;
  let l = params.toward.xyz;
  let flat = l.xz / max(length(l.xz), 1e-3);
  let c = dot(d, l);
  let drift = vec2f(params.high.w, params.above.w);
  let sky = params.above.rgb;
  let land = params.below.rgb;
  var color = clear;
  var open = 1.0;

  let far = wayTo(d.y, 9.0);
  let thin = highCloud(d.xz * far + drift * 0.6) * min(1.0 / max(d.y, 0.22), 3.2);
  if (thin > 0.001) {
    let a = 1.0 - exp(-thin);
    // Ice glows around the sun and is faint elsewhere.
    let glow = min(phaseHG(c, 0.72), 1.6) * 0.75 + phaseHG(c, 0.2) * 0.8;
    let lit = params.high.rgb * glow + sky * 0.8 + land * 0.25;
    let fade = exp(-far / 170.0);
    color = mix(color, mix(clear, lit, fade), a);
    open *= 1.0 - a;
  }

  let dist = wayTo(d.y, 2.2);
  let p = d.xz * dist + drift;
  let much = lowCloud(p, dist < 60.0);
  if (much > 0.002) {
    let slant = min(1.0 / max(d.y, 0.16), 5.0);
    let a = 1.0 - exp(-much * 1.1 * sqrt(slant));
    // Towards the sun: how much cloud stands in the way of its light. When it is low, that way is long.
    let long = clamp(0.55 / max(abs(l.y), 0.12), 0.5, 3.4);
    var way0 = 0.0;
    for (var i = 0; i < 5; i++) {
      let t = (f32(i) + 0.6) / 5.0;
      way0 += lowCloud(p + flat * long * t * t, false) * (2.0 * t) / 5.0;
    }
    let ahead = way0 * 0.55;
    let through = 1.0 / (1.0 + 0.115 * much);
    // Straight through thin places, thrown about in thick ones; the side that faces the sun is brightest.
    let near = exp(-0.55 * (ahead + much * 0.35));
    let soft = 1.0 / (1.0 + 0.55 * ahead);
    let silver = min(phaseHG(c, 0.8), 2.4) * 0.6 * near;
    let side = (0.055 + 0.25 * soft * soft) * soft;
    let low = params.low.rgb * (silver + side * mix(0.35, 1.0, through) + max(l.y, 0.0) * through * 0.30 * soft);
    let lit = low + sky * mix(0.32, 1.0, through) + land * (1.0 - through) * 0.62;
    let fade = exp(-dist / 75.0);
    color = mix(color, mix(mix(clear, lit, 0.35), lit, fade), a);
    open *= (1.0 - a) * exp(-much * 2.0);
  }
  return vec4f(color, open);
}
