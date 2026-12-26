#include "scene"
// The breath of a motor, or of the driver: a stream of vapour along a thread of knots, see fume.ts. Its billows fill the space it is
// in and drift with it, each bit as fast as the knots around it. So one sees it flow, and in a bend it does not fall into slices.
struct Fume {
  sheet: vec4f,                  // where on the screen it is, from and to
  tail: vec4f,                   // the tail lamps: where, how bright
  count: f32, soot: f32,         // how many knots; 0 white vapour, 1 black smoke
}
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@group(1) @binding(0) var<uniform> fume: Fume;
@group(1) @binding(1) var<storage, read> knots: array<vec4f>;
@group(1) @binding(2) var noiseTex: texture_3d<f32>;
@group(1) @binding(3) var smp: sampler;
@group(1) @binding(4) var depthTex: texture_depth_2d;
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = mix(fume.sheet.xy, fume.sheet.zw, vec2f(f32((0x1Au >> i) & 1u), f32((0x34u >> i) & 1u)));
  return FsIn(vec4f(p, 0.0, 1.0), p * vec2f(0.5, -0.5) + 0.5);
}
/// One size of billows, a pattern that goes along with the air. Two copies take turns, each set back before it is drawn out too far,
/// and each unseen at that moment. Small ones do so more often than large ones.
fn size(q: vec3f, v: vec3f, k: f32) -> f32 {
  let wide = 0.10 * exp2(k);
  let turn = 0.12 * exp2(k * 0.6);
  let at = frame.time / turn + k * 0.37;
  let a = fract(at);
  let b = fract(at + 0.5);
  let one = textureSampleLevel(noiseTex, smp, (q - v * (a - 0.5) * turn) / wide + k * 0.61, 0.0).w;
  let two = textureSampleLevel(noiseTex, smp, (q - v * (b - 0.5) * turn) / wide + k * 0.61 + 0.43, 0.0).w;
  return mix(one, two, abs(a * 2.0 - 1.0));
}
/// Billows, 0..1. They leave the pipe small and close together; as the stream widens they merge into larger ones.
fn billows(q: vec3f, v: vec3f, r: f32) -> f32 {
  let s = clamp(log2(r / 0.022), 0.0, 6.0);
  let k = floor(s);
  let n = mix(size(q, v, k), size(q, v, k + 1.0), s - k);
#if FINE
  return smoothstep(0.30, 0.70, n * 0.66 + size(q + 0.7, v, k - 1.0) * 0.34);
#else
  return smoothstep(0.30, 0.70, n);
#endif
}
struct Place { off: vec3f, out: f32, r: f32, dense: f32, gone: f32, v: vec3f }
/// Where in the stream a place is, in half widths. In a bend it lies between several stretches of it: each counts the more the closer it is.
fn within(q: vec3f, first: i32, last: i32) -> Place {
  var o: Place;
  o.out = 1e9;
  var all = 0.0;
  for (var k = first; k <= last; k++) {
    let ta = knots[k * 3 + 1];
    if (ta.z < 0.0) { continue; }
    let a = knots[k * 3];
    let b = knots[k * 3 + 3];
    let tb = knots[k * 3 + 4];
    let ab = b.xyz - a.xyz;
    let s = sat(dot(q - a.xyz, ab) / max(dot(ab, ab), 1e-8));
    let r = mix(a.w, b.w, s);
    let off = (q - a.xyz - ab * s) / r;
    let out = dot(off, off);
    o.out = min(o.out, out);
    if (out > 3.0) { continue; }
    let w = exp(-3.5 * out);
    all += w;
    o.off += w * off;
    o.r += w * r;
    o.dense += w * mix(ta.x, tb.x, s);
    o.gone += w * mix(ta.y, tb.y, s);
    o.v += w * mix(knots[k * 3 + 2].xyz, knots[k * 3 + 5].xyz, s);
  }
  if (all > 0.0) { o.off /= all; o.r /= all; o.dense /= all; o.gone /= all; o.v /= all; }
  return o;
}
fn whiter(c: vec3f) -> vec3f { return mix(c, vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))) * vec3f(1.38, 1.22, 1.02), 0.45); }
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let z = textureLoad(depthTex, dotAt(v.uv), 0);
  let ray = viewRay(unjitter(v.uv));
  let len = length(ray);
  let d = ray / len;
  let end = select(linearDepth(z) * len, 400.0, z <= 0.0);
  // The stretches this look goes through, and from where to where.
  var t0 = 1e9;
  var t1 = 0.0;
  var first = 999;
  var last = -1;
  for (var k = 0; k < i32(fume.count) - 1; k++) {
    if (knots[k * 3 + 1].z < 0.0) { continue; }
    let a = knots[k * 3];
    let b = knots[k * 3 + 3];
    let c = (a.xyz + b.xyz) * 0.5 - frame.camPos;
    let reach = length(b.xyz - a.xyz) * 0.5 + max(a.w, b.w) * 1.75;
    let along = dot(c, d);
    let h2 = reach * reach - (dot(c, c) - along * along);
    if (h2 <= 0.0) { continue; }
    let h = sqrt(h2);
    if (along + h < 0.12 || along - h > end) { continue; }
    t0 = min(t0, along - h);
    t1 = max(t1, along + h);
    first = min(first, k);
    last = max(last, k);
  }
  t0 = max(t0, 0.12);
  t1 = min(t1, end);
  if (last < 0 || t1 <= t0) { discard; }
  let noise = ign(v.pos.xy, frame.frame);
  let ds = (t1 - t0) / f32($LOOKS);
  let cs = dot(d, frame.sunDir);
  let phase = phaseHG(cs, 0.62) * 0.62 + phaseHG(cs, -0.15) * 0.45;
  // Light from all round, once for the whole look.
  let mid = frame.camPos + d * (t0 + t1) * 0.5;
  let open = min(textureSampleLevel(landTex, sClamp, landUv(mid.xz), 0.0).w, 1.0);
  let up = skyLight(vec3f(0.0, 1.0, 0.0)) * open * 0.62 / PI;
  let down = frame.bounce * 0.5 / PI;
  var lamps = lampLight(mid, vec3f(0.0)) * 1.1 / PI + fromLitSnow(mid, vec3f(0.0, -1.0, 0.0)) * 1.1 / PI;
  if (frame.pool.w > 0.0) { lamps += tailLight(mid, vec3f(0.0)) * 0.42 / PI; }
  for (var k = 0; k < i32(frame.street.w); k++) {
    let to = frame.heads[k].xyz - mid;
    let r2 = dot(to, to);
    if (r2 > 3600.0) { continue; }
    let s = to / sqrt(r2);
    lamps += frame.street.rgb * frame.heads[k].w * lampShape(s.y) * sq(1.0 - r2 / 3600.0) / (r2 + 0.6) * min(phaseHG(dot(d, s), 0.6), 0.5);
  }
  let toLight = select(vec3f(0.0, 1.0, 0.0), normalize(frame.sunDir + vec3f(0.0, 0.25, 0.0)), frame.sunLight.x > 0.0);
  var sun = 0.0;
  var seen = 1.0;
  var c = vec3f(0.0);
  var seenAt = 0.0;
  for (var i = 0; i < $LOOKS; i++) {
    let t = t0 + ds * (f32(i) + noise);
    let q = frame.camPos + d * t;
    if ((i & 3) == 0 && frame.sunLight.x > 0.0) { sun = sunSeen(q, vec3f(0.0), noise); }
    let p = within(q, first, last);
    if (p.out > 3.0) { continue; }
    let n = billows(q, p.v, p.r);
    // Out of the pipe it hangs together; it comes apart from its sides inwards, and the older it is the more holes there are between the billows.
    let whole = smoothstep(0.0, 0.62, n * 1.35 + 0.16 - p.out * 0.42 - p.gone * 0.95);
    // Nothing is left where the stream is looked for no further: it would end there like a pipe of glass.
    let edge = smoothstep(2.9, 1.3, p.out);
    let hides = 1.0 - exp(-p.dense * exp(-1.15 * p.out) * edge * whole * whole * (0.30 + 1.35 * n) * (1.0 - smoothstep(0.55, 1.0, p.gone)) * ds);
    if (hides < 0.0005) { continue; }
    // Each billow has a side towards the light and one away from it, and so has the stream.
#if FINE
    let relief = clamp(1.0 + (n - billows(q + toLight * 0.42 * p.r, p.v, p.r)) * 1.7, 0.35, 1.8);
#else
    let relief = 1.0 + (n - 0.5) * 0.4;
#endif
    let deep = p.dense * p.r * max(0.75 - 0.55 * dot(p.off, toLight), 0.0) * 0.34;
    let above = p.dense * p.r * max(0.75 - 0.55 * p.off.y, 0.0) * 0.20;
    var glow = up * (0.42 + 0.58 * exp(-above)) * mix(1.0, relief, 0.6) + down + lamps * mix(1.0, relief, 0.5);
    glow += frame.sunLight * phase * sun * (0.74 * exp(-deep) + 0.26 * exp(-0.25 * deep)) * relief;
    let red = q - fume.tail.xyz;
    glow += vec3f(1.0, 0.05, 0.02) * fume.tail.w * 0.13 * exp(-dot(red, red) / 1.1);
    c += whiter(glow) * mix(vec3f(1.0), vec3f(0.105, 0.10, 0.095), fume.soot) * hides * seen;
    seenAt += t * hides * seen;
    seen *= 1.0 - hides;
    if (seen < 0.02) { break; }
  }
  let hidden = 1.0 - seen;
  if (hidden < 0.002) { discard; }
  c = throughAir(c / hidden, frame.camPos + d * seenAt / hidden) * hidden;
  return vec4f(c, seen);
}
