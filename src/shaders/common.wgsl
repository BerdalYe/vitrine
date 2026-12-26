const PI = 3.14159265358979;
const INF = 1e30;

fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
fn sat3(x: vec3f) -> vec3f { return clamp(x, vec3f(0.0), vec3f(1.0)); }
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn max3(c: vec3f) -> f32 { return max(c.x, max(c.y, c.z)); }
fn sq(x: f32) -> f32 { return x * x; }

/// Orthonormal basis around a unit vector; columns are tangent, bitangent, normal (Duff et al. 2017).
fn basis(n: vec3f) -> mat3x3f {
  let s = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  return mat3x3f(
    vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x),
    vec3f(b, s + n.y * n.y * a, -n.y),
    n);
}

fn octEncode(n: vec3f) -> vec2f {
  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  let s = select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));
  return select((1.0 - abs(p.yx)) * s, p, n.z >= 0.0);
}
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  let t = max(-n.z, 0.0);
  n = vec3f(n.xy + select(vec2f(t), vec2f(-t), n.xy >= vec2f(0.0)), n.z);
  return normalize(n);
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn hash3(p: vec3u) -> u32 { return pcg(p.x + pcg(p.y + pcg(p.z))); }
fn u2f(x: u32) -> f32 { return f32(x >> 8u) * (1.0 / 16777216.0); }

/// Interleaved gradient noise, shifted every frame so temporal filters average it out.
fn ign(p: vec2f, frame: u32) -> f32 {
  let q = p + 5.588238 * f32(frame % 64u);
  return fract(52.9829189 * fract(dot(q, vec2f(0.06711056, 0.00583715))));
}
/// Evenly spread point set, in integer arithmetic so it stays exact for millions of points.
fn r2(i: u32) -> vec2f {
  return vec2f(u2f(0x80000000u + i * 3242174889u), u2f(0x80000000u + i * 2447445414u));
}
fn vogel(i: f32, n: f32, phi: f32) -> vec2f {
  let r = sqrt((i + 0.5) / n);
  let a = i * 2.39996323 + phi;
  return r * vec2f(cos(a), sin(a));
}

/// Black-body colour with luminance following Stefan-Boltzmann, normalised to 1 at 1800 K.
fn blackbody(kelvin: f32) -> vec3f {
  let t = max(kelvin, 400.0);
  // Planck at 610, 550, 465 nm relative to 1800 K; exponents are hc/(lambda k).
  let c = vec3f(23587.0, 26160.0, 30942.0);
  return exp(c * (1.0 / 1800.0 - 1.0 / t)) * vec3f(1.0, 0.36, 0.055);
}
