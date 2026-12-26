#include "common"
// Each pixel collects the blur discs that would land on it.
struct Params { frame: u32, blades: f32 }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var src: texture_2d<f32>;
@group(1) @binding(2) var smp: sampler;
@group(1) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(dst));
  if (any(vec2f(id.xy) >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / size;
  let c = textureSampleLevel(src, smp, uv, 0.0);
  let phi = ign(vec2f(id.xy), 0u) * 6.2831853;
  var far = vec4f(c.rgb, 1.0) * sat(c.a);
  var near = vec4f(0.0);
  let area = PI * $RADIUS * $RADIUS / f32($TAPS);
  for (var i = 0; i < $TAPS; i++) {
    let o = vogel(f32(i), f32($TAPS), phi) * $RADIUS;
    let dist = length(o);
    let s = textureSampleLevel(src, smp, uv + o / size, 0.0);
    // Things behind may not bleed over a sharper pixel in front.
    let coc = select(s.a, min(s.a, max(c.a, 0.0) * 1.5), s.a > c.a);
    let kf = sat(coc - dist + 1.0) / max(coc * coc, 1.0);
    far += vec4f(s.rgb, 1.0) * kf * area * 0.32;
    let n = max(-s.a, 0.0);
    let kn = sat(n - dist + 1.0) / max(n * n * PI, PI) * area * step(0.5, n);
    near += vec4f(s.rgb, 1.0) * kn;
  }
  let f = far.rgb / max(far.a, 1e-4);
  let a = sat(near.a * 1.25);
  let n = near.rgb / max(near.a, 1e-4);
  let farMix = smoothstep(0.35, 1.4, c.a);
  let base = select(c.rgb, f, far.a > 1e-3);
  let rgb = mix(mix(c.rgb, base, farMix), n, a);
  textureStore(dst, id.xy, vec4f(rgb, max(farMix, a)));
}
