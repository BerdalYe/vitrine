#include "scene"
@group(1) @binding(0) var cur: texture_2d<f32>;
@group(1) @binding(1) var hist: texture_2d<f32>;
@group(1) @binding(2) var depthTex: texture_depth_2d;
@group(1) @binding(3) var normalTex: texture_2d<f32>;
@group(1) @binding(4) var velocityTex: texture_2d<f32>;
@group(1) @binding(5) var dst: texture_storage_2d<rgba16float, write>;

fn squash(c: vec3f) -> vec3f { return c / (1.0 + max3(c)); }
fn unsquash(c: vec3f) -> vec3f { return c / max(1.0 - max3(c), 0.004); }

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(dst));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let full = vec2f(textureDimensions(depthTex));
  let uv = (vec2f(p) + 0.5) / vec2f(size);
  let px = vec2i(uv * full);
  let z = textureLoad(depthTex, px, 0);
  let g = textureLoad(normalTex, px, 0);
  if (z <= 0.0 || textureLoad(cur, p, 0).a < 0.0) { textureStore(dst, p, vec4f(0.0, 0.0, 0.0, -1.0)); return; }
  let N = octDecode(g.xy);
  let dist = linearDepth(z);

  // Gather neighbours that belong to the same surface; rougher surfaces share more widely.
  let step = select(1, 2, g.z > 0.22);
  var sum = vec4f(0.0);
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  var total = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let q = clamp(p + vec2i(x, y) * step, vec2i(0), size - 1);
      let c = textureLoad(cur, q, 0);
      if (c.a < 0.0) { continue; }
      let qpx = vec2i((vec2f(q) + 0.5) / vec2f(size) * full);
      let qz = linearDepth(textureLoad(depthTex, qpx, 0));
      let qn = octDecode(textureLoad(normalTex, qpx, 0).xy);
      let w = exp(-abs(qz - dist) / (0.02 * dist)) * pow(sat(dot(N, qn)), 32.0)
        * select(mix(0.08, 1.0, sat(g.z * 4.0)), 1.0, x == 0 && y == 0) + 1e-5;
      let s = squash(c.rgb);
      sum += vec4f(s, c.a) * w;
      m1 += s * w;
      m2 += s * s * w;
      total += w;
    }
  }
  let now = sum / total;
  m1 /= total;
  let sd = sqrt(max(m2 / total - m1 * m1, vec3f(0.0)));

  // A mirror image moves as if it sat behind the glass at the hit distance, not with the surface.
  let P = worldFromDepth((vec2f(px) + 0.5) / full, z);
  let dir = normalize(P - frame.camPos);
  let behind = P + dir * now.a * sat(1.0 - g.z * 2.5);
  let clip = frame.prevViewProj * vec4f(behind, 1.0);
  let mirrored = vec2f(clip.x, -clip.y) / clip.w * 0.5 + 0.5;
  let moved = uv - textureLoad(velocityTex, px, 0).xy;
  let huv = select(moved, mirrored, now.a < 500.0 && g.z < 0.4);
  var alpha = 1.0;
  var h = vec4f(0.0);
  if (all(huv > vec2f(0.0)) && all(huv < vec2f(1.0)) && frame.frame > 1u) {
    h = textureSampleLevel(hist, sClamp, huv, 0.0);
    if (h.a >= 0.0) { alpha = 0.08; }
  }
  let slack = 1.6 + g.z * 3.0;
  let clamped = clamp(squash(max(h.rgb, vec3f(0.0))), m1 - sd * slack - 0.01, m1 + sd * slack + 0.01);
  let speed = length((huv - uv) * vec2f(size));
  alpha = max(alpha, min(speed * 0.01, 0.2));
  textureStore(dst, p, vec4f(unsquash(mix(clamped, now.rgb, alpha)), now.a));
}
