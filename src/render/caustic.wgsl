#include "radiance"
// Photons from the sun, bent through the glass and counted where they land.
struct Params { seed: u32, total: f32, mode: u32, pad: u32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read_write> bins: array<atomic<u32>>;
#if RESOLVE
@group(1) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
#endif
const N = 512;

#if RESOLVE
fn bin(p: vec2i, c: i32) -> f32 {
  let q = clamp(p, vec2i(0), vec2i(N - 1));
  return f32(atomicLoad(&bins[(q.y * N + q.x) * 3 + c]));
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = vec2i(id.xy);
  let expected = params.total / f32(N * N) * 64.0;
  // Blur just enough to hide counting noise: wide at first, narrow once many photons have landed.
  let r = select(2, 4, expected < 64.0 * 24.0);
  var s = vec3f(0.0);
  var w = 0.0;
  for (var y = -r; y <= r; y++) {
    for (var x = -r; x <= r; x++) {
      let k = exp(-f32(x * x + y * y) / f32(r * r) * 2.0);
      s += vec3f(bin(p + vec2i(x, y), 0), bin(p + vec2i(x, y), 1), bin(p + vec2i(x, y), 2)) * k;
      w += k;
    }
  }
  // Colour needs far more photons than brightness does, so it fades in as they arrive.
  s = mix(vec3f(dot(s, vec3f(1.0 / 3.0))), s, sat(expected / 64.0 / 20.0));
  textureStore(dst, id.xy, vec4f(min(s / w / max(expected, 1.0), vec3f(40.0)), 1.0));
}
#else
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x + id.y * 65536u;
  if (params.mode == 0u) {
    if (index < arrayLength(&bins)) { atomicStore(&bins[index], 0u); }
    return;
  }
  let inst = u32(frame.causticOn.y);
  let m = materials[instances[inst].material];
  let xi = r2(index % 65536u + (index / 65536u) * 32768u + params.seed * 131072u);
  let xs = vec2f(u2f(hash3(vec3u(index, params.seed, 1u))), u2f(hash3(vec3u(index, params.seed, 2u))));
  let q = xi * 2.0 - 1.0;
  let target0 = vec3f(frame.caustic.x + q.x * frame.caustic.z, frame.caustic.w, frame.caustic.y + q.y * frame.caustic.z);
  let sunward = normalize(basis(frame.sun.dir) * vec3f(vogel(xs.x * 64.0, 64.0, xs.y * 6.28) * frame.sun.tanRadius, 1.0));
  let reach = (frame.causticOn.w + frame.causticOn.z - frame.caustic.w) / max(sunward.y, 0.1) + frame.causticOn.z;
  let channel = index % 3u;                    // each photon carries one colour, so glass can spread them
  let ior = m.ior + m.dispersion * (f32(channel) - 1.0);
  let absorb = -log(max(m.attenuation[channel], 1e-3)) / max(m.attenuationDistance, 1e-4);
  var o = target0 + sunward * reach;
  var d = -sunward;
  var power = 1.0;
  var inside = false;
  for (var i = 0; i < 9; i++) {
    let h = traceImpl(o, d, 1e3, FLAG_GLASS, false, i32(inst));
    if (h.inst == 0xffffffffu) { break; }
    let g = hitGeometry(h);
    let n = select(g.N, -g.N, dot(g.N, d) > 0.0);
    let eta = select(ior, 1.0 / ior, inside);
    if (inside) { power *= exp(-absorb * h.t); }
    let F = fresnelDielectric(sat(-dot(d, n)), eta);
    let t = refract(d, n, 1.0 / eta);
    let pick = u2f(hash3(vec3u(index, params.seed, 3u + u32(i))));
    if (pick < F || dot(t, t) < 0.5) { d = reflect(d, n); o = offsetRay(g.P, n); }
    else { d = t; o = offsetRay(g.P, -n); inside = !inside; }
  }
  if (inside || d.y > -0.02) { return; }
  let land = o + d * ((frame.caustic.w - o.y) / d.y);
  if (o.y < frame.caustic.w) { return; }
  let uv = (land.xz - frame.caustic.xy) / frame.caustic.z * 0.5 + 0.5;
  if (any(uv <= vec2f(0.0)) || any(uv >= vec2f(1.0))) { return; }
  let p = vec2u(uv * f32(N));
  // Three channels share the photons, so each stands for three times its count.
  atomicAdd(&bins[(p.y * u32(N) + p.x) * 3u + channel], u32(power * 3.0 * 64.0));
}
#endif
