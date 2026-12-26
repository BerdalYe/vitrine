#include "scene"
// Lays the half-size air picture over the full one, taking each pixel's share from neighbours at its own depth. SOFT takes in
// more of them: with few looks into a cloud its picture is grainy, and moving smoke never holds still long enough to settle.
// CLOUDS is for when nothing in that picture shines: what lets all light through is then nothing at all.
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@group(1) @binding(0) var depthTex: texture_depth_2d;
@group(1) @binding(1) var airTex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FsIn(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p);
}
@fragment fn fs(v: FsIn) -> @location(0) vec4f {
  let full = vec2f(textureDimensions(depthTex));
  let size = vec2f(textureDimensions(airTex));
  let q = v.uv * size - 0.5;
  let base = floor(q);
  let f = q - base;
#if SOFT
  const N = 4;
#else
  const N = 2;
#endif
#if CLOUDS
  // Four looks tell whether there is anything among the sixteen; over most of the picture there is not.
  if (all(textureGather(3, airTex, sClamp, base / size) >= vec4f(1.0)) && all(textureGather(3, airTex, sClamp, (base + vec2f(2.0, 0.0)) / size) >= vec4f(1.0))
    && all(textureGather(3, airTex, sClamp, (base + vec2f(0.0, 2.0)) / size) >= vec4f(1.0)) && all(textureGather(3, airTex, sClamp, (base + 2.0) / size) >= vec4f(1.0))) { discard; }
#endif
  let here = linearDepth(textureLoad(depthTex, vec2i(v.pos.xy), 0));
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var i = 0; i < N * N; i++) {
    let o = vec2f(f32(i % N), f32(i / N)) - f32(N / 2 - 1);
    let at = clamp(base + o, vec2f(0.0), size - 1.0);
    let z = linearDepth(textureLoad(depthTex, vec2i((at + 0.5) / size * full - 0.25), 0));
    let b = 1.0 - abs(o - f) * 2.0 / f32(N);
    let w = b.x * b.y / (0.02 + abs(z - here) / (min(here, 400.0) + 0.5)) + 1e-5;
    sum += textureLoad(airTex, vec2i(at), 0) * w;
    total += w;
  }
  return sum / total;
}
