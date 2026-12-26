// A windscreen that has been hit. It is two sheets of glass with a skin between them: it breaks into pieces and stays where it is.
/// Metres right and up on the pane.
fn onScreen(q: vec3f) -> vec2f { return vec2f(q.x, dot(q - vec3f(0.0, 0.895, -0.862), vec3f(0.0, 0.529, 0.849))); }
fn chance(a: i32, b: i32, seed: f32) -> f32 { return u2f(pcg(pcg(u32(a + 512) + u32(seed * 977.0) * 131u) + u32(b + 64) * 7919u)); }
struct Broken { line: f32, crushed: f32, tilt: vec2f }
/// How much of a dot a crack this far away covers.
fn thread(away: f32, wide: f32, dot_: f32) -> f32 {
  let soft = max(dot_ * 0.6, wide);
  return smoothstep(soft * 1.5, soft * 0.2, away) * min(1.0, 1.4 * wide / soft);
}
/// A way that runs straight for a hand's breadth, then turns off a little, and again.
fn crooked(r: f32, k: i32, seed: f32) -> f32 {
  let long = 0.045 + 0.05 * chance(k, 5, seed);
  let s = r / long;
  let i = i32(floor(s));
  return mix(chance(k, 70 + i, seed), chance(k, 71 + i, seed), fract(s)) - 0.5;
}
/// `hit`: where, how far the cracks run, a number of its own. `dot_`: how wide one dot of the picture is on the pane.
fn crackedBy(p: vec2f, hit: vec4f, dot_: f32) -> Broken {
  var o = Broken(0.0, 0.0, vec2f(0.0));
  // Nothing breaks in circles: the glass was hit a little aslant and is stiffer one way than the other.
  let d = (p - hit.xy) * vec2f(1.0, 1.18) + 0.012 * vec2f(sin(p.y * 31.0 + hit.w * 5.0), sin(p.x * 27.0 + hit.w * 9.0));
  let r = length(d);
  if (hit.z <= 0.0 || r > hit.z * 1.6) { return o; }
  let turn = atan2(d.y, d.x) / (2.0 * PI) + 0.5;
  // Close around the blow: shards, small in the middle and larger outwards, no two alike.
  const AROUND = 21;
  let near = 0.05 + hit.z * 0.30;
  let g = vec2f(turn * f32(AROUND), log(max(r, 0.003) / 0.003) * 2.6);
  let size = vec2f(r * 2.0 * PI / f32(AROUND), r / 2.6);
  let c = vec2i(floor(g));
  var first = vec4f(9.0, 0.0, 0.0, 0.0);
  var own = vec2i(0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let k = vec2i((c.x + x + AROUND) % AROUND, c.y + y);
      let to = (vec2f(c + vec2i(x, y)) + 0.08 + 0.84 * vec2f(chance(k.x, k.y, hit.w), chance(k.x, k.y + 100, hit.w)) - g) * size;
      let l = dot(to, to);
      if (l < first.x || first.x == 9.0) { first = vec4f(l, to, 0.0); own = k; }
    }
  }
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let k = vec2i((c.x + x + AROUND * 2) % AROUND, c.y + y);
      if (all(k == own)) { continue; }
      let to = (vec2f(c + vec2i(x, y)) + 0.08 + 0.84 * vec2f(chance(k.x, k.y, hit.w), chance(k.x, k.y + 100, hit.w)) - g) * size;
      let apart = to - first.yz;
      let far = length(apart);
      if (far < 1e-5) { continue; }
      let away = dot((to + first.yz) * 0.5, apart / far);
      // Further out more and more of them have not gone all the way; each catches the light in its own way.
      let one = chance(own.x + k.x * 3, own.y + k.y * 5 + 200, hit.w) * chance(k.x + own.x * 3, k.y + own.y * 5 + 200, hit.w);
      let there = step(pow(r / near, 1.4), chance(own.x + k.x, own.y + k.y + 300, hit.w));
      o.line = max(o.line, thread(away, 0.0007, dot_) * there * (0.25 + 0.75 * sqrt(one)));
    }
  }
  o.tilt = (vec2f(chance(own.x, own.y + 400, hit.w), chance(own.x, own.y + 500, hit.w)) - 0.5) * smoothstep(near, near * 0.3, r);
  // A few run on across the pane. Some of them fork.
  for (var i = 0; i < 9; i++) {
    let much = chance(i, 1, hit.w);
    let long = hit.z * (0.35 + 1.15 * much * much);
    if (r > long) { continue; }
    let from_ = (f32(i) + 0.9 * chance(i, 2, hit.w)) / 9.0;
    let bent = 0.017 * crooked(r, i * 7, hit.w) * smoothstep(0.0, 0.1, r) + r * 0.16 * (chance(i, 3, hit.w) - 0.5) * r / long;
    var off = turn - from_;
    off = (off - round(off)) * 2.0 * PI * r - bent;
    let shine = (0.45 + 0.55 * chance(i, i32(r / 0.06) + 600, hit.w)) * smoothstep(long, long * 0.7, r);
    o.line = max(o.line, thread(abs(off), 0.0010, dot_) * shine);
    let fork = long * (0.35 + 0.4 * chance(i, 4, hit.w));
    if (r > fork && much > 0.3) {
      let branch = off - (r - fork) * (0.35 + 0.4 * chance(i, 6, hit.w)) * sign(chance(i, 7, hit.w) - 0.5) - 0.012 * crooked(r - fork, i * 7 + 3, hit.w) * smoothstep(0.0, 0.05, r - fork);
      o.line = max(o.line, thread(abs(branch), 0.0007, dot_) * shine * 0.8);
    }
  }
  // Right where it was hit it is ground to white crumbs, thickest in the middle, and dust of glass lies around that.
  let grain = chance(i32(floor(p.x * 900.0)), i32(floor(p.y * 900.0)) % 400, hit.w);
  let lump = chance(own.x, own.y + 700, hit.w);
  let middle = 0.012 + 0.030 * hit.z;
  o.crushed = max(smoothstep(middle * 1.5, middle * 0.5, r * (0.7 + 0.6 * lump)) * (0.55 + 0.45 * grain), 0.16 * smoothstep(near * 0.8, 0.0, r) * (0.4 + 0.6 * lump));
  return o;
}

/// How much of a dot is covered by the thin wires that heat the rear window. They lie a thumb's length apart, bowed a little.
fn wires(q: vec3f, dot_: f32) -> f32 {
  let s = dot(q - vec3f(0.0, 0.99, 1.62), vec3f(0.0, 0.526, -0.850)) + 0.030 * q.x * q.x;
  let row = (s - 0.148) / 0.034;
  let near = clamp(round(row), 0.0, 10.0);
  let line = thread(abs(row - near) * 0.034, 0.0006, dot_) * step(abs(q.x), 0.505);
  let ends = thread(abs(abs(q.x) - 0.505), 0.0022, dot_) * step(0.145, s) * step(s, 0.491);
  return max(line, ends);
}
