// Packs pictures into the graphics chip's own compressed form, 16 dots at a time: a quarter of the memory, read four times as fast.
// Each block becomes a line between two colours, and for each dot a step along it. Where one channel goes its own way, as
// see-through edges and slopes do, that one gets a line of its own.
@group(1) @binding(0) var src: texture_2d<f32>;
@group(1) @binding(1) var<storage, read_write> out: array<u32>;
struct Job { start: u32, across: u32, down: u32, pad: u32 }     // first word, blocks in a row (padded), rows
@group(1) @binding(2) var<uniform> job: Job;
fn sat(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
#if ASTC
@group(1) @binding(3) var<storage, read> tables: array<u32>;   // 0: nearest of 192 steps for each of 256, 256: what a step means, 448: five trits packed
#endif

var<private> dots: array<vec4f, 16>;

/// Where a block's colours spread most.
fn axis(mean: vec4f, mask: vec4f) -> vec4f {
  var m: array<vec4f, 4>;
  for (var i = 0; i < 16; i++) {
    let d = (dots[i] - mean) * mask;
    m[0] += d * d.x;
    m[1] += d * d.y;
    m[2] += d * d.z;
    m[3] += d * d.w;
  }
  var v = m[0];
  if (dot(m[1], m[1]) > dot(v, v)) { v = m[1]; }
  if (dot(m[2], m[2]) > dot(v, v)) { v = m[2]; }
  if (dot(m[3], m[3]) > dot(v, v)) { v = m[3]; }
  for (var i = 0; i < 6; i++) {
    let w = m[0] * v.x + m[1] * v.y + m[2] * v.z + m[3] * v.w;
    let k = max(max(abs(w.x), abs(w.y)), max(abs(w.z), abs(w.w)));
    if (k < 1e-6) { break; }
    v = w / k;
  }
  let l = length(v);
  return select(vec4f(0.0), v / l, l > 1e-6);
}
struct Line { a: vec4f, b: vec4f }
fn span(mean: vec4f, mask: vec4f) -> Line {
  let v = axis(mean, mask);
  var lo = 0.0;
  var hi = 0.0;
  for (var i = 0; i < 16; i++) {
    let t = dot(dots[i] - mean, v);
    lo = min(lo, t);
    hi = max(hi, t);
  }
  return Line(clamp(mean + v * lo, vec4f(0.0), vec4f(255.0)), clamp(mean + v * hi, vec4f(0.0), vec4f(255.0)));
}
/// The two ends that fit best once every dot has its step `w`, 0..1.
fn refit(l: Line, w: ptr<function, array<f32, 16>>, mask: vec4f) -> Line {
  var aa = 0.0;
  var ab = 0.0;
  var bb = 0.0;
  var x = vec4f(0.0);
  var y = vec4f(0.0);
  for (var i = 0; i < 16; i++) {
    let t = (*w)[i];
    aa += (1.0 - t) * (1.0 - t);
    ab += t * (1.0 - t);
    bb += t * t;
    x += dots[i] * (1.0 - t);
    y += dots[i] * t;
  }
  let det = aa * bb - ab * ab;
  if (det < 1e-3) { return l; }
  return Line(mix(l.a, clamp((x * bb - y * ab) / det, vec4f(0.0), vec4f(255.0)), mask), mix(l.b, clamp((y * aa - x * ab) / det, vec4f(0.0), vec4f(255.0)), mask));
}

struct Bits { v: vec4u, at: u32 }
fn put(b: ptr<function, Bits>, value: u32, count: u32) {
  let i = (*b).at >> 5u;
  let s = (*b).at & 31u;
  (*b).v[i] |= value << s;
  if (s + count > 32u) { (*b).v[i + 1u] |= value >> (32u - s); }
  (*b).at += count;
}

#if BC7
const STEPS16 = array<f32, 16>(0., 4., 9., 13., 17., 21., 26., 30., 34., 38., 43., 47., 51., 55., 60., 64.);
const STEPS4 = array<f32, 4>(0., 21., 43., 64.);
struct Coded { bits: vec4u, error: f32 }

/// One line through all four channels, 16 steps.
fn whole(mean: vec4f) -> Coded {
  var line = span(mean, vec4f(1.0));
  var best = Coded(vec4u(0u), 1e30);
  for (var round = 0; round < 3; round++) {
    // Seven bits for each channel and one they share.
    var e: array<vec4u, 2>;
    var p: vec2u;
    for (var k = 0; k < 2; k++) {
      let c = select(line.b, line.a, k == 0);
      let q0 = clamp(floor(c * 0.5 + 0.5), vec4f(0.0), vec4f(127.0));
      let q1 = clamp(floor((c - 1.0) * 0.5 + 0.5), vec4f(0.0), vec4f(127.0));
      let e0 = c - q0 * 2.0;
      let e1 = c - q1 * 2.0 - 1.0;
      p[k] = select(0u, 1u, dot(e1, e1) < dot(e0, e0));
      e[k] = vec4u(select(q0, q1, p[k] == 1u));
    }
    let a = vec4f(e[0] * 2u + p.x);
    let b = vec4f(e[1] * 2u + p.y);
    let d = b - a;
    let k = 1.0 / max(dot(d, d), 1e-6);
    var w: array<f32, 16>;
    var ix: array<u32, 16>;
    var error = 0.0;
    for (var i = 0; i < 16; i++) {
      let t = sat(dot(dots[i] - a, d) * k) * 64.0;
      var j = u32(t / 64.0 * 15.0 + 0.5);
      if (j > 0u && abs(STEPS16[j - 1u] - t) < abs(STEPS16[j] - t)) { j--; }
      if (j < 15u && abs(STEPS16[j + 1u] - t) < abs(STEPS16[j] - t)) { j++; }
      ix[i] = j;
      w[i] = STEPS16[j] / 64.0;
      let r = floor((a * (64.0 - STEPS16[j]) + b * STEPS16[j] + 32.0) / 64.0) - dots[i];
      error += dot(r, r);
    }
    if (error < best.error) {
      let flip = ix[0] > 7u;
      let e0 = select(e[0], e[1], flip);
      let e1 = select(e[1], e[0], flip);
      var o = Bits(vec4u(0u), 0u);
      put(&o, 64u, 7u);
      for (var c = 0; c < 4; c++) { put(&o, e0[c], 7u); put(&o, e1[c], 7u); }
      put(&o, select(p.x, p.y, flip), 1u);
      put(&o, select(p.y, p.x, flip), 1u);
      for (var i = 0; i < 16; i++) { put(&o, select(ix[i], 15u - ix[i], flip), select(4u, 3u, i == 0)); }
      best = Coded(o.v, error);
    }
    line = refit(Line(a, b), &w, vec4f(1.0));
  }
  return best;
}
/// Three channels on one line, the fourth, `alone`, on its own; four steps each.
fn split(mean: vec4f, alone: u32) -> Coded {
  var mask = vec4f(1.0);
  mask[alone] = 0.0;
  var line = span(mean, mask);
  var lo = 255.0;
  var hi = 0.0;
  for (var i = 0; i < 16; i++) {
    lo = min(lo, dots[i][alone]);
    hi = max(hi, dots[i][alone]);
  }
  line.a[alone] = lo;
  line.b[alone] = hi;
  var best = Coded(vec4u(0u), 1e30);
  for (var round = 0; round < 2; round++) {
    var qa = vec4u(clamp(floor(line.a * 127.0 / 255.0 + 0.5), vec4f(0.0), vec4f(127.0)));
    var qb = vec4u(clamp(floor(line.b * 127.0 / 255.0 + 0.5), vec4f(0.0), vec4f(127.0)));
    var a = vec4f((qa << vec4u(1u)) | (qa >> vec4u(6u)));
    var b = vec4f((qb << vec4u(1u)) | (qb >> vec4u(6u)));
    qa[alone] = u32(line.a[alone] + 0.5);
    qb[alone] = u32(line.b[alone] + 0.5);
    a[alone] = f32(qa[alone]);
    b[alone] = f32(qb[alone]);
    let d = (b - a) * mask;
    let k = 1.0 / max(dot(d, d), 1e-6);
    let da = b[alone] - a[alone];
    var w: array<f32, 16>;
    var ix: array<u32, 16>;
    var iy: array<u32, 16>;
    var error = 0.0;
    for (var i = 0; i < 16; i++) {
      let t = u32(sat(dot(dots[i] - a, d) * k) * 3.0 + 0.5);
      let u = u32(sat((dots[i][alone] - a[alone]) / select(da, 1.0, abs(da) < 0.5)) * 3.0 + 0.5);
      ix[i] = t;
      iy[i] = u;
      w[i] = STEPS4[t] / 64.0;
      var s = vec4f(STEPS4[t]);
      s[alone] = STEPS4[u];
      let r = floor((a * (64.0 - s) + b * s + 32.0) / 64.0) - dots[i];
      error += dot(r, r);
    }
    if (error < best.error) {
      let fx = ix[0] > 1u;
      let fy = iy[0] > 1u;
      let last = vec2u(select(qa[alone], qb[alone], fy), select(qb[alone], qa[alone], fy));
      var e0 = select(qa, qb, fx);
      var e1 = select(qb, qa, fx);
      // The odd one travels as see-through-ness, and that in its place.
      if (alone != 3u) { e0[alone] = e0.w; e1[alone] = e1.w; }
      var o = Bits(vec4u(0u), 0u);
      put(&o, 32u, 6u);
      put(&o, (alone + 1u) & 3u, 2u);
      for (var c = 0; c < 3; c++) { put(&o, e0[c], 7u); put(&o, e1[c], 7u); }
      put(&o, last.x, 8u);
      put(&o, last.y, 8u);
      for (var i = 0; i < 16; i++) { put(&o, select(ix[i], 3u - ix[i], fx), select(2u, 1u, i == 0)); }
      for (var i = 0; i < 16; i++) { put(&o, select(iy[i], 3u - iy[i], fy), select(2u, 1u, i == 0)); }
      best = Coded(o.v, error);
    }
    line = refit(Line(a, b), &w, mask);
  }
  return best;
}
#endif

#if ASTC
/// What steps mean and which step is nearest; `fine` has 192 of them, otherwise 48.
fn meaning(q: vec4u, fine: bool) -> vec4f {
  let at = q + select(947u, 256u, fine);
  return vec4f(f32(tables[at.x]), f32(tables[at.y]), f32(tables[at.z]), f32(tables[at.w]));
}
fn nearest(c: vec4f, fine: bool) -> vec4u {
  let i = vec4u(clamp(c + 0.5, vec4f(0.0), vec4f(255.0))) + select(691u, 0u, fine);
  return vec4u(tables[i.x], tables[i.y], tables[i.z], tables[i.w]);
}
/// Five values, each a trit and `n` bits, woven together.
fn weave(b: ptr<function, Bits>, v: array<u32, 5>, n: u32, count: u32) {
  let low = (1u << n) - 1u;
  let T = tables[448u + (v[0] >> n) + 3u * (v[1] >> n) + 9u * (v[2] >> n) + 27u * (v[3] >> n) + 81u * (v[4] >> n)];
  put(b, v[0] & low, n);
  put(b, T & 3u, 2u);
  put(b, v[1] & low, n);
  put(b, (T >> 2u) & 3u, 2u);
  put(b, v[2] & low, n);
  put(b, (T >> 4u) & 1u, 1u);
  if (count < 4u) { return; }
  put(b, v[3] & low, n);
  put(b, (T >> 5u) & 3u, 2u);
  put(b, v[4] & low, n);
  put(b, (T >> 7u) & 1u, 1u);
}
struct Ends { qa: vec4u, qb: vec4u, a: vec4f, b: vec4f }
/// The brighter end comes second; the other way round means something else to whoever reads it.
fn ends(line: Line, fine: bool) -> Ends {
  let qa = nearest(line.a, fine);
  let qb = nearest(line.b, fine);
  let a = meaning(qa, fine);
  let b = meaning(qb, fine);
  if (a.x + a.y + a.z > b.x + b.y + b.z) { return Ends(qb, qa, b, a); }
  return Ends(qa, qb, a, b);
}
struct Coded { bits: vec4u, error: f32 }

/// One line through all four channels: ends of 192 steps, eight steps between them.
fn whole(mean: vec4f) -> Coded {
  var line = span(mean, vec4f(1.0));
  var best = Coded(vec4u(0u), 1e30);
  for (var round = 0; round < 3; round++) {
    let e = ends(line, true);
    let d = e.b - e.a;
    let k = 1.0 / max(dot(d, d), 1e-6);
    var w: array<f32, 16>;
    var ix: array<u32, 16>;
    var error = 0.0;
    for (var i = 0; i < 16; i++) {
      let j = u32(sat(dot(dots[i] - e.a, d) * k) * 7.0 + 0.5);
      ix[i] = j;
      w[i] = f32(j * 9u + select(0u, 1u, j > 3u)) / 64.0;    // 0, 9, 18, 27, 37, 46, 55, 64 of 64
      let r = mix(e.a, e.b, w[i]) - dots[i];
      error += dot(r, r);
    }
    if (error < best.error) {
      var o = Bits(vec4u(0u), 0u);
      put(&o, 0x53u, 11u);           // four by four steps of three bits
      put(&o, 0u, 2u);               // one pair of ends
      put(&o, 12u, 4u);              // red, green, blue and alpha as they are
      weave(&o, array<u32, 5>(e.qa.x, e.qb.x, e.qa.y, e.qb.y, e.qa.z), 6u, 5u);
      weave(&o, array<u32, 5>(e.qb.z, e.qa.w, e.qb.w, 0u, 0u), 6u, 3u);
      // The steps are written backwards from the end.
      for (var i = 0u; i < 16u; i++) {
        let top = 127u - i * 3u;
        for (var n = 0u; n < 3u; n++) { o.v[(top - n) >> 5u] |= ((ix[i] >> n) & 1u) << ((top - n) & 31u); }
      }
      best = Coded(o.v, error);
    }
    line = refit(Line(e.a, e.b), &w, vec4f(1.0));
  }
  return best;
}
/// Three channels on one line and `alone` on its own: ends of 48 steps, four steps between them.
fn split(mean: vec4f, alone: u32) -> Coded {
  var mask = vec4f(1.0);
  mask[alone] = 0.0;
  var line = span(mean, mask);
  var lo = 255.0;
  var hi = 0.0;
  var tilt = 0.0;
  let along = dot(line.b - line.a, line.b - line.a);
  for (var i = 0; i < 16; i++) {
    lo = min(lo, dots[i][alone]);
    hi = max(hi, dots[i][alone]);
    tilt += (dots[i][alone] - mean[alone]) * dot(dots[i] - mean, line.b - line.a);
  }
  line.a[alone] = select(lo, hi, tilt < 0.0);
  line.b[alone] = select(hi, lo, tilt < 0.0);
  var best = Coded(vec4u(0u), 1e30);
  for (var round = 0; round < 2; round++) {
    let e = ends(line, false);
    let d = (e.b - e.a) * mask;
    let k = 1.0 / max(dot(d, d), 1e-6);
    let da = e.b[alone] - e.a[alone];
    var w: array<f32, 16>;
    var ix: array<u32, 16>;
    var error = 0.0;
    for (var i = 0; i < 16; i++) {
      let t = u32(sat(dot(dots[i] - e.a, d) * k) * 3.0 + 0.5);
      let u = u32(sat((dots[i][alone] - e.a[alone]) / select(da, 1.0, abs(da) < 0.5)) * 3.0 + 0.5);
      ix[i] = t | (u << 2u);
      w[i] = f32(t * 21u + select(0u, 1u, t > 1u)) / 64.0;   // 0, 21, 43, 64 of 64
      var s = vec4f(w[i]);
      s[alone] = f32(u * 21u + select(0u, 1u, u > 1u)) / 64.0;
      let r = mix(e.a, e.b, s) - dots[i];
      error += dot(r, r);
    }
    if (error < best.error) {
      var o = Bits(vec4u(0u), 0u);
      put(&o, 0x442u, 11u);          // four by four pairs of steps of two bits
      put(&o, 0u, 2u);
      put(&o, 12u, 4u);
      weave(&o, array<u32, 5>(e.qa.x, e.qb.x, e.qa.y, e.qb.y, e.qa.z), 4u, 5u);
      weave(&o, array<u32, 5>(e.qb.z, e.qa.w, e.qb.w, 0u, 0u), 4u, 3u);
      o.at = 62u;
      put(&o, alone, 2u);
      for (var i = 0u; i < 16u; i++) {
        let top = 127u - i * 4u;
        for (var n = 0u; n < 4u; n++) { o.v[(top - n) >> 5u] |= ((ix[i] >> n) & 1u) << ((top - n) & 31u); }
      }
      best = Coded(o.v, error);
    }
    line = refit(Line(e.a, e.b), &w, mask);
  }
  return best;
}
#endif

/// The better of the two ways; the second is only tried where the first shows.
fn pack(mean: vec4f) -> vec4u {
  var best = whole(mean);
  if (best.error > 32.0) {
    for (var c = 0u; c < 4u; c++) {
      let other = split(mean, c);
      if (other.error < best.error) { best = other; }
    }
  }
  return best.bits;
}

@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(src);
  let blocks = (size + 3u) / 4u;
  if (any(id.xy >= blocks)) { return; }
  var mean = vec4f(0.0);
  for (var i = 0u; i < 16u; i++) {
    let c = floor(textureLoad(src, min(id.xy * 4u + vec2u(i & 3u, i >> 2u), size - 1u), 0) * 255.0 + 0.5);
    dots[i] = c;
    mean += c;
  }
  let v = pack(mean / 16.0);
  let at = job.start + (id.y * job.across + id.x) * 4u;
  out[at] = v.x;
  out[at + 1u] = v.y;
  out[at + 2u] = v.z;
  out[at + 3u] = v.w;
}
