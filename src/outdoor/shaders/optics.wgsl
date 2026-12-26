// Lamps as they are built: ribbed glass in front, a silver bowl behind it, a bulb where the bowl throws all light forward.
/// What is seen through the front glass of one of the ten front lamps. `into` is the way of the look, in the car's own axes.
fn lampSeen(q: vec3f, into: vec3f, lit: f32) -> vec3f {
  let x = abs(q.x);
  let side = select(-1.0, 1.0, q.x > 0.0);
  let fog = q.y < 0.5;
  let main = !fog && x > 0.36;
  var c = vec2f(select(0.091, 0.265, x > 0.178), 0.695);
  var wide = vec2f(0.063);
  if (fog) { c = vec2f(0.498, 0.332); wide = vec2f(0.064, 0.054); }
  if (main) { c = vec2f(select(0.453, 0.588, x > 0.52), 0.654); wide = vec2f(0.0575); }
  let p = vec2f(q.x - c.x * side, q.y - c.y) / wide;
  // The ribs spread the beam to the sides. A low beam has a block in its middle that throws light at the verge.
  var ribs = select(select(15.0, 11.0, fog), 9.0, main);
  var bend = select(select(0.07, 0.30, fog), 0.24, main);
  var d = into;
  if (main && abs(p.x) < 0.60 && abs(p.y + 0.22) < 0.30) { ribs = 4.5; bend = 0.34; d.y -= 0.10; }
  let t = fract(p.x * ribs * 0.5 + 0.5) * 2.0 - 1.0;
  d = normalize(d + vec3f(t * bend, 0.0, 0.0));
  let seam = 1.0 - 0.45 * smoothstep(0.80, 1.0, abs(t)) * smoothstep(0.0, 0.2, bend);
  // Where the look meets the bowl, a paraboloid 0.9 of its radius deep.
  let a = 0.9 * dot(d.xy, d.xy);
  let b = 1.8 * dot(p, d.xy) + d.z;
  let k = 1.8 * (1.0 - min(dot(p, p), 0.99)) / max(b + sqrt(max(b * b + 3.6 * a * (1.0 - min(dot(p, p), 0.99)), 0.0)), 0.05);
  let h = vec3f(p, 0.0) + d * k;
  let r = reflect(d, -normalize(vec3f(1.8 * h.xy, 1.0)));
  // The bulb: how closely the look passes it, on its way in and once more out of the bowl.
  let bulb = vec3f(0.0, 0.0, 0.622);
  let on = vec3f(p, 0.0) + d * clamp(dot(bulb - vec3f(p, 0.0), d), 0.0, k);
  let near = length((on - bulb) * vec3f(1.0, 1.0, 0.55));
  let far = length(h + r * max(dot(bulb - h, r), 0.0) - bulb);
  let away = normalize(r + vec3f(t * bend, 0.0, 0.0));
  var out = mirror((car.now[0] * vec4f(away, 0.0)).xyz, 0.10) * vec3f(0.78, 0.80, 0.82);
  out *= mix(0.12, 1.0, smoothstep(0.15, 0.24, length(h.xy))) * mix(0.55, 1.0, smoothstep(0.10, 0.30, far));
  let cap = smoothstep(0.165, 0.145, near);
  let cn = normalize(on - bulb + vec3f(0.0, 0.0, -0.05));
  out = mix(out, mirror((car.now[0] * vec4f(reflect(d, cn), 0.0)).xyz, 0.25) * vec3f(0.42, 0.44, 0.48), cap * 0.85);
  let glow = 0.55 + 30.0 * exp(-sq(near / 0.085)) + 26.0 * exp(-sq(far / 0.13)) + 1.6 * exp(-far * 3.0);
  return (out + vec3f(1.0, 0.86, 0.66) * lit * glow) * seam * 0.86;
}

/// Red and amber lamps: small pillows moulded into the back of coloured plastic, with a bulb some way behind them.
/// `n` faces out, both in the car's own axes. `lit` is how brightly the bulb burns.
fn pillows(q: vec3f, n: vec3f, into: vec3f, tint: vec3f, lit: f32) -> vec3f {
  let across = normalize(cross(vec3f(0.0, 1.0, 0.0), n));
  let up = cross(n, across);
  // The rows run level around the corner of the car, as they were cut into the mould.
  let side = select(-1.0, 1.0, q.x > 0.0);
  let s = vec2f(abs(q.x) - q.z * select(-1.0, 1.0, q.z > 0.0), q.y);
  let size = 0.0062;
  let cell = fract(s / size) * 2.0 - 1.0;
  // Far away the pillows are too small to see one by one.
  let see = smoothstep(0.45, 0.16, max(fwidth(s.x), fwidth(s.y)) / size);
  let bent = into + (across * side * cell.x * 0.42 + up * cell.y * 0.34) * see;
  let d = vec3f(dot(bent, across), dot(bent, up), max(-dot(bent, n), 0.2));
  let moved = d.xy / d.z * 0.034;
  let r = reflect(normalize(bent), n);
  let behind = mirror((car.now[0] * vec4f(r, 0.0)).xyz, 0.32);
  let groove = mix(1.0, mix(1.0, 0.68, smoothstep(0.74, 1.0, max(abs(cell.x), abs(cell.y)))), see);
  // Each chamber has its own bulb in the middle.
  let middle = select(select(0.708, 0.792, q.y > 0.752), 0.622, q.y < 0.665);
  let off = vec2f(abs(q.x) - 0.655 + moved.x * side, q.y - middle + moved.y);
  let glow = lit * (0.35 + 1.9 * exp(-dot(off, off) / sq(0.032)));
  // Light of a bulb goes through the plastic once, daylight twice; both leave only its colour.
  let pure = tint / max(max3(tint), 0.02);
  return (behind * tint * 0.75 + pure * pure * glow) * groove;
}
