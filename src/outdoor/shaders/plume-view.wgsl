#include "scene"
#include "plume"
#include "hull"
// Looks through the cloud, step by step from the eye to whatever stands behind it.
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@group(1) @binding(0) var<uniform> plume: Plume;
@group(1) @binding(1) var airTex: texture_3d<f32>;
@group(1) @binding(2) var smp: sampler;
@group(1) @binding(3) var noiseTex: texture_3d<f32>;
@group(1) @binding(4) var lightTex: texture_3d<f32>;
@group(1) @binding(5) var depthTex: texture_depth_2d;
@group(1) @binding(6) var hullTex: texture_3d<f32>;
@group(1) @binding(7) var<storage, read> roofs: array<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FsIn(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}
/// Billows too small for the cells. They go along with the air: two copies take turns, each set back before it is drawn out
/// too far, and each unseen at that moment.
const TURN = 0.55;
fn billows(p: vec3f, v: vec3f, size: f32, blur: f32) -> f32 {
  let lod = log2(max(blur * 64.0 / size, 1.0));
  let a = fract(frame.time / TURN);
  let b = fract(frame.time / TURN + 0.5);
  let one = textureSampleLevel(noiseTex, smp, (p - v * (a - 0.5) * TURN) / size, lod).w;
  let two = textureSampleLevel(noiseTex, smp, (p - v * (b - 0.5) * TURN) / size + 0.43, lod).w;
  return mix(one, two, abs(a * 2.0 - 1.0));
}
/// `blur` is how much of it one look takes in, metres.
fn shape(q: vec3f, v: vec3f, blur: f32) -> f32 {
#if FINE
  return smoothstep(0.24, 0.74, billows(q, v, plume.cell * 7.2, blur) * 0.64 + billows(q + 7.7, v, plume.cell * 2.6, blur) * 0.36);
#else
  return smoothstep(0.24, 0.74, billows(q, v, plume.cell * 5.4, blur));
#endif
}
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let z = textureLoad(depthTex, dotAt(v.uv), 0);
  let ray = viewRay(unjitter(v.uv));
  let len = length(ray);
  let d = ray / len;
  let end = select(linearDepth(z) * len, 400.0, z <= 0.0);
  let lo = max(plume.lo, vec3f(plume.low.x + plume.cell, -1e4, plume.low.y + plume.cell));
  let hi = min(plume.hi, vec3f(plume.low.x + plume.size.x - plume.cell, 1e4, plume.low.y + plume.size.z - plume.cell));
  let one = (lo - frame.camPos) / d;
  let two = (hi - frame.camPos) / d;
  let near = min(one, two);
  let far = max(one, two);
  let t0 = max(max(near.x, max(near.y, near.z)), 0.15);
  let t1 = min(min(far.x, min(far.y, far.z)), end);
  if (t1 <= t0) { discard; }
  // Steps grow with distance: as many for the first metres as for all that lies behind.
  let steps = f32($RAYS);
  let noise = ign(v.pos.xy, frame.frame);
  let grow = 6.0;
  let cs = dot(d, frame.sunDir);
  // Fine crystals throw light forward, and what bounces about in the cloud comes out on all sides.
  let phase = phaseHG(cs, 0.62) * 0.62 + phaseHG(cs, -0.15) * 0.45;
  let toLight = normalize(vec3f(0.0, 0.5, 0.0) + frame.sunDir * select(0.0, 1.0, frame.sunLight.x > 0.0));
  var seen = 1.0;
  var c = vec3f(0.0);
  var seenAt = 0.0;
  var last = t0;
  let patches = plume.n / 4;
  for (var i = 0.0; i < steps; i += 1.0) {
    let f = (i + 1.0) / steps;
    let next = t0 + (t1 - t0) * f / (f + (1.0 - f) * mix(1.0, grow, sat((t1 - t0) / 30.0)));
    let ds = next - last;
    let t = last + ds * noise;
    last = next;
    let q = frame.camPos + d * t;
    let under = min(vec2i(fract(q.xz / plume.size.xz) * f32(patches)), vec2i(patches - 1));
    if (q.y > roofs[patches * (patches + under.y) + under.x]) { continue; }
    let h = q.y - groundAt(q.xz);
    if (h > plume.size.y - plume.rise || h < -0.6 || indoors(q)) { continue; }
    // Its sides are never flat: larger swirls than the cells can hold push them out and in, more so the higher up, but not at
    // the car, where the dust has only just been thrown up.
    // Seen through its windows, the car is empty.
    let gap = hullAt((frame.carInverse * vec4f(q, 1.0)).xyz).w;
    if (gap <= 0.0) { continue; }
    let swirl = textureSampleLevel(noiseTex, smp, (q - plume.swept) / (plume.cell * 24.0), log2(max(t * frame.pixel * 128.0 / (plume.cell * 24.0), 1.0))).xyz * 2.0 - 1.0;
    let bulge = swirl * vec3f(1.0, 0.45, 1.0) * plume.cell * 4.5 * smoothstep(0.05, HULL_FAR, gap) * (0.35 + 0.65 * smoothstep(0.0, 1.2, h));
    let p = vec3f(q.x + bulge.x, clamp(h + bulge.y, plume.rise * 0.5, plume.size.y - plume.rise * 0.5), q.z + bulge.z) / plume.size;
    var a = textureSampleLevel(airTex, smp, p, 0.0);
    // The block travels with the car and leaves dust behind: well before its walls the cloud comes apart.
    let out = length((q.xz - plume.low) / plume.size.xz * 2.0 - 1.0);
    a.w *= 1.0 - smoothstep(0.62, 0.98, out);
    if (a.w < 0.004) { continue; }
    // Where it is thin it comes apart into wisps, where it is thick only its outside is uneven.
    let blur = max(ds * 0.3, t * frame.pixel * 2.0);
    let n = shape(q, a.xyz, blur);
    let full = a.w / (a.w + plume.torn);
    // Dry powder is no vapour: as long as there is little of it, it hangs in the air as a veil, denser here and thinner there.
    // Only a thick cloud of it has billows.
    let veil = smoothstep(0.85, 0.45, full);
    let left = mix(smoothstep(0.0, 0.55, full * 1.75 - (1.0 - n) * (1.1 - 0.6 * full)), smoothstep(0.0, 0.22, full), veil * 0.8);
    if (left <= 0.0) { continue; }
    var dust = a.w * left * mix(0.5 + 2.2 * n, 0.55 + 0.75 * n, veil);
    // Close to the lens it thins out, or the car could not be seen for its own cloud.
    dust *= mix(0.05 + 0.95 * smoothstep(2.5, 10.0, t), 1.0, frame.night.z);
    let hides = 1.0 - exp(-dust * ds);
    let light = textureSampleLevel(lightTex, smp, p, 0.0);
    // Every billow has a bright side and a shaded one.
    let relief = clamp(1.0 + (n - shape(q + toLight * plume.cell * 1.1, a.xyz, blur)) * 1.5 * (1.0 - 0.7 * veil), 0.35, 1.8);
    let glow = (light.rgb + frame.sunLight * light.a * phase) * relief;
    c += glow * hides * seen;
    seenAt += t * hides * seen;
    seen *= 1.0 - hides;
    if (seen < 0.015) { seen = 0.0; break; }
  }
  let hidden = 1.0 - seen;
  if (hidden < 0.002) { discard; }
  c = throughAir(c / hidden, frame.camPos + d * seenAt / hidden) * hidden;
  return vec4f(c, seen);
}
