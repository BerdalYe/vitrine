#include "scene"
// Rebuilds a full-resolution picture from several smaller, slightly shifted ones.
@group(1) @binding(0) var cur: texture_2d<f32>;
@group(1) @binding(1) var hist: texture_2d<f32>;
@group(1) @binding(2) var depthTex: texture_depth_2d;
@group(1) @binding(3) var velocityTex: texture_2d<f32>;
@group(1) @binding(4) var dst: texture_storage_2d<rgba16float, write>;

fn squash(c: vec3f) -> vec3f { return c / (1.0 + max3(c)); }
fn unsquash(c: vec3f) -> vec3f { return c / max(1.0 - max3(c), 0.002); }
fn toYcc(c: vec3f) -> vec3f {
  return vec3f(dot(c, vec3f(0.25, 0.5, 0.25)), dot(c, vec3f(0.5, 0.0, -0.5)), dot(c, vec3f(-0.25, 0.5, -0.25)));
}
fn fromYcc(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

fn history(uv: vec2f) -> vec4f {
  let size = vec2f(textureDimensions(hist));
  let p = uv * size;
  let c = floor(p - 0.5) + 0.5;
  let f = p - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let a = (c - 1.0) / size;
  let b = (c + w2 / w12) / size;
  let d = (c + 2.0) / size;
  var s = textureSampleLevel(hist, sClamp, b, 0.0) * (w12.x * w12.y);
  s += textureSampleLevel(hist, sClamp, vec2f(b.x, a.y), 0.0) * (w12.x * w0.y);
  s += textureSampleLevel(hist, sClamp, vec2f(b.x, d.y), 0.0) * (w12.x * w3.y);
  s += textureSampleLevel(hist, sClamp, vec2f(a.x, b.y), 0.0) * (w0.x * w12.y);
  s += textureSampleLevel(hist, sClamp, vec2f(d.x, b.y), 0.0) * (w3.x * w12.y);
  let k = w12.x * w12.y + w12.x * w0.y + w12.x * w3.y + w0.x * w12.y + w3.x * w12.y;
  return vec4f(max(s.rgb / k, vec3f(0.0)), textureSampleLevel(hist, sClamp, uv, 0.0).a);
}

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let res = vec2i(frame.res.xy);
  let p = (uv + frame.jitter * vec2f(0.5, -0.5)) * frame.res.xy;
  let base = vec2i(floor(p));
  let up = f32(size.x) * frame.res.z;               // output pixels per rendered pixel
  // In motion the grid of the smaller pictures would show, so neighbours are blended more there.
  let rush = length(textureLoad(velocityTex, clamp(base, vec2i(0), res - 1), 0).xy * vec2f(size));
  let tight = mix(2.3, 1.1, sat(rush * 0.3) * sat((up - 1.0) * 2.5));
  // The weight of a neighbour falls with the square of its distance, so its two directions can be worked out apart.
  let off = vec2f(base) + 0.5 - p;
  let wx = exp(-tight * (off.x + vec3f(-1.0, 0.0, 1.0)) * (off.x + vec3f(-1.0, 0.0, 1.0)));
  let wy = exp(-tight * (off.y + vec3f(-1.0, 0.0, 1.0)) * (off.y + vec3f(-1.0, 0.0, 1.0)));
  // How much this picture knows about the place: the one in the middle is always the nearest.
  let conf = exp(-1.6 * dot(off, off) * up * up);
  var sum = vec3f(0.0);
  var total = 0.0;
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  var zBest = -1.0;
  var qBest = base;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let q = clamp(base + vec2i(x, y), vec2i(0), res - 1);
      let c = toYcc(squash(max(textureLoad(cur, q, 0).rgb, vec3f(0.0))));
      let w = wx[x + 1] * wy[y + 1];
      sum += c * w;
      total += w;
      m1 += c;
      m2 += c * c;
      let z = textureLoad(depthTex, q, 0);
      if (z > zBest) { zBest = z; qBest = q; }
    }
  }
  let now = sum / total;
  m1 /= 9.0;
  let sd = sqrt(max(m2 / 9.0 - m1 * m1, vec3f(0.0)));
  var vel = textureLoad(velocityTex, qBest, 0).xy;
  if (zBest <= 0.0) {
    // Sky: only the camera moves it.
    let c = frame.prevViewProj * vec4f(viewRay(uv), 0.0);
    vel = uv - (vec2f(c.x, -c.y) / c.w * 0.5 + 0.5);
  }
  let huv = uv - vel;
  if (frame.frame < 2u || any(huv < vec2f(0.0)) || any(huv > vec2f(1.0))) {
    textureStore(dst, id.xy, vec4f(unsquash(fromYcc(now)), 1.0));
    return;
  }
  let h = history(huv);
  let speed = length(vel * vec2f(size));
  // Still pictures may keep more of the past; motion trusts the present.
  let gamma = mix(1.9, 1.0, sat(speed * 0.5));
  let hy = toYcc(squash(h.rgb));
  let lo = min(m1 - sd * gamma, now) - 0.0015;
  let hi = max(m1 + sd * gamma, now) + 0.0015;
  let mid = (lo + hi) * 0.5;
  let ext = (hi - lo) * 0.5;
  let v = (hy - mid) / max(ext, vec3f(1e-5));
  let k = max(max(abs(v.x), abs(v.y)), abs(v.z));
  let clipped = select(hy, mid + (hy - mid) / max(k, 1.0), k > 1.0);
  let limit = mix(28.0, 9.0, sat(speed * 0.25));
  let n = min(h.a + max(conf, 0.05), limit);
  let alpha = clamp(max(conf, 0.05) / n, 0.01, 1.0);
  textureStore(dst, id.xy, vec4f(unsquash(sat3(fromYcc(mix(clipped, now, alpha)))), n));
}
